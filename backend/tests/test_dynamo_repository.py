"""DynamoDB 用の読み書きの層（SC3-22 の L1・S3）。PostgreSQL 用と同じ関数が同じ結果を返すこと。

API を通したテスト（tests/test_api_*.py を DynamoDB でも流す）の前に、層の関数ごとに確かめる。
"""

from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime
from threading import Barrier

import pytest
from botocore.exceptions import ClientError, ConnectTimeoutError

from app.dynamo_repository import DynamoRepository
from app.repository import Conflict


@pytest.fixture
def repo(dynamo_tables) -> DynamoRepository:
    client, names = dynamo_tables
    return DynamoRepository(client, names)


def add_company_and_user(repo, email="A-Editor@example.com"):
    company = repo.add_company(name="架空サプライヤA", type="supplier")
    user = repo.add_user(company_id=company.id, email=email, password_hash="!", role="editor")
    repo.commit()
    return company, user


def test_番号は1から順に決まる(repo):
    a = repo.add_company(name="架空サプライヤA", type="supplier")
    b = repo.add_company(name="架空サプライヤB", type="supplier")
    repo.commit()
    assert (a.id, b.id) == (1, 2)


def test_メールアドレスで利用者を引く_大文字と小文字を区別しない(repo):
    company, user = add_company_and_user(repo)
    found = repo.user_by_email("a-editor@EXAMPLE.com")
    assert found is not None
    assert (found.id, found.company_id, found.email, found.role, found.is_active) == (
        user.id,
        company.id,
        "A-Editor@example.com",
        "editor",
        True,
    )
    assert repo.user_by_email("nobody@example.com") is None


def test_番号で利用者と会社を引く(repo):
    company, user = add_company_and_user(repo)
    assert repo.user_by_id(user.id).email == user.email
    assert repo.user_by_id(999) is None
    assert repo.find_company(company.id).name == "架空サプライヤA"
    assert repo.find_company(999) is None
    assert repo.company(company.id).type == "supplier"


def test_同じメールアドレスの2人目は確定のときに断る(repo):
    # 大文字・小文字を区別せずに一意（キー設計の K5。PostgreSQL の lower(email) の索引と同じ）
    add_company_and_user(repo)
    company = repo.find_company(1)
    with pytest.raises(Conflict):
        repo.add_user(
            company_id=company.id, email="a-editor@example.COM", password_hash="!", role="editor"
        )
        repo.commit()
    repo.rollback()
    assert [u.email for u, _ in repo.users_with_company(company_id=None)] == [
        "A-Editor@example.com"
    ]


def test_同じ名前の会社は断る(repo):
    repo.add_company(name="架空サプライヤA", type="supplier")
    repo.commit()
    with pytest.raises(Conflict):
        repo.add_company(name="架空サプライヤa", type="supplier")
        repo.commit()


def test_確定しなければ何も残らない(repo):
    repo.add_company(name="架空サプライヤA", type="supplier")
    repo.rollback()
    assert repo.all_companies() == []


def test_利用者の変更は確定で書かれる(repo):
    _, user = add_company_and_user(repo)
    user.role = "approver"
    user.is_active = False
    repo.commit()
    again = DynamoRepository(repo.client, repo.names).user_by_id(user.id)
    assert (again.role, again.is_active) == ("approver", False)


def test_読み直しのあとにほかの人が変えていたら確定で断る(repo):
    # PostgreSQL の行のロックの代わりに、読んだ時の版のままなら書く（条件つきの書き込み）
    _, user = add_company_and_user(repo)
    other = DynamoRepository(repo.client, repo.names)
    theirs = other.user_by_id(user.id)
    mine = repo.user_by_id(user.id)
    theirs.role = "approver"
    other.commit()
    mine.is_active = False
    with pytest.raises(Conflict):
        repo.commit()


def operation_by(repo, user_id: int, target: str) -> DynamoRepository:
    """その人の操作を1つ（確かめ直し＝共有のロック → 何かを書く）。確定はしない"""
    mine = DynamoRepository(repo.client, repo.names)
    me = mine.user_by_id(user_id)
    mine.reload_user(me, lock=True)
    mine.add_audit_log(user_id=user_id, action="draft_saved", target=target, ip=None)
    return mine


def test_同じ人の同時の操作は両方とも確定できる(repo):
    # PostgreSQL の共有のロック（FOR SHARE）と同じ：同じ人の操作どうしは重ならない
    # （2つのタブで別の ECU を同時に保存しても、片方が 409 にならない。レビュー1回目の指摘2）
    _, user = add_company_and_user(repo)
    first = operation_by(repo, user.id, "ecu:1")
    second = operation_by(repo, user.id, "ecu:2")
    first.commit()
    second.commit()


def test_操作の途中で無効になった人の操作は確定で断る(repo):
    # 共有のロックの代わり：確定のときに、利用者の項目が読んだ時のままかを確かめる
    _, user = add_company_and_user(repo)
    working = operation_by(repo, user.id, "ecu:1")
    admin = DynamoRepository(repo.client, repo.names)
    target = admin.user_by_id(user.id)
    admin.lock_user_for_update(target)
    target.is_active = False
    admin.commit()
    with pytest.raises(Conflict):
        working.commit()


def test_1項目の上限を超える書き込みは大きすぎるとして断る(repo):
    # DynamoDB の1項目は 400KB まで。超えたら 500 ではなく、API が 422 にできる例外にする
    # （版の入力は1つの項目に入れるので、根拠を長く書くと超えうる。レビュー1回目の指摘3）
    from app.repository import TooLarge

    repo.add_company(name="架" * 150_000, type="supplier")  # UTF-8 で約 450KB
    with pytest.raises(TooLarge):
        repo.commit()


def test_利用者の一覧は会社で絞れる(repo):
    a, _ = add_company_and_user(repo)
    b = repo.add_company(name="架空サプライヤB", type="supplier")
    repo.add_user(company_id=b.id, email="b-editor@example.com", password_hash="!", role="editor")
    repo.commit()
    only_a = repo.users_with_company(company_id=a.id)
    assert [(u.email, c.name) for u, c in only_a] == [("A-Editor@example.com", "架空サプライヤA")]
    assert repo.user_in_scope(2, company_id=a.id) is None
    assert repo.user_in_scope(2, company_id=b.id).email == "b-editor@example.com"
    assert repo.user_in_scope(2, company_id=None).email == "b-editor@example.com"
    assert [c.name for c in repo.companies(company_id=b.id)] == ["架空サプライヤB"]


def test_監査ログは別の表に_番号の大きい順に読める(repo):
    _, user = add_company_and_user(repo)
    for action in ("login_succeeded", "save_draft", "submit"):
        repo.add_audit_log(user_id=user.id, action=action, target="t", ip="192.0.2.1")
    repo.add_audit_log(user_id=None, action="login_failed", target="user:unknown", ip=None)
    repo.commit()
    rows = repo.audit_logs_before(before_id=None, limit=3)
    assert [log.action for log, _, _ in rows] == ["login_failed", "submit", "save_draft"]
    assert rows[0][1] is None and rows[0][2] is None
    assert rows[1][1].id == user.id and rows[1][2].name == "架空サプライヤA"
    older = repo.audit_logs_before(before_id=rows[-1][0].id, limit=10)
    assert [log.action for log, _, _ in older] == ["login_succeeded"]
    # 監査ログは本体の表に入れない（L4。本体の表の権限で書き換えられないように）
    client, names = repo.client, repo.names
    items = client.scan(TableName=names.main)["Items"]
    assert not any(i["PK"]["S"].startswith("AUDIT") for i in items)


# ---- レビュー2回目の指摘（2026-12-11） ----


class RecordingClient:
    """本物の DynamoDB Local の client に中継し、呼んだ引数を記録する。
    取引（transact_write_items）だけ、決めた例外に差し替えられる"""

    def __init__(self, real, transact_error=None):
        self.real = real
        self.transact_error = transact_error
        self.queries: list[dict] = []

    def query(self, **kwargs):
        self.queries.append(kwargs)
        return self.real.query(**kwargs)

    def transact_write_items(self, **kwargs):
        if self.transact_error is not None:
            raise self.transact_error
        return self.real.transact_write_items(**kwargs)

    def __getattr__(self, name):
        return getattr(self.real, name)


def canceled(*codes: tuple[str, str]):
    """AWS の取引の取り消し（TransactionCanceledException）。理由は書き込みと同じ並び。
    出典：https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_TransactWriteItems.html"""
    from botocore.exceptions import ClientError

    return ClientError(
        {
            "Error": {"Code": "TransactionCanceledException", "Message": "Transaction cancelled"},
            "CancellationReasons": [
                {"Code": code, **({"Message": message} if message else {})}
                for code, message in codes
            ],
        },
        "TransactWriteItems",
    )


def test_取引の中で項目が大きすぎると断られたら大きすぎるとして断る(repo):
    # AWS は 400KB を超える項目を、取引の取り消しの理由 ValidationError で返す
    # （DynamoDB Local は ValidationException で返す。両方とも 422 にする。指摘1）
    from app.repository import TooLarge

    repo.add_company(name="架空サプライヤA", type="supplier")
    repo.client = RecordingClient(
        repo.client,
        canceled(
            ("None", ""),
            ("ValidationError", "Item size to update has exceeded the maximum allowed size"),
        ),
    )
    with pytest.raises(TooLarge):
        repo.commit()


def test_取引の中のほかの検証の誤りは大きすぎるとも重なりとも言わない(repo):
    # 型の誤りなどは、こちらの作りの誤り。409（やり直して）と言わず、そのまま出す（500）
    from botocore.exceptions import ClientError

    from app.repository import TooLarge

    repo.add_company(name="架空サプライヤA", type="supplier")
    repo.client = RecordingClient(
        repo.client, canceled(("ValidationError", "Type mismatch for attribute to update"))
    )
    with pytest.raises(ClientError) as info:
        repo.commit()
    assert not isinstance(info.value, (Conflict, TooLarge))


def test_一意の印と重なったときは重複として断る(repo):
    from app.repository import Overlapped

    add_company_and_user(repo)
    company = repo.find_company(1)
    with pytest.raises(Conflict) as info:
        repo.add_user(
            company_id=company.id, email="a-editor@example.com", password_hash="!", role="editor"
        )
        repo.commit()
    assert not isinstance(info.value, Overlapped)


def test_同じ会社への同時の登録は重複ではなく重なりとして断る(repo):
    # 会社の「ロック」は版の条件で行うので、別々のメールアドレスでも、あとの方が断られる。
    # そのとき「メールアドレスは使われています」と言わない（指摘3）
    from app.repository import Overlapped

    company, _ = add_company_and_user(repo)
    first = DynamoRepository(repo.client, repo.names)
    second = DynamoRepository(repo.client, repo.names)
    first.lock_companies({company.id})
    second.lock_companies({company.id})
    first.add_user(company_id=company.id, email="one@example.com", password_hash="!", role="editor")
    second.add_user(
        company_id=company.id, email="two@example.com", password_hash="!", role="editor"
    )
    first.commit()
    with pytest.raises(Overlapped):
        second.commit()


def test_対策項目の一覧は最新を読む(repo):
    # 登録した直後の項目が抜けると、全部の項目の入力がない版を承認できてしまう（指摘2）
    recording = RecordingClient(repo.client)
    repo.client = recording
    repo.all_measure_items()
    items = [q for q in recording.queries if "ITEMS" in str(q.get("ExpressionAttributeValues"))]
    assert items, "対策項目を読んでいない"
    assert all(q.get("ConsistentRead") is True for q in items)


def test_確かめただけの利用者は版を上げず_続けて変えられる(repo):
    # 書かずに確かめた（ConditionCheck）項目の版を、手元だけ上げない（指摘6）
    _, user = add_company_and_user(repo)
    mine = DynamoRepository(repo.client, repo.names)
    me = mine.user_by_id(user.id)
    mine.reload_user(me, lock=True)
    mine.add_audit_log(user_id=user.id, action="draft_saved", target="ecu:1", ip=None)
    mine.commit()
    me.role = "approver"
    mine.commit()
    assert DynamoRepository(repo.client, repo.names).user_by_id(user.id).role == "approver"


def test_ログインの失敗は同時に数えても10回で止まる(dynamo_tables):
    """SC3-36。20の糸が同時に数えても、番号は1〜10が1つずつで、残りは止まっている（None）"""
    client, names = dynamo_tables
    now = datetime(2026, 12, 13, 3, 0, tzinfo=UTC)
    gate = Barrier(20)

    def count(_: int) -> int | None:
        gate.wait(timeout=30)
        return DynamoRepository(client, names).count_login_attempt(1, now=now)

    with ThreadPoolExecutor(20) as pool:
        got = list(pool.map(count, range(20)))
    assert sorted(n for n in got if n is not None) == list(range(1, 11))
    assert got.count(None) == 10


def test_ログインの成功で数を0に戻す(repo):
    now = datetime(2026, 12, 13, 3, 0, tzinfo=UTC)
    assert [repo.count_login_attempt(1, now=now) for _ in range(3)] == [1, 2, 3]
    repo.clear_login_attempts(1, attempt=3)
    repo.commit()
    assert repo.count_login_attempt(1, now=now) == 1
    assert repo.count_login_attempt(2, now=now) == 1  # 利用者ごとに数える


def test_止めを解く操作は_同時に数えている最中でも断られない(dynamo_tables):
    """SC3-92。攻撃者が数え続けている間でも解ける（監査ログの取引に入れると、取引ごと断られる）"""
    client, names = dynamo_tables
    now = datetime(2026, 12, 17, 3, 0, tzinfo=UTC)
    gate = Barrier(9)

    def attack(_: int) -> None:
        gate.wait(timeout=30)
        for _ in range(10):
            DynamoRepository(client, names).count_login_attempt(1, now=now)

    def release() -> None:
        gate.wait(timeout=30)
        for _ in range(10):
            release_repo = DynamoRepository(client, names)
            release_repo.unlock_login(1)
            release_repo.commit()

    with ThreadPoolExecutor(9) as pool:
        done = [pool.submit(attack, n) for n in range(8)] + [pool.submit(release)]
        for d in done:
            d.result(timeout=60)  # 誤りが出ていれば、ここで落ちる
    repo = DynamoRepository(client, names)
    repo.unlock_login(1)
    repo.commit()
    assert repo.login_locks([1], now=now) == set()
    assert repo.count_login_attempt(1, now=now) == 1


def test_止めを解く途中で管理者が無効になったら_解けない(dynamo_tables):
    """解く書き込みは、管理者の確かめ直し（版が読んだ時のまま）が確定したあとに行う。
    先に書くと、取引が断られても止めは解けたまま、監査ログも残らない"""
    client, names = dynamo_tables
    now = datetime(2026, 12, 18, 3, 0, tzinfo=UTC)
    setup = DynamoRepository(client, names)
    company, admin = add_company_and_user(setup, email="a-admin@example.com")
    target = setup.add_user(
        company_id=company.id, email="a-editor@example.com", password_hash="!", role="editor"
    )
    setup.commit()
    for _ in range(10):
        setup.count_login_attempt(target.id, now=now)

    repo = DynamoRepository(client, names)
    acting = repo.user_by_id(admin.id)
    repo.reload_user(acting, lock=True)  # 確かめ直し（共有のロック）
    other = DynamoRepository(client, names)
    removed = other.user_by_id(admin.id)
    other.reload_user(removed, lock=False)
    removed.is_active = False
    other.commit()  # 別の管理者が無効にする（版が上がる）

    repo.unlock_login(target.id)
    with pytest.raises(Conflict):
        repo.commit()
    assert DynamoRepository(client, names).login_locks([target.id], now=now) == {target.id}


def test_数えたことのない人の止めを解いても_項目を作らない(repo):
    repo.unlock_login(1)
    repo.commit()
    assert repo._get(("USER#1", "LOGIN")) is None


def test_止まっている人は_100人を超えてもまとめて読める(repo):
    """BatchGetItem は1回に100件まで"""
    now = datetime(2026, 12, 17, 3, 0, tzinfo=UTC)
    for user_id in (1, 100, 101, 205):
        for _ in range(10):
            repo.count_login_attempt(user_id, now=now)
    repo.count_login_attempt(7, now=now)  # 数えただけで、止まっていない
    assert repo.login_locks(list(range(1, 206)), now=now) == {1, 100, 101, 205}
    assert repo.login_locks([], now=now) == set()


def test_まとめ読みで読み残しが返ったら_読み直す(repo, monkeypatch):
    """混雑のとき BatchGetItem は一部だけを返し、残りを UnprocessedKeys に入れる"""
    now = datetime(2026, 12, 17, 3, 0, tzinfo=UTC)
    for _ in range(10):
        repo.count_login_attempt(1, now=now)
    real, calls = repo.client.batch_get_item, []

    def partly(**kwargs):
        calls.append(kwargs)
        if len(calls) == 1:
            return {"Responses": {}, "UnprocessedKeys": kwargs["RequestItems"]}
        return real(**kwargs)

    monkeypatch.setattr(repo.client, "batch_get_item", partly)
    assert repo.login_locks([1, 2], now=now) == {1}
    assert len(calls) == 2


def test_ほかの要求が付けた停止は_ログインの成功で消さない(repo):
    """SC3-36。9回目が正しくても、その照合の間の10回目の失敗で付いた「止める」は残す"""
    now = datetime(2026, 12, 14, 3, 0, tzinfo=UTC)
    assert [repo.count_login_attempt(1, now=now) for _ in range(10)] == list(range(1, 11))
    repo.clear_login_attempts(1, attempt=9)
    repo.commit()
    assert repo.count_login_attempt(1, now=now) is None
    # 10回目（停止を付けた本人）の成功なら消す
    repo.clear_login_attempts(1, attempt=10)
    repo.commit()
    assert repo.count_login_attempt(1, now=now) == 1


@pytest.mark.parametrize(
    "error",
    [
        ClientError({"Error": {"Code": "ThrottlingException"}}, "UpdateItem"),
        ConnectTimeoutError(endpoint_url="http://127.0.0.1"),
    ],
    ids=["混雑", "通信の失敗"],
)
def test_数を0に戻せなくても_正しいログインは失敗にしない(repo, monkeypatch, caplog, error):
    """監査ログはもう書いているので、ここで誤りにすると「成功」の記録だけが残って入れない"""

    def broken(*_args, **_kwargs):
        raise error

    monkeypatch.setattr(repo.client, "update_item", broken)
    repo.clear_login_attempts(1, attempt=3)
    repo.commit()
    assert "ログインの失敗の数を 0 に戻せなかった" in caplog.text


def test_数えきれなければ_止めているときと同じ扱いにする(repo, monkeypatch):
    """同時の要求にいつも負けるとき、数えずに照合へ進ませない"""
    monkeypatch.setattr(repo, "_update_login", lambda *_args: False)
    assert repo.count_login_attempt(1, now=datetime(2026, 12, 14, 3, 0, tzinfo=UTC)) is None
