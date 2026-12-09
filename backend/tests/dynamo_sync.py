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


def _clear(client, table: str) -> None:
    keys = [{"PK": i["PK"], "SK": i["SK"]} for i in _scan(client, table)]
    for start in range(0, len(keys), BATCH):
        requests = [{"DeleteRequest": {"Key": serialize(k)}} for k in keys[start : start + BATCH]]
        pending = {table: requests}
        while pending:
            pending = client.batch_write_item(RequestItems=pending).get("UnprocessedItems") or {}


def _write(client, table: str, items: list[dict]) -> None:
    for start in range(0, len(items), BATCH):
        requests = [{"PutRequest": {"Item": serialize(i)}} for i in items[start : start + BATCH]]
        pending = {table: requests}
        while pending:
            pending = client.batch_write_item(RequestItems=pending).get("UnprocessedItems") or {}


def push(session: Session, client, names: TableNames) -> None:
    """PostgreSQL → DynamoDB（表を空にしてから、今の中身を書く）"""
    session.flush()
    main, audit = build_items(session)
    for table in (names.main, names.audit):
        _clear(client, table)
    _write(client, names.main, main)
    _write(client, names.audit, audit)


def _kind(item: dict) -> str | None:
    pk, sk = item["PK"], item["SK"]
    if pk.startswith(("UNIQ#", "ECUREF#", "COUNTER#")):
        return None  # 本体から作り直せる項目（下の check で比べる）
    if pk == "ITEMS":
        return "item"
    if pk.startswith("USER#"):
        return "user" if sk == "META" else "read"
    if "#ECU#" in pk:
        if sk == "META":
            return "ecu"
        return "comment" if "#C#" in sk else "version"
    if pk.startswith("CO#"):
        return "company"
    raise AssertionError(f"知らない種類の項目：{pk} {sk}")


def pull(session: Session, client, names: TableNames) -> None:
    """DynamoDB → PostgreSQL（番号が同じ行は書き換え、ない行は足す。API は行を消さない）"""
    by_kind: dict[str, list[dict]] = defaultdict(list)
    for item in _scan(client, names.main):
        kind = _kind(item)
        if kind is not None:
            by_kind[kind].append(item)

    # 参照の順（会社 → 利用者・項目 → ECU → 版 → 入力・保存した人 → コメント → 既読）
    for kind, model in (
        ("company", Company),
        ("user", User),
        ("item", MeasureItem),
        ("ecu", Ecu),
        ("version", Assessment),
    ):
        for item in by_kind[kind]:
            session.merge(from_item(model, item))
    session.flush()

    for item in by_kind["version"]:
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
    for item in _scan(client, names.audit):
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


def _comparable(items: list[dict]) -> dict[tuple[str, str], dict]:
    # 版（rev）は書いた回数で変わり、数え上げは取り消しで番号が飛ぶので比べない
    return {
        (i["PK"], i["SK"]): {k: v for k, v in i.items() if k != "rev"}
        for i in items
        if not i["PK"].startswith("COUNTER#")
    }


def check(session: Session, client, names: TableNames) -> None:
    """戻した PostgreSQL から作り直した項目と、実際の DynamoDB の項目が同じか"""
    main, audit = build_items(session)
    for table, expected in ((names.main, main), (names.audit, audit)):
        want = _comparable(expected)
        got = _comparable(_scan(client, table))
        missing = sorted(set(want) - set(got))
        extra = sorted(set(got) - set(want))
        differ = sorted(k for k in set(want) & set(got) if want[k] != got[k])
        assert not (missing or extra or differ), (
            f"DynamoDB の中身が、PostgreSQL から作り直した形と違う（{table}）："
            f"足りない {missing[:5]}、余分 {extra[:5]}、違う "
            f"{[(k, want[k], got[k]) for k in differ[:3]]}"
        )
