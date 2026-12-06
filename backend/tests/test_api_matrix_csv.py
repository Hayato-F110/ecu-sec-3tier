"""マトリクスの絞り込みと CSV の出力の API のテスト（docs/test-plans/SC3-17.md の C1〜C6）。

決めたこと（2026-12-01・12-03 にオーナーが承認）：
- Q：絞り込みは API に寄せる（`supplier_id`・`review_status`・`item_status`）。
  値が決まりの外なら 422
- R：`item_status` は「その状態の対策項目を1つ以上もつ ECU」
- M：CSV はすべての値を `"` で囲み、`=`・`+`・`-`・`@`・タブ・CR で始まる値の先頭に `'` を付ける
- P：CSV は状態だけ（根拠の文・コメントは出さない）
- 監査ログに `matrix_exported`（条件と件数）

期待値は、絞り込みなしの JSON の応答をテストの中で絞って求める（実装の関数を使わない）。
権限（メーカーの2役割は 200、サプライヤは 403、401）は permissions_table.py の行で確かめる（C1）。
"""

import csv
import io
from typing import Any

import pytest
from sqlalchemy import func, select

from app.models import AuditLog, Comment, Company, User
from tests.api_helpers import Api
from tests.test_api_matrix import (
    MARK_APPROVED,
    OEM_REVIEWER,
    OEM_USERS,
    SUPPLIER_USERS,
    add_version,
    company_of,
    matrix,
    new_ecu,
)

URL = "/api/matrix"
CSV_URL = "/api/matrix.csv"
BOM = chr(0xFEFF)  # UTF-8 の印
FIXED_HEADERS = ["会社", "ECU", "品番", "車種", "版", "確認状況"]
DANGEROUS_FIRST = ("=", "+", "-", "@", "\t", "\r")


def audit_count(api: Api, action: str | None = None) -> int:
    query = select(func.count()).select_from(AuditLog)
    if action is not None:
        query = query.where(AuditLog.action == action)
    return api.session.scalar(query)


def read_csv(api: Api, query: str = "", email: str = OEM_REVIEWER) -> tuple[str, list[list[str]]]:
    api.session.commit()
    res = api.get(CSV_URL + query, email)
    assert res.status_code == 200, res.text
    assert res.headers["content-type"].startswith("text/csv")
    assert "charset=utf-8" in res.headers["content-type"].lower()
    assert "attachment" in res.headers["content-disposition"]
    assert "matrix.csv" in res.headers["content-disposition"]
    text = res.content.decode("utf-8")
    assert text.startswith(BOM)  # Excel で文字化けしないための印
    return text, list(csv.reader(io.StringIO(text[len(BOM) :], newline="")))


def unformula(value: str) -> str:
    """CSV の書き方（M）で付けた先頭の ' を外す。"""
    return value[1:] if value.startswith("'") and value[1:2] in DANGEROUS_FIRST else value


def filtered(whole: dict[str, Any], **cond: Any) -> list[dict[str, Any]]:
    """絞り込みなしの応答を、決めた意味（Q・R）でテストの中で絞る。"""
    rows = whole["rows"]
    if "supplier_id" in cond:
        rows = [r for r in rows if r["supplier_id"] == cond["supplier_id"]]
    if "review_status" in cond:
        rows = [r for r in rows if r["review_status"] == cond["review_status"]]
    if "item_status" in cond:
        rows = [r for r in rows if any(c["status"] == cond["item_status"] for c in r["cells"])]
    return rows


def prepare_mixed(api: Api) -> None:
    """確認状況・項目の状態がそろわない ECU を作る（全部同じ形だと、絞り込みの誤りで通る）。"""
    s = api.session
    add_version(s, new_ecu(s, "CSV-T-CONF"), 1, "approved", "done", review_status="confirmed")
    add_version(
        s, new_ecu(s, "CSV-T-CHG"), 1, "approved", "not_done", review_status="change_requested"
    )
    add_version(s, new_ecu(s, "CSV-T-NA"), 1, "approved", "not_applicable")
    add_version(s, new_ecu(s, "CSV-T-DRAFT"), 1, "draft", "in_progress")


# ---- C2 絞り込み ----


@pytest.mark.parametrize(
    "cond",
    [
        {"supplier_id": "a"},
        {"review_status": "confirmed"},
        {"review_status": "change_requested"},
        {"review_status": "unreviewed"},
        {"item_status": "not_done"},
        {"item_status": "not_applicable"},
        {"supplier_id": "a", "review_status": "unreviewed"},
        {"supplier_id": "a", "item_status": "done"},
        {"supplier_id": "a", "review_status": "change_requested", "item_status": "not_done"},
    ],
    ids=lambda c: "&".join(f"{k}={v}" for k, v in c.items()),
)
def test_filters_match_the_decided_meaning(api: Api, cond: dict[str, str]) -> None:
    prepare_mixed(api)
    whole = matrix(api)
    assert len(whole["rows"]) == 34  # ダミーの 30 件と、ここで作った 4 件
    a = company_of(api.session, "a-editor@example.com").id
    real = {k: (a if v == "a" else v) for k, v in cond.items()}
    query = "?" + "&".join(f"{k}={v}" for k, v in real.items())
    res = api.get(URL + query, OEM_REVIEWER)
    assert res.status_code == 200, res.text
    body = res.json()
    expected = filtered(whole, **real)
    assert expected != []  # 0件どうしの比べで通らない
    assert expected != whole["rows"]  # 絞り込みを読まない実装で通らない
    assert body["rows"] == expected
    assert body["items"] == whole["items"]  # 列（対策項目）は絞らない


def test_unknown_or_other_company_gives_no_rows(api: Api) -> None:
    oem = company_of(api.session, OEM_REVIEWER).id
    biggest = api.session.scalar(select(func.max(Company.id)))
    for supplier_id in (oem, biggest + 1000):
        res = api.get(f"{URL}?supplier_id={supplier_id}", OEM_REVIEWER)
        assert res.status_code == 200, res.text
        assert res.json()["rows"] == []
        assert len(res.json()["items"]) == 10


@pytest.mark.parametrize(
    "query",
    [
        "?supplier_id=abc",
        "?supplier_id=0",
        "?supplier_id=-1",
        f"?supplier_id={2**63}",
        "?review_status=bogus",
        "?review_status=",
        "?item_status=bogus",
        "?item_status=approved",
    ],
)
@pytest.mark.parametrize("url", [URL, CSV_URL])
def test_values_outside_the_rules_are_422_and_not_logged(api: Api, url: str, query: str) -> None:
    before = audit_count(api)
    res = api.get(url + query, OEM_REVIEWER)
    assert res.status_code == 422, res.text
    assert audit_count(api) == before


def test_unknown_parameters_are_ignored(api: Api) -> None:
    whole = matrix(api)
    b = company_of(api.session, "b-editor@example.com").id
    res = api.get(f"{URL}?company_id={b}&ecu_id=1", OEM_REVIEWER)
    assert res.status_code == 200
    assert res.json() == whole


# ---- C3 CSV の中身 ----


def test_csv_rows_and_order_match_the_json(api: Api) -> None:
    prepare_mixed(api)
    whole = matrix(api)
    _, table = read_csv(api)
    header, *rows = table
    assert header == FIXED_HEADERS + [i["code"] for i in whole["items"]]
    assert len(rows) == len(whole["rows"]) == 34
    for got, row in zip(rows, whole["rows"], strict=True):
        expected = [
            row["supplier_name"],
            row["ecu_name"],
            row["part_no"],
            row["vehicle_model"],
            "" if row["version"] is None else str(row["version"]),
            row["review_status"] or "",
            *[c["status"] or "" for c in row["cells"]],
        ]
        assert [unformula(v) for v in got] == expected


def test_csv_uses_the_same_filters(api: Api) -> None:
    prepare_mixed(api)
    whole = matrix(api)
    a = company_of(api.session, "a-editor@example.com").id
    _, table = read_csv(api, f"?supplier_id={a}&item_status=not_done")
    expected = filtered(whole, supplier_id=a, item_status="not_done")
    assert expected != []
    assert [r[2] for r in table[1:]] == [r["part_no"] for r in expected]


def test_ecu_without_approved_version_has_empty_cells(api: Api) -> None:
    s = api.session
    add_version(s, new_ecu(s, "CSV-T-ONLYDRAFT"), 1, "draft", "done", evidence=MARK_APPROVED)
    _, table = read_csv(api)
    row = next(r for r in table[1:] if r[2] == "CSV-T-ONLYDRAFT")
    assert row[4:] == [""] * (len(table[0]) - 4)


# ---- C4 CSV の書き方 ----

TRICKY = {
    "name": '=HYPERLINK("http://example.invalid","x")',
    "part_no": "+CSV-T-1",
    "vehicle_model": "-2+3",
}
TRICKY_MORE = [
    ("@SUM(A1)", "CSV-T-2", "\tタブ"),
    ("\r改行", "CSV-T-3", 'ダブル"クォート"'),
    ("行\nまたぎ", "CSV-T-4", "ふつう, カンマ"),
]


def test_csv_quotes_every_value_and_neutralizes_formulas(api: Api) -> None:
    s = api.session
    made = [new_ecu(s, TRICKY["part_no"], TRICKY["name"])]
    made[0].vehicle_model = TRICKY["vehicle_model"]
    for name, part_no, model in TRICKY_MORE:
        ecu = new_ecu(s, part_no, name)
        ecu.vehicle_model = model
        made.append(ecu)
    s.flush()
    text, table = read_csv(api)
    for ecu in made:
        row = next(r for r in table[1:] if unformula(r[2]) == ecu.part_no)
        for got, original in zip(row[1:4], (ecu.name, ecu.part_no, ecu.vehicle_model), strict=True):
            if original.startswith(DANGEROUS_FIRST):
                assert got == "'" + original, (got, original)
            else:
                assert got == original, (got, original)
    # すべての値が " で囲まれている（読み戻しが同じでも、囲まない実装を見つける）
    body = text[len(BOM) :]
    reader_fields = sum(len(r) for r in table)
    assert body.count('"') >= 2 * reader_fields
    assert body.startswith('"')


TRICKY_SPACED = [
    # 表計算ソフトによっては、読み込むときに先頭の空白を外したり、全角の ＝ を式とみなしたりする
    # （SC3-17 レビュー1回目の6）
    (' =HYPERLINK("http://example.invalid","x")', "CSV-T-5"),
    ("＝1+1", "CSV-T-6"),
    ("　@SUM(A1)", "CSV-T-7"),
    ("＋1", "CSV-T-8"),
    ("－1", "CSV-T-9"),
    ("＠SUM(A1)", "CSV-T-10"),
]


@pytest.mark.parametrize(("name", "part_no"), TRICKY_SPACED)
def test_csv_neutralizes_formulas_after_spaces_and_fullwidth(
    api: Api, name: str, part_no: str
) -> None:
    s = api.session
    new_ecu(s, part_no, name)
    s.flush()
    _, table = read_csv(api)
    row = next(r for r in table[1:] if r[2] == part_no)
    assert row[1] == "'" + name


# ---- C5 根拠・コメントを出さない ----


def test_csv_has_no_evidence_or_comments(api: Api) -> None:
    s = api.session
    a = add_version(s, new_ecu(s, "CSV-T-SECRET"), 1, "approved", "done", evidence=MARK_APPROVED)
    author = s.scalars(select(User).where(User.email == OEM_REVIEWER)).one()
    s.add(Comment(assessment_id=a.id, author_id=author.id, kind="question", body="MARK-COMMENT"))
    s.flush()
    text, table = read_csv(api)
    assert any(r[2] == "CSV-T-SECRET" for r in table[1:])  # 行そのものはある
    assert MARK_APPROVED not in text
    assert "MARK-COMMENT" not in text


# ---- C6 監査ログ ----


@pytest.mark.parametrize("email", OEM_USERS)
def test_export_is_logged_with_conditions_and_count(api: Api, email: str) -> None:
    a = company_of(api.session, "a-editor@example.com").id
    before = audit_count(api, "matrix_exported")
    _, table = read_csv(api, f"?supplier_id={a}&review_status=unreviewed", email)
    api.session.expire_all()
    assert audit_count(api, "matrix_exported") == before + 1
    log = api.session.scalars(
        select(AuditLog).where(AuditLog.action == "matrix_exported").order_by(AuditLog.id.desc())
    ).first()
    assert log.user_id == api.user(email).id
    assert f"supplier_id={a}" in log.target
    assert "review_status=unreviewed" in log.target
    assert f"rows={len(table) - 1}" in log.target


def test_json_matrix_is_not_logged(api: Api) -> None:
    before = audit_count(api)
    matrix(api)
    assert audit_count(api) == before


@pytest.mark.parametrize("email", SUPPLIER_USERS[:3])
def test_supplier_and_anonymous_are_refused_and_not_logged(api: Api, email: str) -> None:
    before = audit_count(api)
    assert api.get(CSV_URL, email).status_code == 403
    assert api.client.get(CSV_URL).status_code == 401
    assert audit_count(api) == before
