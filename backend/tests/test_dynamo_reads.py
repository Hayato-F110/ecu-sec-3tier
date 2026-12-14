"""DynamoDB 版で、1回の要求の中で同じ ECU を何度も読まない（SC3-85）。

覚えた中身を使い回しても、ロック・確定・取り消しのあとは読み直すことも確かめる。
テストの一覧：docs/test-plans/SC3-85.md
"""

from collections import Counter

import pytest

from app.dynamo_repository import DynamoRepository, deserialize
from app.repository import Conflict


class CountingClient:
    """本物の DynamoDB Local の client に中継し、読んだ場所（PK）ごとに回数を数える"""

    def __init__(self, real):
        self.real = real
        self.reads: Counter[str] = Counter()

    def query(self, **kwargs):
        self.reads[deserialize(kwargs["ExpressionAttributeValues"])[":pk"]] += 1
        return self.real.query(**kwargs)

    def get_item(self, **kwargs):
        self.reads[deserialize(kwargs["Key"])["PK"]] += 1
        return self.real.get_item(**kwargs)

    def __getattr__(self, name):
        return getattr(self.real, name)

    def ecu_reads(self) -> list[int]:
        """版とコメントの場所（ECU の区画）ごとの、読んだ回数"""
        return [n for pk, n in self.reads.items() if pk.startswith("CO#") and "#ECU#" in pk]


class Data:
    """2社・ECU 3件。どの ECU にも、確認依頼の質問が2つ付いた承認済みの版と、下書きがある"""

    def __init__(self, client, names):
        self.client, self.names = client, names
        repo = DynamoRepository(client, names)
        oem = repo.add_company(name="架空メーカー", type="oem")
        companies = [repo.add_company(name=f"架空サプライヤ{c}", type="supplier") for c in "AB"]
        self.reader = repo.add_user(
            company_id=oem.id, email="r@example.com", password_hash="!", role="reviewer"
        ).id
        self.other = repo.add_user(
            company_id=oem.id, email="o@example.com", password_hash="!", role="reviewer"
        ).id
        self.author = repo.add_user(
            company_id=companies[0].id, email="a@example.com", password_hash="!", role="editor"
        ).id
        repo.commit()
        self.company_a = companies[0].id
        self.ecus, self.comments = [], {}
        for number, company in enumerate([companies[0], companies[0], companies[1]], 1):
            ecu = repo.add_ecu(
                supplier_id=company.id, name=f"ECU{number}", part_no=f"P-{number}",
                vehicle_model="架空車",
            )  # fmt: skip
            repo.commit()
            self.ecus.append(ecu.id)
            approved = self.add_version(repo, ecu.id, 1, "approved")
            self.comments[ecu.id] = [
                repo.add_comment(
                    assessment_id=approved, item_id=None, parent_id=None,
                    author_id=self.author, kind="question", body=f"質問{n}",
                ).id
                for n in (1, 2)
            ]  # fmt: skip
            repo.commit()
            self.add_version(repo, ecu.id, 2, "draft")

    @staticmethod
    def add_version(repo, ecu_id: int, version: int, status: str) -> int:
        made = repo.create_version(ecu_id, version)
        made.status = status
        if status == "approved":
            made.review_status = "unreviewed"
        repo.commit()
        return made.id

    def new_repo(self) -> tuple[DynamoRepository, CountingClient]:
        """新しい要求（層は要求ごとに1つ作る）"""
        counting = CountingClient(self.client)
        return DynamoRepository(counting, self.names), counting


@pytest.fixture
def data(dynamo_tables) -> Data:
    return Data(*dynamo_tables)


def open_matrix(repo, user_id: int) -> dict[int, int]:
    """マトリクスを開くときに API が呼ぶ順（app/api/matrix.py の _whole_matrix）"""
    repo.all_measure_items()
    approved = repo.newest_approved_by_ecu()
    repo.entry_statuses([a.id for a in approved.values()])
    unread = repo.unread_counts(user_id, list(approved))
    repo.ecus_with_supplier_by_name()
    return unread


def test_マトリクスを1回開くとき_ECU_ごとの読み取りは1回(data):
    repo, client = data.new_repo()
    assert open_matrix(repo, data.reader) == dict.fromkeys(data.ecus, 2)
    assert client.ecu_reads() == [1, 1, 1]
    assert client.reads[f"USER#{data.reader}"] == 1  # 既読
    assert client.reads["ECUS"] == 1  # ECU の一覧
    companies = {
        pk: n for pk, n in client.reads.items() if pk.startswith("CO#") and pk.count("#") == 1
    }
    assert len(companies) == 2 and set(companies.values()) == {1}


def test_ECU_の一覧を1回開くとき_ECU_ごとの読み取りは1回(data):
    # app/api/ecus.py の list_ecus が呼ぶ順
    repo, client = data.new_repo()
    ids = [e.id for e in repo.ecus_of_company(data.company_a)]
    latest = repo.newest_version_by_ecu(ids)
    reviews = repo.newest_approved_review_status(ids)
    unread = repo.unread_counts(data.other, ids)
    assert {i: (latest[i].version, reviews[i], unread[i]) for i in ids} == {
        data.ecus[0]: (2, "unreviewed", 2),
        data.ecus[1]: (2, "unreviewed", 2),
    }
    assert client.ecu_reads() == [1, 1]
    assert client.reads[f"USER#{data.other}"] == 1


def test_未読の数は_その人の_その版の既読だけを引く(data):
    first, second, third = data.ecus
    repo, _ = data.new_repo()
    for ecu_id, count in ((first, 1), (second, 2)):  # 1つ目は1件、2つ目は全部を読む
        version = repo.latest_approved(ecu_id).id
        last = data.comments[ecu_id][count - 1]
        repo.mark_read(user_id=data.reader, assessment_id=version, up_to_id=last)
    repo.commit()
    repo, _ = data.new_repo()
    assert open_matrix(repo, data.reader) == {first: 1, third: 2}
    # 1つの ECU だけを数えるとき（画面の未読の数）も同じ
    assert data.new_repo()[0].unread_counts(data.reader, [first]) == {first: 1}
    # ほかの人の既読は数えない。自分で書いたコメントは未読にしない
    assert data.new_repo()[0].unread_counts(data.other, data.ecus) == dict.fromkeys(data.ecus, 2)
    assert data.new_repo()[0].unread_counts(data.author, data.ecus) == {}


def test_前の版の既読は_新しい版の未読から引かない(data):
    first, second, third = data.ecus
    repo, _ = data.new_repo()
    old = repo.latest_approved(first)
    repo.mark_read(
        user_id=data.reader, assessment_id=old.id, up_to_id=data.comments[first][-1]
    )  # fmt: skip
    newer = repo.open_version(first)  # 版2の下書きを承認済みにし、質問を1つ付ける
    newer.status, newer.review_status = "approved", "unreviewed"
    repo.add_comment(
        assessment_id=newer.id, item_id=None, parent_id=None,
        author_id=data.author, kind="question", body="版2の質問",
    )  # fmt: skip
    repo.commit()
    assert open_matrix(data.new_repo()[0], data.reader) == {first: 1, second: 2, third: 2}
    assert data.new_repo()[0].unread_counts(data.reader, [first]) == {first: 1}


def test_同じ取引の2回目のロックでは読み直さない(data):
    # 下書きの保存（app/api/ecus.py の save_draft）は、ロックのあと lock=True でもう一度ロックする
    first = data.ecus[0]
    repo, client = data.new_repo()
    repo.lock_ecu(first)
    repo.open_version(first, lock=True)
    repo.max_version(first)
    queries = client.ecu_reads()
    assert queries == [3]  # ロックの読み取り2回（ECU 本体）と、版とコメントの1回


def add_in_other_request(data, ecu_id: int) -> None:
    other, _ = data.new_repo()
    data.add_version(other, ecu_id, 3, "draft")


def test_ロックのあとは読み直し_ほかの_ECU_は読み直さない(data):
    first, second, _ = data.ecus
    repo, client = data.new_repo()
    assert (repo.max_version(first), repo.max_version(second)) == (2, 2)
    add_in_other_request(data, first)
    assert repo.max_version(first) == 2  # 同じ要求の中では、覚えた中身
    repo.lock_ecu(first)
    assert repo.max_version(first) == 3
    assert repo.max_version(second) == 2
    # ECU 本体も同じ場所（PK）にあるので、ロックのときの1回を足す
    reads = {pk: n for pk, n in client.reads.items() if pk.startswith("CO#") and "#ECU#" in pk}
    assert sorted(reads.values()) == [1, 3]


@pytest.mark.parametrize("finish", ["commit", "rollback"])
def test_確定と取り消しのあとは読み直す(data, finish):
    first = data.ecus[0]
    repo, _ = data.new_repo()
    assert repo.max_version(first) == 2
    add_in_other_request(data, first)
    getattr(repo, finish)()
    assert repo.max_version(first) == 3


def test_確定に失敗しても_古い中身を覚え続けない(data):
    first = data.ecus[0]
    repo, client = data.new_repo()
    repo.lock_ecu(first)
    assert repo.max_version(first) == 2
    add_in_other_request(data, first)
    repo.create_version(first, 3)  # 同じ番号の版が、先に作られている
    with pytest.raises(Conflict):
        repo.commit()
    # 取り消し（rollback は全部を捨てる）の前でも、覚えた中身ではなく読み直す
    [before] = client.ecu_reads()
    repo.max_version(first)
    assert client.ecu_reads() == [before + 1]
    repo.rollback()
    assert repo.max_version(first) == 3


def test_ロックの間に新しい版が承認されたら_前の版へのコメントは断られる(data):
    # コメントは版を書き換えないので、重なりを止めるのは ECU のロック（版の番号の条件）だけ
    first = data.ecus[0]
    mine, _ = data.new_repo()
    mine.lock_ecu(first)
    version = mine.latest_approved(first).id
    mine.add_comment(
        assessment_id=version, item_id=None, parent_id=None,
        author_id=data.reader, kind="question", body="間に合わない質問",
    )  # fmt: skip
    other, _ = data.new_repo()
    other.lock_ecu(first)
    draft = other.open_version(first)
    draft.status, draft.review_status = "approved", "unreviewed"
    other.commit()
    with pytest.raises(Conflict):
        mine.commit()
    after, _ = data.new_repo()
    after.latest_approved(first)
    assert len(after.comments_of_version(version, data.reader)) == 2


def test_まだ書いていない版とコメントも見える(data):
    first = data.ecus[0]
    repo, _ = data.new_repo()
    version = repo.latest_approved(first).id  # 先に読んで覚える
    repo.create_version(first, 3)
    assert repo.max_version(first) == 3
    added = repo.add_comment(
        assessment_id=version, item_id=None, parent_id=None,
        author_id=data.reader, kind="question", body="追加",
    )  # fmt: skip
    seen = [c.id for c, _, _ in repo.comments_of_version(version, data.reader)]
    assert seen == [*data.comments[first], added.id]


def test_覚えたコメントを_ほかの版と取り違えない(data):
    first = data.ecus[0]
    repo, _ = data.new_repo()
    draft = repo.open_version(first)
    assert repo.comments_of_version(draft.id, data.reader) == []
    approved = repo.latest_approved(first)
    assert len(repo.comments_of_version(approved.id, data.reader)) == 2
