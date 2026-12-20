"""PostgreSQL の中身を、同じ番号のまま DynamoDB の表に写す。

使いみち：
- テスト：PostgreSQL に入れたダミーデータ（app.seed）を写し、同じデータで同じ API のテストを
  DynamoDB でも流す（「動かす場所だけを変えた」ことを、同じテストが通ることで確かめる）
- AWS：手元の PostgreSQL のダミーデータを、AWS の DynamoDB に入れる

写した表は空であること（すでに項目があれば、同じキーを上書きする）。キーの形は
app/dynamo_repository.py と同じ関数で組み立てる（2か所で形がずれないように）。
"""

from collections import defaultdict
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.dynamo_repository import (
    DynamoRepository,
    _extra_attrs,
    comment_sk,
    company_key,
    ecu_key,
    ecu_pk,
    login_key,
    pad,
    serialize,
    to_fields,
    uniq_key,
    user_key,
    version_sk,
)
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

# 1回の BatchWriteItem に入れられる件数（出典：
# https://docs.aws.amazon.com/amazondynamodb/latest/APIReference/API_BatchWriteItem.html）
BATCH = 25


def _write(client, table: str, items: list[dict[str, Any]]) -> None:
    for start in range(0, len(items), BATCH):
        requests = [{"PutRequest": {"Item": serialize(i)}} for i in items[start : start + BATCH]]
        pending = {table: requests}
        while pending:
            res = client.batch_write_item(RequestItems=pending)
            pending = res.get("UnprocessedItems") or {}


def _item(key: tuple[str, str], row: object, index: dict[str, str] | None = None, **more):
    return {"PK": key[0], "SK": key[1], "rev": 1, **(index or {}), **to_fields(row), **more}


def copy_to_dynamo(session: Session, client, names: TableNames) -> None:
    """PostgreSQL の全部の表を写す"""
    main, audit = build_items(session)
    _write(client, names.main, main)
    _write(client, names.audit, audit)


def build_items(session: Session) -> tuple[list[dict], list[dict]]:
    """PostgreSQL の中身から、DynamoDB の項目（本体の表, 監査ログの表）を作る"""
    main: list[dict] = []
    audit: list[dict] = []

    companies = list(session.scalars(select(Company)))
    for c in companies:
        main.append(_item(company_key(c.id), c, DynamoRepository._company_index(c.id)))
        main.append(_uniq("COMPANY", c.name, c.id))

    for u in session.scalars(select(User)):
        main.append(_item(user_key(u.id), u, DynamoRepository._user_index(u.company_id, u.id)))
        main.append(_uniq("EMAIL", u.email, u.id))

    for at in session.scalars(select(LoginAttempt)):
        main.append(_item(login_key(at.user_id), at))

    for m in session.scalars(select(MeasureItem)):
        main.append(_item(("ITEMS", pad(m.id)), m))
        main.append(_uniq("ITEMCODE", m.code, m.id))

    ecu_company: dict[int, int] = {}
    for e in session.scalars(select(Ecu)):
        ecu_company[e.id] = e.supplier_id
        main.append(_item(ecu_key(e.supplier_id, e.id), e, DynamoRepository._ecu_index(e)))
        main.append({"PK": f"ECUREF#{e.id}", "SK": "META", "company_id": e.supplier_id})
        main.append(_uniq("PART", f"{e.supplier_id}#{e.part_no}", e.id))

    version_items, versions = _version_items(session, ecu_company)
    main += version_items
    main += _comment_items(session, versions)

    for log in session.scalars(select(AuditLog)):
        audit.append({"PK": "AUDIT", "SK": pad(log.id), **to_fields(log)})

    # 番号の数え上げ（K7）：写した番号の最大から続ける（PostgreSQL の連番と同じ番号を使い続ける）
    for kind, model in (
        ("company", Company),
        ("user", User),
        ("measure_item", MeasureItem),
        ("ecu", Ecu),
        ("assessment", Assessment),
        ("comment", Comment),
        ("audit", AuditLog),
    ):
        last = session.scalar(select(func.max(model.id))) or 0
        main.append({"PK": f"COUNTER#{kind}", "SK": "COUNTER", "last_id": last})
    return main, audit


def _version_items(
    session: Session, ecu_company: dict[int, int]
) -> tuple[list[dict], dict[int, tuple[str, int]]]:
    """版の項目と、版の番号 → (PK, 版)。入力と保存した人は、別の表の行を版の項目の中に入れる"""
    items: list[dict] = []
    entries: dict[int, dict[int, dict]] = defaultdict(dict)
    for en in session.scalars(select(AssessmentEntry)):
        entries[en.assessment_id][en.item_id] = {
            "status": en.status,
            "evidence": en.evidence,
            "planned_date": en.planned_date,
        }
    editors: dict[int, set[int]] = defaultdict(set)
    for ed in session.scalars(select(AssessmentEditor)):
        editors[ed.assessment_id].add(ed.user_id)

    versions: dict[int, tuple[str, int]] = {}
    for a in session.scalars(select(Assessment)):
        pk = ecu_pk(ecu_company[a.ecu_id], a.ecu_id)
        versions[a.id] = (pk, a.version)
        extra = {"entries": entries[a.id], "editors": editors[a.id]}
        items.append(_item((pk, version_sk(a.version)), a, **_extra_attrs(extra)))
    return items, versions


def _comment_items(session: Session, versions: dict[int, tuple[str, int]]) -> list[dict]:
    """コメントと既読の項目。コメントは版と同じ PK に置くので、版の番号から PK を引く"""
    items: list[dict] = []
    for cm in session.scalars(select(Comment)):
        pk, version = versions[cm.assessment_id]
        items.append(_item((pk, comment_sk(version, cm.id)), cm))

    comment_versions = {
        cm_id: aid for cm_id, aid in session.execute(select(Comment.id, Comment.assessment_id))
    }
    for r in session.scalars(select(CommentRead)):
        aid = comment_versions[r.comment_id]
        items.append(
            {
                "PK": f"USER#{r.user_id}",
                "SK": f"READ#{pad(aid)}#{pad(r.comment_id)}",
                "comment_id": r.comment_id,
                "read_at": r.read_at.isoformat(),
            }
        )
    return items


def _uniq(kind: str, value: str, owner_id: int) -> dict[str, Any]:
    pk, sk = uniq_key(kind, value)
    return {"PK": pk, "SK": sk, "owner_id": owner_id}
