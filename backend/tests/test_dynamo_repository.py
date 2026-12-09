"""DynamoDB 用の読み書きの層（SC3-22 の L1・S3）。PostgreSQL 用と同じ関数が同じ結果を返すこと。

API を通したテスト（tests/test_api_*.py を DynamoDB でも流す）の前に、層の関数ごとに確かめる。
"""

import pytest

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
