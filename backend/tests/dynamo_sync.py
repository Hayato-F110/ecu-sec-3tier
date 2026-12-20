"""API のテストを DynamoDB でも流すための写し（SC3-22 の L2。テストだけで使う）。

API のテストは、データの準備と結果の確かめに PostgreSQL の接続（session）を直に使う所が多い
（約500か所）。テストを書き換えずに同じテストを DynamoDB でも流すため、API を1回呼ぶごとに：

1. 呼ぶ前：PostgreSQL の今の中身を、DynamoDB の表に写す（テストの中で準備したデータも入る）
2. 呼ぶ：API の処理は、DynamoDB 用の読み書きの層だけで動く（PostgreSQL には触らない）
3. 呼んだあと：DynamoDB の中身を PostgreSQL に戻す（テストが session で結果を確かめられる）
4. さらに、戻した PostgreSQL から作り直した DynamoDB の項目と、実際の DynamoDB の項目が
   同じかを確かめる。DynamoDB 用の層が、一意の予約・ECU の引き当て・索引のキーなどを
   書き忘れたり、違う形で書いたりしていれば、ここで落ちる（写しで隠さない）

車載でいえば、HILS（実機の ECU を模擬の環境につなぐ試験）で、試験の前に状態を流し込み、
試験のあとに読み出して、期待の状態と比べるのに近い。
"""

from collections import defaultdict
from datetime import datetime
from typing import Any

from sqlalchemy import select, text
from sqlalchemy.orm import Session

from app.dynamo_copy import BATCH, build_items
from app.dynamo_repository import _extra_from, deserialize, from_item, serialize
from app.dynamo_tables import TableNames
from app.models import (
    Assessment,
    AssessmentEditor,
    AssessmentEntry,
    AuditLog,
    Comment,
    CommentRead,
    Company,
    Ecu,
    LoginAttempt,
    MeasureItem,
    User,
)

# 番号の列を持つ表（戻したあとに、PostgreSQL の連番を最大の番号に合わせる）
SERIAL_TABLES = (
    "companies",
    "users",
    "measure_items",
    "ecus",
    "assessments",
    "assessment_entries",
    "comments",
    "audit_logs",
)


def _scan(client, table: str) -> list[dict[str, Any]]:
    items: list[dict] = []
    kwargs: dict[str, Any] = {"TableName": table, "ConsistentRead": True}
    while True:
        res = client.scan(**kwargs)
        items.extend(deserialize(i) for i in res["Items"])
        if "LastEvaluatedKey" not in res:
            return items
        kwargs["ExclusiveStartKey"] = res["LastEvaluatedKey"]


Key = tuple[str, str]


def _batch(client, table: str, requests: list[dict]) -> None:
    for start in range(0, len(requests), BATCH):
        pending = {table: requests[start : start + BATCH]}
        while pending:
            pending = client.batch_write_item(RequestItems=pending).get("UnprocessedItems") or {}


def _key(item: dict) -> Key:
    return (item["PK"], item["SK"])


def _without_rev(item: dict) -> dict:
    return {k: v for k, v in item.items() if k != "rev"}


class Mirror:
    """1つのテストの中で、DynamoDB の今の中身を覚えておき、変わった項目だけを写す。

    表を毎回空にして全部を書き直すと、1回の API の呼び出しごとに数百の項目を書き、
    全部のテストで数時間かかる（12/9 に測った：約15分で 5%）。写す結果と、確かめる中身
    （check）は変えない"""

    def __init__(self, session: Session, client, names: TableNames) -> None:
        self.session, self.client, self.names = session, client, names
        # 表の名前 → (PK, SK) → DynamoDB にある項目（最後に書いた・読んだ形）
        self.seen: dict[str, dict[Key, dict]] = {names.main: {}, names.audit: {}}

    def push(self) -> None:
        """PostgreSQL → DynamoDB（前に写した形と違う項目だけを書き、なくなった項目を消す）"""
        self.session.flush()
        main, audit = build_items(self.session)
        for table, items in ((self.names.main, main), (self.names.audit, audit)):
            have = self.seen[table]
            want = {_key(i): i for i in items}
            puts: list[dict] = []
            for key, item in want.items():
                old = have.get(key)
                if key[0].startswith("COUNTER#"):
                    # 数え上げは、取り消しで DynamoDB の側が先に進んでいることがある。戻さない
                    if old is None or int(item["last_id"]) > int(old["last_id"]):
                        puts.append(item)
                elif old is None or _without_rev(old) != _without_rev(item):
                    # 版（rev）は DynamoDB の側の書いた回数。中身が同じなら書き直さない
                    puts.append(item)
            gone = [k for k in have if k not in want and not k[0].startswith("COUNTER#")]
            _batch(self.client, table, [{"PutRequest": {"Item": serialize(i)}} for i in puts])
            _batch(
                self.client,
                table,
                [{"DeleteRequest": {"Key": serialize({"PK": k[0], "SK": k[1]})}} for k in gone],
            )
            for item in puts:
                have[_key(item)] = item
            for key in gone:
                del have[key]

    def pull_and_check(self) -> None:
        """DynamoDB → PostgreSQL（API が変えた項目だけを戻す）。そのあと形を確かめる"""
        now = {table: {_key(i): i for i in _scan(self.client, table)} for table in self.seen}
        changed = {
            table: [i for k, i in now[table].items() if self.seen[table].get(k) != i]
            for table in self.seen
        }
        pull(self.session, changed[self.names.main], changed[self.names.audit])
        self.seen = now
        check(self.session, now[self.names.main], now[self.names.audit], self.names)


def _kind(item: dict) -> str | None:
    pk, sk = item["PK"], item["SK"]
    if pk.startswith(("UNIQ#", "ECUREF#", "COUNTER#")):
        return None  # 本体から作り直せる項目（下の check で比べる）
    if pk == "ITEMS":
        return "item"
    if pk.startswith("USER#"):
        return {"META": "user", "LOGIN": "login"}.get(sk, "read")
    if "#ECU#" in pk:
        if sk == "META":
            return "ecu"
        return "comment" if "#C#" in sk else "version"
    if pk.startswith("CO#"):
        return "company"
    raise AssertionError(f"知らない種類の項目：{pk} {sk}")


def pull(session: Session, main: list[dict], audit: list[dict]) -> None:
    """DynamoDB → PostgreSQL（番号が同じ行は書き換え、ない行は足す。API は行を消さない）"""
    by_kind: dict[str, list[dict]] = defaultdict(list)
    for item in main:
        kind = _kind(item)
        if kind is not None:
            by_kind[kind].append(item)

    # 参照の順（会社 → 利用者・項目 → ECU → 版 → 入力・保存した人 → コメント → 既読）
    for kind, model in (
        ("company", Company),
        ("user", User),
        ("login", LoginAttempt),
        ("item", MeasureItem),
        ("ecu", Ecu),
        ("version", Assessment),
    ):
        for item in by_kind[kind]:
            session.merge(from_item(model, item))
    session.flush()

    for item in by_kind["version"]:
        _pull_inside_of_version(session, item)
    session.flush()

    for item in by_kind["comment"]:
        session.merge(from_item(Comment, item))
    session.flush()
    for item in by_kind["read"]:
        session.merge(
            CommentRead(
                user_id=int(item["PK"].removeprefix("USER#")),
                comment_id=int(item["comment_id"]),
                read_at=datetime.fromisoformat(item["read_at"]),
            )
        )
    for item in audit:
        session.merge(from_item(AuditLog, item))
    session.flush()

    # DynamoDB で作った番号のあとに、テストが PostgreSQL で行を足しても番号がぶつからないように
    for table in SERIAL_TABLES:
        session.execute(
            text(
                f"SELECT setval(pg_get_serial_sequence('{table}', 'id'), "  # noqa: S608
                f"GREATEST((SELECT COALESCE(MAX(id), 0) FROM {table}), 1))"
            )
        )


def _pull_inside_of_version(session: Session, item: dict) -> None:
    """版の項目の中に入っている、対策項目ごとの入力と保存した人を、PostgreSQL の別の表に戻す"""
    aid = int(item["id"])
    extra = _extra_from(item)
    existing = {
        e.item_id: e
        for e in session.scalars(
            select(AssessmentEntry).where(AssessmentEntry.assessment_id == aid)
        )
    }
    for item_id, e in extra["entries"].items():
        row = existing.get(item_id) or AssessmentEntry(assessment_id=aid, item_id=item_id)
        row.status, row.evidence, row.planned_date = (
            e["status"],
            e["evidence"],
            e["planned_date"],
        )
        session.add(row)
    for user_id in extra["editors"]:
        session.merge(AssessmentEditor(assessment_id=aid, user_id=user_id))


def _comparable(items: list[dict]) -> dict[tuple[str, str], dict]:
    # 版（rev）は書いた回数で変わり、数え上げは取り消しで番号が飛ぶので比べない
    return {
        (i["PK"], i["SK"]): {k: v for k, v in i.items() if k != "rev"}
        for i in items
        if not i["PK"].startswith("COUNTER#")
    }


def check(
    session: Session, main: dict[Key, dict], audit: dict[Key, dict], names: TableNames
) -> None:
    """戻した PostgreSQL から作り直した項目と、実際の DynamoDB の項目（main・audit）が同じか"""
    want_main, want_audit = build_items(session)
    for table, expected, actual in (
        (names.main, want_main, main),
        (names.audit, want_audit, audit),
    ):
        want = _comparable(expected)
        got = _comparable(list(actual.values()))
        missing = sorted(set(want) - set(got))
        extra = sorted(set(got) - set(want))
        differ = sorted(k for k in set(want) & set(got) if want[k] != got[k])
        assert not (missing or extra or differ), (
            f"DynamoDB の中身が、PostgreSQL から作り直した形と違う（{table}）："
            f"足りない {missing[:5]}、余分 {extra[:5]}、違う "
            f"{[(k, want[k], got[k]) for k in differ[:3]]}"
        )
