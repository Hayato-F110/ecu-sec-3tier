"""マスタ管理（会社・ECU・対策項目の登録）のテスト（docs/test-plans/SC3-16.md の ② M1〜M9）。

権限（M1 の表・食い違う利用者）は tests/test_permissions.py が、権限の表から確かめる。
"""

import json
import threading
import unicodedata

import pytest
from sqlalchemy import Engine, func, select, text, update
from sqlalchemy.orm import Session, sessionmaker

from app.models import Assessment, AssessmentEntry, AuditLog, Company, Ecu, MeasureItem, User
from tests.api_helpers import Api, sql_api, with_revision
from tests.permissions_table import (
    A_ADMIN,
    B_ADMIN,
    CURRENT_PASSWORD,
    OEM,
    OEM_ADMIN,
    SUPPLIER,
    company_named_like,
)
from tests.test_api_ecus import (
    A_APPROVER,
    A_EDITOR,
    B_EDITOR,
    OEM_REVIEWER,
    PENDING,
    full_body,
    snapshot,
)
from tests.test_api_users import client_on, concurrent_engine, wait_for_lock_waiters  # noqa: F401

COMPANIES, ECUS, ITEMS = "/api/companies", "/api/ecus-master", "/api/measure-items"
COMPANY = {"name": "架空新設電装"}
ITEM = {"code": "NEW_ITEM", "title": "新しい対策", "description": "説明\n2行目", "sort_order": 500}
# 登録の本文の欄と、上限の文字数
FIELDS = [
    (COMPANIES, "name", 100),
    (ECUS, "name", 100),
    (ECUS, "part_no", 50),
    (ECUS, "vehicle_model", 100),
    (ITEMS, "code", 30),
    (ITEMS, "title", 100),
    (ITEMS, "description", 4000),
]


def ecu_body(s: Session, letter: str = "a") -> dict:
    company = company_named_like(s, SUPPLIER, letter)
    return {
        "supplier_id": company.id,
        "name": "新しい ECU",
        "part_no": "DMY-NEW1",
        "vehicle_model": "架空セダン",
    }


def body_of(api: Api, path: str) -> dict:
    return {COMPANIES: COMPANY, ITEMS: ITEM}.get(path) or ecu_body(api.session)


def post(api: Api, path: str, body: object, email: str = OEM_ADMIN):
    """片割れのサロゲートも送れるように、JSON の中の \\u の書き方で送る"""
    headers = api.headers(email) | {"Content-Type": "application/json"}
    return api.client.post(path, content=json.dumps(body), headers=headers)


def counts(s: Session) -> tuple:
    s.expire_all()
    return tuple(s.scalar(select(func.count()).select_from(m)) for m in (Company, Ecu, MeasureItem))


def logs(s: Session) -> list:
    rows = s.scalars(select(AuditLog).order_by(AuditLog.id))
    return [(r.user_id, r.action, r.target) for r in rows]


# ---- M1 権限（表で確かめない形） ----


def test_supplier_admin_cannot_register_ecu(api: Api) -> None:
    """サプライヤ管理者は、自社・他社のどちらの番号の正しい本文でも 403 で、増えない"""
    before, n = snapshot(api.session), counts(api.session)
    for letter in ("a", "b"):
        assert post(api, ECUS, ecu_body(api.session, letter), A_ADMIN).status_code == 403
    assert (snapshot(api.session), counts(api.session)) == (before, n)


@pytest.mark.parametrize("path", [COMPANIES, ECUS, ITEMS])
def test_no_token_and_inactive_are_401(api: Api, path: str) -> None:
    n = counts(api.session)
    assert api.client.post(path, json=body_of(api, path)).status_code == 401
    assert api.client.get(path).status_code == 401
    headers = api.headers(OEM_ADMIN)
    api.user(OEM_ADMIN).is_active = False
    api.session.commit()
    assert api.client.post(path, json=body_of(api, path), headers=headers).status_code == 401
    assert counts(api.session) == n


@pytest.mark.parametrize("path", [COMPANIES, ECUS, ITEMS])
def test_snapshot_sees_registration(api: Api, path: str) -> None:
    """「DB は変わらない」を見る snapshot が、会社・ECU・対策項目の増加に気づく"""
    before = snapshot(api.session)
    assert post(api, path, body_of(api, path)).status_code == 200
    api.session.execute(text("DELETE FROM audit_logs WHERE action LIKE '%created'"))
    assert snapshot(api.session) != before


@pytest.mark.parametrize("path", [COMPANIES, ECUS, ITEMS])
@pytest.mark.parametrize(
    ("change", "expected"), [({"is_active": False}, 401), ({"role": "reviewer"}, 403)]
)
def test_admin_removed_while_waiting_cannot_register(
    concurrent_engine: Engine,  # noqa: F811
    path: str,
    change: dict,
    expected: int,
) -> None:
    client, maker = client_on(concurrent_engine), sessionmaker(concurrent_engine)
    with maker() as s:
        admin = s.scalars(select(User).where(User.email == OEM_ADMIN)).one()
        admin.is_active, admin.role = True, "sys_admin"
        s.commit()
        api = sql_api(client, s)
        headers, body, n = api.headers(OEM_ADMIN), body_of(api, path), counts(s)
        company_id, admin_id = admin.company_id, admin.id
    results: list[int] = []
    thread = threading.Thread(
        target=lambda: results.append(client.post(path, json=body, headers=headers).status_code)
    )
    with concurrent_engine.connect() as holder:
        holder.execute(text("SELECT 1 FROM companies WHERE id = :i FOR UPDATE"), {"i": company_id})
        thread.start()
        wait_for_lock_waiters(concurrent_engine, 1)
        with concurrent_engine.begin() as conn:
            conn.execute(update(User).where(User.id == admin_id).values(**change))
        holder.rollback()
    thread.join(timeout=30)
    assert results == [expected]
    with maker() as s:
        assert counts(s) == n


# ---- M2 会社 ----


def test_new_company_gets_its_own_admin(api: Api) -> None:
    res = post(api, COMPANIES, COMPANY)
    assert res.status_code == 200, res.text
    company = res.json()
    assert company == {"id": company["id"], "name": COMPANY["name"], "type": "supplier"}
    listed = api.get(COMPANIES, OEM_ADMIN).json()
    assert company in listed
    expected = api.session.scalars(select(Company).order_by(Company.id))
    assert [c["id"] for c in listed] == [c.id for c in expected]

    new = {
        "email": "new-admin@example.com",
        "password": CURRENT_PASSWORD,
        "role": "supplier_admin",
        "company_id": company["id"],
    }
    assert api.post("/api/users", new, OEM_ADMIN).status_code == 200
    login = api.client.post(
        "/api/auth/login", json={"email": new["email"], "password": CURRENT_PASSWORD}
    )
    assert login.status_code == 200
    headers = {"Authorization": f"Bearer {login.json()['access_token']}"}
    users = api.client.get("/api/users", headers=headers).json()["users"]
    assert [u["email"] for u in users] == [new["email"]]
    assert api.client.get("/api/ecus", headers=headers).json() == []


@pytest.mark.parametrize("extra", [{"type": "supplier"}, {"type": "oem"}, {"id": 1}])
def test_company_type_cannot_be_chosen(api: Api, extra: dict) -> None:
    before = snapshot(api.session)
    assert post(api, COMPANIES, COMPANY | extra).status_code == 422
    assert snapshot(api.session) == before


# ---- M3 ECU ----


def test_new_ecu_belongs_to_that_company_only(api: Api) -> None:
    res = post(api, ECUS, ecu_body(api.session))
    assert res.status_code == 200, res.text
    ecu = res.json()
    company = company_named_like(api.session, SUPPLIER, "a")
    assert ecu == ecu_body(api.session) | {"id": ecu["id"], "supplier_name": company.name}
    assert ecu in api.get(ECUS, OEM_ADMIN).json()
    assert len(api.get(ECUS, OEM_ADMIN).json()) == counts(api.session)[1]

    assert ecu["id"] in [e["id"] for e in api.get("/api/ecus", A_EDITOR).json()]
    assert ecu["id"] not in [e["id"] for e in api.get("/api/ecus", B_EDITOR).json()]
    url = f"/api/ecus/{ecu['id']}"
    assert api.get(f"{url}/assessment", B_EDITOR).status_code == 404
    assert api.get(f"{url}/comments", B_EDITOR).status_code == 404
    assert api.get(f"{url}/assessment", A_EDITOR).json()["assessment"] is None

    rows = api.get("/api/matrix", OEM_REVIEWER).json()["rows"]
    row = next(r for r in rows if r["ecu_id"] == ecu["id"])
    assert row["version"] is None and {c["status"] for c in row["cells"]} == {None}
    confirm = {"result": "confirmed", "version": 1}
    res = api.post(f"/api/matrix/ecus/{ecu['id']}/review", confirm, OEM_REVIEWER)
    assert res.status_code == 409


def test_bad_supplier_is_422(api: Api) -> None:
    oem = company_named_like(api.session, OEM).id
    missing = (api.session.scalar(select(func.max(Company.id))) or 0) + 1000
    before = snapshot(api.session)
    for bad in (oem, missing, 0, -1, 2**63, "1", True, 1.0, None, [1]):
        res = post(api, ECUS, ecu_body(api.session) | {"supplier_id": bad})
        assert res.status_code == 422, (bad, res.text)
    assert snapshot(api.session) == before


# ---- M4 対策項目 ----


def test_new_item_appears_everywhere_in_order(api: Api) -> None:
    first = post(api, ITEMS, ITEM).json()
    second = post(api, ITEMS, ITEM | {"code": "NEW_2"}).json()  # 並び順が同じなら番号の順
    early = post(api, ITEMS, ITEM | {"code": "NEW_0", "sort_order": 0}).json()
    assert first == ITEM | {"id": first["id"]}
    expected = list(
        api.session.scalars(select(MeasureItem.id).order_by(MeasureItem.sort_order, MeasureItem.id))
    )
    assert expected[0] == early["id"]
    assert expected.index(first["id"]) < expected.index(second["id"])
    assert [i["id"] for i in api.get(ITEMS, OEM_ADMIN).json()] == expected
    ecu = api.ecu(PENDING)
    entries = api.get(f"/api/ecus/{ecu.id}/assessment", A_EDITOR).json()["entries"]
    assert [e["item_id"] for e in entries] == expected
    matrix = api.get("/api/matrix", OEM_REVIEWER).json()
    assert [i["id"] for i in matrix["items"]] == expected
    comments = api.get(f"/api/ecus/{ecu.id}/comments", OEM_REVIEWER).json()
    assert [i["id"] for i in comments["items"]] == expected


# ---- M5 文字の値 ----

BAD_TEXTS = [
    "",
    " ",
    "　",
    "​⁠",
    "a\x00b",
    "a\ud800b",
    " a",
    "a ",
    "a  b",
    "a　b",
    "a b",
    "a\tb",
    "a\x7fb",
    "a\u0085b",
    "a​b",
    "a‮b",
]


@pytest.mark.parametrize(("path", "field", "limit"), FIELDS)
def test_bad_text_is_422(api: Api, path: str, field: str, limit: int) -> None:
    before = snapshot(api.session)
    extra = [] if field == "description" else ["a\nb", "a\r\nb"]
    for bad in [*BAD_TEXTS, *extra, "a" * (limit + 1), 1, True, None, ["a"], {"a": 1}]:
        res = post(api, path, body_of(api, path) | {field: bad})
        assert res.status_code == 422, (bad, res.text)
    assert snapshot(api.session) == before


@pytest.mark.parametrize(("path", "field", "limit"), FIELDS)
def test_text_limit_is_counted_after_nfc(api: Api, path: str, field: str, limit: int) -> None:
    # U+0958 は NFC で2文字に増える（合成しない決まりの文字）
    res = post(api, path, body_of(api, path) | {field: "क़" * limit})
    assert res.status_code == 422
    # 分解した形は、NFC で半分になってから数える
    decomposed = unicodedata.normalize("NFD", "が") * limit
    res = post(api, path, body_of(api, path) | {field: decomposed})
    assert res.status_code == 200, res.text
    assert res.json()[field] == "が" * limit


@pytest.mark.parametrize(("path", "field", "limit"), FIELDS)
def test_reason_is_japanese_and_value_is_not_echoed(
    api: Api, path: str, field: str, limit: int
) -> None:
    for bad in ("<script>x</script>  ", "q" * (limit + 1)):
        res = post(api, path, body_of(api, path) | {field: bad})
        detail = res.json()["detail"]
        assert res.status_code == 422 and isinstance(detail, str)
        assert "script" not in detail and "qqq" not in detail and "error" not in detail.lower()


@pytest.mark.parametrize("path", [COMPANIES, ECUS, ITEMS])
def test_bad_shape_is_422(api: Api, path: str) -> None:
    before = snapshot(api.session)
    base = body_of(api, path)
    for bad in (None, [], {}, [base], "x", base | {"extra": 1}, base | {"company_id": 1}):
        assert post(api, path, bad).status_code == 422, bad
    for field in base:
        assert post(api, path, {k: v for k, v in base.items() if k != field}).status_code == 422
    assert snapshot(api.session) == before


def test_sort_order_is_a_small_integer(api: Api) -> None:
    before = snapshot(api.session)
    for bad in (-1, 100_001, 2**63, True, 1.0, 1.5, "1", None):
        assert post(api, ITEMS, ITEM | {"sort_order": bad}).status_code == 422, bad
    assert snapshot(api.session) == before
    for i, good in enumerate((0, 100_000)):
        res = post(api, ITEMS, ITEM | {"code": f"OK{i}", "sort_order": good})
        assert res.status_code == 200


# ---- M6 重複 ----


@pytest.mark.parametrize(
    ("path", "field", "first", "second"),
    [
        (COMPANIES, "name", "Kakuu Denso が", "KAKUU denso " + unicodedata.normalize("NFD", "が")),
        (ECUS, "part_no", "dmy-ga-が", "DMY-GA-" + unicodedata.normalize("NFD", "が")),
        (ITEMS, "code", "dup_が", "DUP_" + unicodedata.normalize("NFD", "が")),
    ],
)  # fmt: skip
def test_duplicates_are_409(api: Api, path: str, field: str, first: str, second: str) -> None:
    assert post(api, path, body_of(api, path) | {field: first}).status_code == 200
    before = snapshot(api.session)
    for dup in (first, second):
        res = post(api, path, body_of(api, path) | {field: dup})
        assert res.status_code == 409, res.text
        assert isinstance(res.json()["detail"], str) and first not in res.json()["detail"]
    assert snapshot(api.session) == before


@pytest.mark.parametrize("path", [COMPANIES, ECUS, ITEMS])
def test_overlap_is_not_reported_as_duplicate(
    api: Api, path: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    # DynamoDB で同じ会社への同時の登録が断られたとき（版の条件）、「同じものがすでに登録
    # されています」と言わない（SC3-22 のレビュー2回目の指摘3）
    from app.api import master
    from app.repository import Overlapped

    def overlapped(*_args: object, **_kwargs: object) -> None:
        raise Overlapped("同じ会社への同時の操作")

    monkeypatch.setattr(master, "log", overlapped)
    before = snapshot(api.session)
    res = post(api, path, body_of(api, path))
    assert res.status_code == 409
    assert res.json() == {"detail": "ほかの操作と重なりました。やり直してください"}
    assert snapshot(api.session) == before


def test_existing_values_are_duplicates_too(api: Api) -> None:
    company = company_named_like(api.session, SUPPLIER, "a")
    code = api.session.scalars(select(MeasureItem.code)).first()
    assert post(api, COMPANIES, {"name": company.name}).status_code == 409
    same = ecu_body(api.session) | {"part_no": PENDING.lower()}
    assert post(api, ECUS, same).status_code == 409
    assert code is not None
    assert post(api, ITEMS, ITEM | {"code": code.lower()}).status_code == 409


def test_same_part_no_in_another_company_is_ok(api: Api) -> None:
    body = ecu_body(api.session, "b") | {"part_no": PENDING}
    assert post(api, ECUS, body).status_code == 200


@pytest.mark.parametrize("path", [COMPANIES, ECUS, ITEMS])
def test_simultaneous_duplicates_are_409(concurrent_engine: Engine, path: str) -> None:  # noqa: F811
    client, maker = client_on(concurrent_engine), sessionmaker(concurrent_engine)
    with maker() as s:
        admin = s.scalars(select(User).where(User.email == OEM_ADMIN)).one()
        admin.is_active, admin.role = True, "sys_admin"
        s.commit()
        api = sql_api(client, s)
        headers, body = api.headers(OEM_ADMIN), body_of(api, path)
        company_id = admin.company_id
    results: list[int] = []

    def run() -> None:
        results.append(client.post(path, json=body, headers=headers).status_code)

    threads = [threading.Thread(target=run) for _ in range(2)]
    with concurrent_engine.connect() as holder:
        holder.execute(text("SELECT 1 FROM companies WHERE id = :i FOR UPDATE"), {"i": company_id})
        for t in threads:
            t.start()
        wait_for_lock_waiters(concurrent_engine, 2)
        holder.rollback()
    for t in threads:
        t.join(timeout=30)
    assert sorted(results) == [200, 409]


# ---- M7 監査ログ ----


@pytest.mark.parametrize(
    ("path", "action", "kind"),
    [
        (COMPANIES, "company_created", "company"),
        (ECUS, "ecu_created", "ecu"),
        (ITEMS, "measure_item_created", "measure_item"),
    ],
)
def test_one_log_per_registration(api: Api, path: str, action: str, kind: str) -> None:
    start = len(logs(api.session))
    body = body_of(api, path)
    made = post(api, path, body).json()
    assert logs(api.session)[start:] == [(api.user(OEM_ADMIN).id, action, f"{kind}:{made['id']}")]
    # 断られた登録（409・422・403・401）では増えない
    for res in (
        post(api, path, body),
        post(api, path, {}),
        post(api, path, body, B_ADMIN),
        api.client.post(path, json=body),
    ):
        assert res.status_code >= 400
    assert len(logs(api.session)) == start + 1
    everything = " ".join(str(row) for row in logs(api.session))
    for value in body.values():
        assert not isinstance(value, str) or value not in everything


# ---- M8・M9 承認との競合 ----


def test_item_registered_between_check_and_commit(concurrent_engine: Engine) -> None:  # noqa: F811
    """承認の確かめと確定の間に項目が登録されても、承認は成り立ち、新しい項目は未入力のまま。
    次の版の申請は、新しい項目を埋めるまで 409"""
    client, maker = client_on(concurrent_engine), sessionmaker(concurrent_engine)
    with maker() as s:
        api = sql_api(client, s)
        for email, role in ((OEM_ADMIN, "sys_admin"), (A_APPROVER, "approver")):
            user = s.scalars(select(User).where(User.email == email)).one()
            user.is_active, user.role = True, role
        s.commit()
        ecu_id = api.ecu(PENDING).id
        admin, approver = api.headers(OEM_ADMIN), api.headers(A_APPROVER)
        editor, reviewer = api.headers(A_EDITOR), api.headers(OEM_REVIEWER)
        pending = s.scalars(
            select(Assessment).where(Assessment.ecu_id == ecu_id, Assessment.status == "pending")
        ).one()
        pending_id, submitter = pending.id, pending.submitted_by
        # 同じ DB の前のテストが項目を確定して増やしていても、承認の確かめ直し（SC3-53）で
        # 止まらないよう、今ある項目をすべて入力済みにする（単独で流すときと同じ形から始める）
        entered = set(
            s.scalars(
                select(AssessmentEntry.item_id).where(AssessmentEntry.assessment_id == pending_id)
            )
        )
        for item_id in s.scalars(select(MeasureItem.id)):
            if item_id not in entered:
                s.add(
                    AssessmentEntry(
                        assessment_id=pending_id, item_id=item_id, status="done", evidence="x"
                    )
                )
        s.commit()
        # 承認が確定の直前（申請者の行の参照の確かめ）で待つように、承認者の行を押さえる
        approver_id = s.scalars(select(User.id).where(User.email == A_APPROVER)).one()
        assert submitter != approver_id
    results: list[int] = []
    url = f"/api/ecus/{ecu_id}"

    def review(action: str, body: dict):
        sent = with_revision(client, f"{url}/{action}", body, approver)
        return client.post(f"{url}/{action}", json=sent, headers=approver)

    thread = threading.Thread(target=lambda: results.append(review("approve", {}).status_code))
    with concurrent_engine.connect() as holder:
        # 監査ログへの書き込みを止める：確かめ（全項目）が終わり、書き込みで待つ
        holder.execute(text("LOCK TABLE audit_logs IN SHARE MODE"))
        thread.start()
        wait_for_lock_waiters(concurrent_engine, 1)
        with maker() as s:
            s.add(MeasureItem(code="BETWEEN", title="間に入った", description="x", sort_order=900))
            s.commit()
        holder.rollback()
    thread.join(timeout=30)
    assert results == [200]
    with maker() as s:
        approved = s.get(Assessment, pending_id)
        assert approved is not None and approved.status == "approved"
        new_item = s.scalars(select(MeasureItem.id).where(MeasureItem.code == "BETWEEN")).one()
        body = full_body(s, "done")
    rows = client.get("/api/matrix", headers=reviewer).json()["rows"]
    row = next(r for r in rows if r["ecu_id"] == ecu_id)
    assert next(c["status"] for c in row["cells"] if c["item_id"] == new_item) is None
    partial = {"entries": [e for e in body["entries"] if e["item_id"] != new_item]}

    def save(entries: dict) -> int:
        sent = with_revision(client, f"{url}/draft", entries, editor)
        return client.put(f"{url}/draft", json=sent, headers=editor).status_code

    assert save(partial) == 200
    assert client.post(f"{url}/submit", headers=editor).status_code == 409
    assert save(body) == 200
    assert client.post(f"{url}/submit", headers=editor).status_code == 200
    # 登録が先に確定していれば、承認は 409 で承認待ちのまま。差し戻しはできる（SC3-53）
    late = {"code": "LATE", "title": "後", "description": "x", "sort_order": 901}
    assert client.post(ITEMS, json=late, headers=admin).status_code == 200
    assert review("approve", {}).status_code == 409
    assert client.get(f"{url}/assessment", headers=approver).json()["can_reject"] is True
    res = review("reject", {"reason": "項目が増えた"})
    assert res.status_code == 200


def test_registration_and_other_work_do_not_block_each_other(
    concurrent_engine: Engine,  # noqa: F811
) -> None:
    """登録と、保存・申請・承認・コメントを同時に流しても、止まらない・500 にならない"""
    client, maker = client_on(concurrent_engine), sessionmaker(concurrent_engine)
    with maker() as s:
        api = sql_api(client, s)
        admin = s.scalars(select(User).where(User.email == OEM_ADMIN)).one()
        admin.is_active, admin.role = True, "sys_admin"
        s.commit()
        ecu_id, draft = api.ecu("DMY-A004").id, full_body(s, "done")
        h = {e: api.headers(e) for e in (OEM_ADMIN, A_EDITOR, A_APPROVER, OEM_REVIEWER)}
        ecu = ecu_body(s)
    url = f"/api/ecus/{ecu_id}"
    question = {"kind": "question", "version": 1, "body": "同時"}
    calls = [
        lambda i: client.post(COMPANIES, json={"name": f"同時{i}"}, headers=h[OEM_ADMIN]),
        lambda i: client.post(ECUS, json=ecu | {"part_no": f"P{i}"}, headers=h[OEM_ADMIN]),
        lambda i: client.post(ITEMS, json=ITEM | {"code": f"S{i}"}, headers=h[OEM_ADMIN]),
        lambda i: client.put(
            f"{url}/draft",
            json=with_revision(client, f"{url}/draft", draft, h[A_EDITOR]),
            headers=h[A_EDITOR],
        ),
        lambda i: client.post(f"{url}/submit", headers=h[A_EDITOR]),
        lambda i: client.post(
            f"{url}/approve",
            json=with_revision(client, f"{url}/approve", {}, h[A_APPROVER]),
            headers=h[A_APPROVER],
        ),
        lambda i: client.post(f"{url}/comments", json=question, headers=h[OEM_REVIEWER]),
    ]
    statuses: list[int] = []

    def run(call) -> None:
        for i in range(4):
            statuses.append(call(i).status_code)

    threads = [threading.Thread(target=run, args=(c,)) for c in calls]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=60)
    assert not any(t.is_alive() for t in threads)
    assert len(statuses) == 4 * len(calls)
    assert all(code < 500 for code in statuses), statuses
