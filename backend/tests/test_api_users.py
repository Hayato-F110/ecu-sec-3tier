"""ユーザー管理とパスワードの変更の API のテスト（docs/test-plans/SC3-16.md）。"""

import json
import threading
import time
import unicodedata
from collections.abc import Iterator
from datetime import UTC, datetime, timedelta

import pytest
from alembic import command
from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine, func, select, text, update
from sqlalchemy.exc import DBAPIError, OperationalError
from sqlalchemy.orm import Session, sessionmaker

from app import password_policy
from app.config import get_settings
from app.db import make_engine
from app.deps import get_db
from app.main import create_app
from app.models import (
    Assessment,
    AssessmentEditor,
    AuditLog,
    Company,
    LoginAttempt,
    MeasureItem,
    User,
)
from app.security import hash_password, verify_password
from app.seed import seed
from tests.api_helpers import Api, sql_api
from tests.conftest import (
    TEST_DB,
    alembic_config,
    drop_test_database,
    recreate_test_database,
)
from tests.permissions_table import (
    A_ADMIN,
    A_USERS,
    B_ADMIN,
    B_USERS,
    CURRENT_PASSWORD,
    NEW_PASSWORD,
    OEM_ADMIN,
    OEM_ROLES,
    ROUTES,
    SUPPLIER_ROLES,
    Route,
    company_named_like,
    draft_body,
    make_inactive_user,
    user_missing,
    with_current_passwords,
)
from tests.test_api_ecus import DRAFT, PENDING, REJECTED, snapshot

USERS = "/api/users"
ME = "/api/me/password"
A_EDITOR, A_APPROVER, _ = A_USERS
NEW = {"email": "new-user@example.com", "password": NEW_PASSWORD, "role": "editor"}


def full_body(api: Api) -> dict:
    # ダミーデータの版は全部の項目が入力済みなので、1項目の保存でも申請できる。
    # 中身の印（SC3-51）は ECU ごとに違うので外し、Api.put に保存先の印を付けさせる
    return {"entries": draft_body(api.session)["entries"]}


def patch(api: Api, target: str | int, body: object, email: str = A_ADMIN):
    user_id = target if isinstance(target, int) else api.user(target).id
    return api.client.patch(f"{USERS}/{user_id}", json=body, headers=api.headers(email))


def login(api: Api, email: str, password: str) -> int:
    body = {"email": email, "password": password}
    return api.client.post("/api/auth/login", json=body).status_code


def logs(api: Api) -> list[tuple]:
    rows = api.session.scalars(select(AuditLog).order_by(AuditLog.id))
    return [(x.user_id, x.action, x.target) for x in rows]


# ---- #1 一覧 ----


def test_list_is_exactly_own_company(api: Api) -> None:
    a = api.user(A_ADMIN).company_id
    expected = set(api.session.scalars(select(User.id).where(User.company_id == a)))
    res = api.get(USERS, A_ADMIN)
    assert {u["id"] for u in res.json()["users"]} == expected
    assert [c["id"] for c in res.json()["companies"]] == [a]
    assert set(res.json()["users"][0]) == {
        "id",
        "company_id",
        "company_name",
        "email",
        "role",
        "is_active",
        "is_me",
        "login_locked",
    }
    assert [u["email"] for u in res.json()["users"] if u["is_me"]] == [A_ADMIN]


def test_sys_admin_sees_everyone(api: Api) -> None:
    res = api.get(USERS, OEM_ADMIN)
    assert {u["id"] for u in res.json()["users"]} == set(api.session.scalars(select(User.id)))
    assert {c["id"] for c in res.json()["companies"]} == set(
        api.session.scalars(select(Company.id))
    )


def test_no_response_has_hash(api: Api) -> None:
    with_current_passwords(api.session)
    texts = [
        api.get(USERS, OEM_ADMIN).text,
        api.post(USERS, NEW, A_ADMIN).text,
        patch(api, A_EDITOR, {"role": "approver"}).text,
    ]
    for body in texts:
        assert "$2b$" not in body and "password" not in body


# ---- #3 他社・存在しない番号（権限の表のテストに足す分） ----


@pytest.mark.parametrize("email", [B_USERS[0], B_USERS[1], "oem-reviewer@example.com"])
def test_non_admin_is_same_403_for_every_id(api: Api, email: str) -> None:
    ids = [
        api.user(B_ADMIN).id,
        api.user(A_EDITOR).id,
        make_inactive_user(api.session).id,
        user_missing(api.session)["user_id"],
    ]
    before = snapshot(api.session)
    seen = set()
    for user_id in ids:
        res = patch(api, user_id, {"is_active": False}, email)
        seen.add((res.status_code, res.text, res.headers.get("content-type")))
    assert len(seen) == 1 and seen.pop()[0] == 403
    assert snapshot(api.session) == before


@pytest.mark.parametrize("body", [{}, {"role": "x"}, {"is_active": None}, {"role": "reviewer"}])
def test_other_company_is_404_even_with_bad_body(api: Api, body: dict) -> None:
    """他社の利用者では、本文の誤りより先に 404（番号を数える攻撃に、本文で差を出さない）"""
    other = patch(api, A_EDITOR, body, B_ADMIN)
    none = patch(api, user_missing(api.session)["user_id"], body, B_ADMIN)
    assert other.status_code == none.status_code == 404
    assert other.content == none.content


def test_huge_id_is_not_500(api: Api) -> None:
    assert patch(api, 2**63, {"is_active": False}).status_code in (404, 422)


# ---- #4・#5 追加 ----


def test_created_user_belongs_to_own_company_and_can_log_in(api: Api) -> None:
    res = api.post(USERS, NEW, A_ADMIN)
    assert res.status_code == 200, res.text
    user = api.user(NEW["email"])
    assert user.company_id == api.user(A_ADMIN).company_id
    assert user.role == "editor" and user.is_active
    assert res.json()["id"] == user.id
    assert login(api, NEW["email"], NEW_PASSWORD) == 200
    assert login(api, NEW["email"], NEW_PASSWORD + "x") == 401


@pytest.mark.parametrize("owner", [A_ADMIN, B_ADMIN, OEM_ADMIN])
def test_supplier_admin_cannot_choose_company(api: Api, owner: str) -> None:
    before = snapshot(api.session)
    res = api.post(USERS, NEW | {"company_id": api.user(owner).company_id}, A_ADMIN)
    assert res.status_code == 422
    assert snapshot(api.session) == before


@pytest.mark.parametrize("role", SUPPLIER_ROLES + OEM_ROLES)
def test_roles_supplier_admin_can_create(api: Api, role: str) -> None:
    before = snapshot(api.session)
    res = api.post(USERS, NEW | {"role": role}, A_ADMIN)
    assert res.status_code == (200 if role in SUPPLIER_ROLES else 422)
    if role in OEM_ROLES:
        assert snapshot(api.session) == before


@pytest.mark.parametrize("role", SUPPLIER_ROLES + OEM_ROLES)
@pytest.mark.parametrize("owner", [A_ADMIN, OEM_ADMIN])
def test_roles_sys_admin_can_create(api: Api, role: str, owner: str) -> None:
    company_id = api.user(owner).company_id
    fits = (role in SUPPLIER_ROLES) == (owner == A_ADMIN)
    before = snapshot(api.session)
    res = api.post(USERS, NEW | {"role": role, "company_id": company_id}, OEM_ADMIN)
    assert res.status_code == (200 if fits else 422), res.text
    if fits:
        assert api.user(NEW["email"]).company_id == company_id
    else:
        assert snapshot(api.session) == before


@pytest.mark.parametrize("company_id", [None, 999_999, 0, -1, 2**63, "1", True])
def test_sys_admin_needs_existing_company(api: Api, company_id: object) -> None:
    before = snapshot(api.session)
    res = api.post(USERS, NEW | {"company_id": company_id}, OEM_ADMIN)
    assert res.status_code == 422
    assert snapshot(api.session) == before


def test_sys_admin_without_company_is_422(api: Api) -> None:
    assert api.post(USERS, NEW, OEM_ADMIN).status_code == 422


# ---- #6 変更 ----


@pytest.mark.parametrize("admin", [A_ADMIN, OEM_ADMIN])
def test_role_and_active_can_change(api: Api, admin: str) -> None:
    res = patch(api, A_EDITOR, {"role": "approver", "is_active": False}, admin)
    assert res.status_code == 200
    assert (res.json()["role"], res.json()["is_active"]) == ("approver", False)
    user = api.user(A_EDITOR)
    assert (user.role, user.is_active) == ("approver", False)


@pytest.mark.parametrize(
    "extra",
    [
        {"company_id": 1},
        {"email": "x@example.com"},
        {"password": NEW_PASSWORD},
        {"password_hash": "x"},
        {"id": 1},
    ],
)
def test_other_fields_cannot_change(api: Api, extra: dict) -> None:
    before = snapshot(api.session)
    assert patch(api, A_EDITOR, {"role": "approver"} | extra).status_code == 422
    assert snapshot(api.session) == before


@pytest.mark.parametrize(
    "body",
    [
        {},
        None,
        [],
        {"role": None},
        {"is_active": None},
        {"is_active": "false"},
        {"is_active": 0},
        {"role": "x"},
        {"role": ""},
        {"role": "reviewer"},
        {"role": "sys_admin"},
    ],
)
def test_bad_patch_body_is_422(api: Api, body: object) -> None:
    before = snapshot(api.session)
    assert patch(api, A_EDITOR, body).status_code == 422
    assert snapshot(api.session) == before


def test_sys_admin_cannot_mix_role_and_company_type(api: Api) -> None:
    assert patch(api, A_EDITOR, {"role": "sys_admin"}, OEM_ADMIN).status_code == 422
    assert patch(api, "oem-reviewer@example.com", {"role": "editor"}, OEM_ADMIN).status_code == 422


# ---- #7 無効化 ----


def test_deactivated_user_is_locked_out_at_once_and_history_stays(api: Api) -> None:
    with_current_passwords(api.session)
    user_id = api.user(A_EDITOR).id
    headers = api.headers(A_EDITOR)
    assert api.get("/api/ecus", headers=headers).status_code == 200
    count = select(func.count()).select_from(AuditLog).where(AuditLog.user_id == user_id)
    submitted = select(func.count()).select_from(Assessment)
    submitted = submitted.where(Assessment.submitted_by == user_id)
    kept = api.session.scalar(count), api.session.scalar(submitted)
    assert kept[1] > 0

    assert patch(api, A_EDITOR, {"is_active": False}).status_code == 200
    assert api.get("/api/ecus", headers=headers).status_code == 401
    assert login(api, A_EDITOR, CURRENT_PASSWORD) == 401
    assert api.session.get(User, user_id) is not None
    # ログインの失敗が1件増えるだけで、前の記録は残る
    assert (api.session.scalar(count) - 1, api.session.scalar(submitted)) == kept

    assert patch(api, A_EDITOR, {"is_active": True}).status_code == 200
    assert login(api, A_EDITOR, CURRENT_PASSWORD) == 200


# ---- #8 自分自身・同時の変更 ----


@pytest.mark.parametrize("admin", [A_ADMIN, OEM_ADMIN])
@pytest.mark.parametrize("body", [{"is_active": False}, {"is_active": True}, "role", "same_role"])
def test_cannot_change_self(api: Api, admin: str, body: object) -> None:
    other = {A_ADMIN: "editor", OEM_ADMIN: "reviewer"}[admin]
    if body == "role":
        body = {"role": other}
    elif body == "same_role":
        body = {"role": api.user(admin).role}
    before = snapshot(api.session)
    assert patch(api, admin, body, admin).status_code == 409
    assert snapshot(api.session) == before


@pytest.fixture(scope="module")
def concurrent_engine() -> Iterator[Engine]:
    """確定して使う専用の DB（ほかのテストの取り消す方式では、2つの接続から同じ行が見えない）"""
    url = recreate_test_database(f"{TEST_DB}_concurrent")
    command.upgrade(alembic_config(url), "head")
    eng = create_engine(url)
    with Session(eng) as s:
        seed(s)
        s.commit()
    yield eng
    eng.dispose()
    drop_test_database(f"{TEST_DB}_concurrent")


def wait_for_lock_waiters(eng: Engine, count: int) -> None:
    query = text(
        "SELECT count(*) FROM pg_stat_activity"
        " WHERE datname = current_database() AND wait_event_type = 'Lock'"
    )
    for _ in range(200):
        with eng.connect() as conn:
            if conn.scalar(query) >= count:
                return
        time.sleep(0.05)
    pytest.fail("2つの操作がロックを待つ形にならなかった")


OFF, DOWN = {"is_active": False}, {"role": "editor"}


@pytest.mark.parametrize(("first", "second"), [(OFF, OFF), (DOWN, DOWN), (OFF, DOWN)])
def test_two_admins_cannot_remove_each_other(
    concurrent_engine: Engine, first: dict, second: dict
) -> None:
    maker = sessionmaker(concurrent_engine)
    names = [A_ADMIN, "a-second-admin@example.com"]
    with maker() as s:
        company = company_named_like(s, "supplier", "a")
        if s.scalars(select(User).where(User.email == names[1])).one_or_none() is None:
            s.add(
                User(
                    company_id=company.id, email=names[1], password_hash="!", role="supplier_admin"
                )
            )
        for user in s.scalars(select(User).where(User.email.in_(names))):
            user.is_active, user.role = True, "supplier_admin"
        s.commit()
        company_id = company.id
        ids = [s.scalars(select(User.id).where(User.email == n)).one() for n in names]

    client = client_on(concurrent_engine)
    results: list[int] = []

    def run(caller: int, target: int, body: dict) -> None:
        with maker() as s:
            api = sql_api(client, s)
            headers = api.headers_for(s.get(User, caller))  # type: ignore[arg-type]
            s.rollback()
            res = api.client.patch(f"{USERS}/{target}", json=body, headers=headers)
            results.append(res.status_code)

    threads = [
        threading.Thread(target=run, args=(ids[0], ids[1], first)),
        threading.Thread(target=run, args=(ids[1], ids[0], second)),
    ]
    # 会社の行を押さえ、2つとも本人確認を終えて待つ形にしてから放す
    with concurrent_engine.connect() as holder:
        holder.execute(text("SELECT 1 FROM companies WHERE id = :i FOR UPDATE"), {"i": company_id})
        for t in threads:
            t.start()
        wait_for_lock_waiters(concurrent_engine, 2)
        holder.rollback()
    for t in threads:
        t.join(timeout=30)
    assert sorted(results)[0] == 200 and sorted(results)[1] in (401, 403), results
    with maker() as s:
        admins = s.scalars(
            select(User).where(
                User.company_id == company_id, User.role == "supplier_admin", User.is_active
            )
        ).all()
        assert len(admins) == 1


def test_simultaneous_same_email_is_409(concurrent_engine: Engine) -> None:
    maker = sessionmaker(concurrent_engine)
    with maker() as s:
        for user in s.scalars(select(User).where(User.email.in_([A_ADMIN, B_ADMIN]))):
            user.is_active, user.role = True, "supplier_admin"
        s.commit()
    client = client_on(concurrent_engine)
    results: list[int] = []
    body = NEW | {"email": "race@example.com"}

    def run(email: str) -> None:
        with maker() as s:
            headers = sql_api(client, s).headers(email)
        results.append(client.post(USERS, json=body, headers=headers).status_code)

    # 同じメールアドレスを、確定しないまま入れておく。2つの追加は索引で待ち、取り消すと競う
    with concurrent_engine.connect() as holder:
        holder.execute(
            text(
                "INSERT INTO users (company_id, email, password_hash, role)"
                " SELECT company_id, 'RACE@example.com', '!', 'editor' FROM users LIMIT 1"
            )
        )
        threads = [threading.Thread(target=run, args=(e,)) for e in (A_ADMIN, B_ADMIN)]
        for t in threads:
            t.start()
        wait_for_lock_waiters(concurrent_engine, 2)
        holder.rollback()
    for t in threads:
        t.join(timeout=30)
    assert sorted(results) == [200, 409]


def client_on(eng: Engine) -> TestClient:
    """確定して使う DB につながる API（要求ごとに別の接続）"""
    app = create_app(get_settings())
    # get_db の差し替えが外れても、開発用の DB に書かない
    app.state.session_factory.kw["bind"].dispose()
    app.state.session_factory = sessionmaker(eng)

    def db() -> Iterator[Session]:
        with sessionmaker(eng)() as s:
            yield s

    app.dependency_overrides[get_db] = db
    return TestClient(app, raise_server_exceptions=False)


def test_concurrent_client_never_uses_the_development_database(
    concurrent_engine: Engine,
) -> None:
    app = client_on(concurrent_engine).app
    assert app.state.session_factory.kw["bind"] is concurrent_engine


@pytest.mark.parametrize(
    ("change", "expected"), [({"is_active": False}, 401), ({"role": "editor"}, 403)]
)
def test_admin_removed_while_waiting_cannot_create(
    concurrent_engine: Engine, change: dict, expected: int
) -> None:
    """ロックを待つ間に管理者でなくなったら、利用者を作れない"""
    client = client_on(concurrent_engine)
    maker = sessionmaker(concurrent_engine)
    with maker() as s:
        admin = s.scalars(select(User).where(User.email == A_ADMIN)).one()
        admin.is_active, admin.role = True, "supplier_admin"
        s.commit()
        headers = sql_api(client, s).headers(A_ADMIN)
        admin_id, company_id = admin.id, admin.company_id
        before = s.scalar(select(func.count()).select_from(User))
    results: list[int] = []
    body = NEW | {"email": "late@example.com"}

    def run() -> None:
        results.append(client.post(USERS, json=body, headers=headers).status_code)

    thread = threading.Thread(target=run)
    with maker() as holder:
        holder.execute(select(Company.id).where(Company.id == company_id).with_for_update())
        thread.start()
        wait_for_lock_waiters(concurrent_engine, 1)
        holder.execute(update(User).where(User.id == admin_id).values(**change))
        holder.commit()
    thread.join(timeout=30)
    assert results == [expected]
    with maker() as s:
        assert s.scalar(select(func.count()).select_from(User)) == before


@pytest.mark.parametrize(
    ("change", "expected"), [({"is_active": False}, 401), ({"role": "editor"}, 403)]
)
def test_admin_removed_while_waiting_cannot_unlock_login(
    concurrent_engine: Engine, change: dict, expected: int
) -> None:
    """止めを解く直前に管理者でなくなったら、解けない（無効化・役割の変更の確定を待って確かめ直す）"""
    client = client_on(concurrent_engine)
    maker = sessionmaker(concurrent_engine)
    until = datetime.now(UTC) + timedelta(hours=1)
    with maker() as s:
        admin = s.scalars(select(User).where(User.email == A_ADMIN)).one()
        admin.is_active, admin.role = True, "supplier_admin"
        admin_id = admin.id
        target = s.scalar(select(User.id).where(User.email == A_EDITOR))
        s.merge(LoginAttempt(user_id=target, failures=10, locked_until=until))
        s.commit()
        headers = sql_api(client, s).headers(A_ADMIN)
        logged = s.scalar(select(func.count()).select_from(AuditLog))
    results: list[int] = []

    def run() -> None:
        results.append(client.delete(f"{USERS}/{target}/login-lock", headers=headers).status_code)

    thread = threading.Thread(target=run)
    with maker() as holder:
        holder.execute(update(User).where(User.id == admin_id).values(**change))
        thread.start()
        wait_for_lock_waiters(concurrent_engine, 1)
        holder.commit()
    thread.join(timeout=30)
    assert results == [expected]
    with maker() as s:
        row = s.get_one(LoginAttempt, target)
        assert (row.failures, row.locked_until) == (10, until)
        assert s.scalar(select(func.count()).select_from(AuditLog)) == logged


def test_user_deactivated_while_waiting_cannot_change_password(
    concurrent_engine: Engine,
) -> None:
    """利用者の行を待つ間に無効になったら、パスワードを変えられない"""
    client = client_on(concurrent_engine)
    maker = sessionmaker(concurrent_engine)
    with maker() as s:
        with_current_passwords(s)
        s.commit()
        user = s.scalars(select(User).where(User.email == A_EDITOR)).one()
        user.is_active = True
        s.commit()
        headers = sql_api(client, s).headers(A_EDITOR)
        user_id, old = user.id, user.password_hash
        logged = s.scalar(select(func.count()).select_from(AuditLog))
    results: list[int] = []
    body = {"current_password": CURRENT_PASSWORD, "new_password": NEW_PASSWORD}

    def run() -> None:
        results.append(client.put(ME, json=body, headers=headers).status_code)

    thread = threading.Thread(target=run)
    with maker() as holder:
        holder.execute(update(User).where(User.id == user_id).values(is_active=False))
        thread.start()
        wait_for_lock_waiters(concurrent_engine, 1)
        holder.commit()
    thread.join(timeout=30)
    assert results == [401]
    with maker() as s:
        assert s.get_one(User, user_id).password_hash == old
        assert s.scalar(select(func.count()).select_from(AuditLog)) == logged


REVIEWER = "oem-reviewer@example.com"
# ECU の行を待つ操作（承認フロー・メーカーの確認・コメント）と、その操作ができる人
WAITING = [
    (r, {"editor": A_EDITOR, "approver": A_APPROVER, "reviewer": REVIEWER}[role])
    for r in ROUTES
    if r.writes and "{ecu_id}" in r.path and not r.path.endswith("/read")
    for role, status in r.allowed.items()
    if status == 200
]


def start_call(eng: Engine, route: Route, email: str) -> tuple[threading.Thread, list, int, int]:
    """要求を別の糸で送る。（糸、結果、利用者の番号、ECU の番号）"""
    client = client_on(eng)
    with sessionmaker(eng)() as s:
        user = s.scalars(select(User).where(User.email == email)).one()
        user.is_active = True
        user.role = {A_EDITOR: "editor", A_APPROVER: "approver", REVIEWER: "reviewer"}[email]
        s.commit()
        headers = sql_api(client, s).headers(email)
        params = route.own(s)
        body = route.body(s) if route.body else None
        user_id = user.id
    results: list[int] = []

    def run() -> None:
        res = client.request(route.method, route.url(params), json=body, headers=headers)
        results.append(res.status_code)

    return threading.Thread(target=run), results, user_id, params["ecu_id"]


def test_waiting_routes_are_listed() -> None:
    """ECU に書く API を足したら、下の2つのテストに入る"""
    assert {r.path.rsplit("/", 1)[1] for r, _ in WAITING} == {
        "draft", "submit", "approve", "reject", "review", "comments",
    }  # fmt: skip


@pytest.mark.parametrize("kind", ["deactivated", "demoted"])
@pytest.mark.parametrize(("route", "email"), WAITING, ids=lambda v: getattr(v, "path", ""))
def test_user_changed_while_waiting_cannot_write(
    concurrent_engine: Engine, route: Route, email: str, kind: str
) -> None:
    """ECU の行を待つ間に無効・役割変更になった人の操作は、通らない"""
    thread, results, user_id, ecu_id = start_call(concurrent_engine, route, email)
    other = "sys_admin" if email == REVIEWER else "supplier_admin"
    change = {"is_active": False} if kind == "deactivated" else {"role": other}
    with sessionmaker(concurrent_engine)() as s:
        logged = s.scalar(select(func.count()).select_from(AuditLog))
    with sessionmaker(concurrent_engine)() as holder:
        holder.execute(text("SELECT 1 FROM ecus WHERE id = :i FOR UPDATE"), {"i": ecu_id})
        thread.start()
        wait_for_lock_waiters(concurrent_engine, 1)
        # 別の接続で確定する（ECU を押さえたまま）
        with concurrent_engine.begin() as conn:
            conn.execute(update(User).where(User.id == user_id).values(**change))
        holder.rollback()
    thread.join(timeout=30)
    assert results == [401 if kind == "deactivated" else 403]
    with sessionmaker(concurrent_engine)() as s:
        assert s.scalar(select(func.count()).select_from(AuditLog)) == logged


@pytest.mark.parametrize(
    ("route", "email"),
    [(r, e) for r, e in WAITING if not r.path.endswith(("/comments", "/reject"))],
    ids=lambda v: getattr(v, "path", ""),
)
def test_user_cannot_be_deactivated_in_the_middle(
    concurrent_engine: Engine, route: Route, email: str
) -> None:
    """確かめたあと確定するまでの間は、その人の無効化・役割変更を待たせる（先に操作、あとに無効化）"""
    thread, results, user_id, ecu_id = start_call(concurrent_engine, route, email)
    with sessionmaker(concurrent_engine)() as holder:
        # 版の行を押さえ、確かめが済んだところで待たせる
        holder.execute(
            text("SELECT 1 FROM assessments WHERE ecu_id = :i FOR UPDATE"), {"i": ecu_id}
        )
        thread.start()
        wait_for_lock_waiters(concurrent_engine, 1)
        with pytest.raises(OperationalError), concurrent_engine.begin() as conn:
            conn.execute(text("SET LOCAL lock_timeout = '500ms'"))
            conn.execute(update(User).where(User.id == user_id).values(is_active=False))
        holder.rollback()
    thread.join(timeout=30)
    assert results == [200]


# ---- #9 監査ログ ----


def test_audit_logs_of_user_management(api: Api) -> None:
    admin = api.user(A_ADMIN).id
    target = api.user(A_EDITOR).id
    start = len(logs(api))
    created = api.post(USERS, NEW, A_ADMIN).json()["id"]
    patch(api, A_EDITOR, {"role": "approver"})
    patch(api, A_EDITOR, {"is_active": False})
    patch(api, A_EDITOR, {"is_active": True, "role": "editor"})
    assert logs(api)[start:] == [
        (admin, "user_created", f"user:{created}"),
        (admin, "user_role_changed", f"user:{target}:editor->approver"),
        (admin, "user_deactivated", f"user:{target}"),
        (admin, "user_role_changed", f"user:{target}:approver->editor"),
        (admin, "user_activated", f"user:{target}"),
    ]
    last = api.session.scalars(select(AuditLog).order_by(AuditLog.id.desc())).first()
    assert last is not None and last.created_at is not None


def test_ip_is_recorded(api: Api, monkeypatch: pytest.MonkeyPatch) -> None:
    import app.api.users as users

    monkeypatch.setattr(users, "client_ip", lambda _request: "192.0.2.77")
    with_current_passwords(api.session)
    for act in (
        lambda: api.post(USERS, NEW, A_ADMIN),
        lambda: patch(api, A_EDITOR, {"is_active": False}),
        lambda: api.put(
            ME, {"current_password": CURRENT_PASSWORD, "new_password": NEW_PASSWORD}, A_ADMIN
        ),
    ):
        assert act().status_code == 200
        last = api.session.scalars(select(AuditLog).order_by(AuditLog.id.desc())).first()
        assert last is not None and str(last.ip) == "192.0.2.77"


def test_same_value_is_200_without_log(api: Api) -> None:
    start = len(logs(api))
    assert patch(api, A_EDITOR, {"role": "editor", "is_active": True}).status_code == 200
    assert len(logs(api)) == start


def test_audit_logs_have_no_email_or_password(api: Api) -> None:
    with_current_passwords(api.session)
    api.post(USERS, NEW, A_ADMIN)
    api.put(ME, {"current_password": CURRENT_PASSWORD, "new_password": NEW_PASSWORD}, A_EDITOR)
    api.put(ME, {"current_password": "wrong", "new_password": NEW_PASSWORD}, A_EDITOR)
    for _, action, target in logs(api):
        for secret in ("@", NEW_PASSWORD, CURRENT_PASSWORD, "$2b$", "wrong"):
            assert secret not in f"{action} {target}"


# ---- #10 メールアドレス ----


@pytest.mark.parametrize("existing", [A_EDITOR, A_EDITOR.upper(), B_USERS[0], OEM_ADMIN])
def test_duplicate_email_is_same_409(api: Api, existing: str) -> None:
    before = snapshot(api.session)
    res = api.post(USERS, NEW | {"email": existing}, A_ADMIN)
    assert res.status_code == 409
    assert res.json() == {"detail": "このメールアドレスは使われています"}
    assert snapshot(api.session) == before


def test_overlap_is_not_reported_as_duplicate_email(
    api: Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    # DynamoDB で同じ会社への同時の登録が断られたとき（一意の印ではなく版の条件）、
    # 「メールアドレスは使われています」と言わない（SC3-22 のレビュー2回目の指摘3）
    from app.api import users
    from app.repository import Overlapped

    def overlapped(*_args: object, **_kwargs: object) -> None:
        raise Overlapped("同じ会社への同時の操作")

    monkeypatch.setattr(users, "log", overlapped)
    before = snapshot(api.session)
    res = api.post(USERS, NEW, A_ADMIN)
    assert res.status_code == 409
    assert res.json() == {"detail": "ほかの操作と重なりました。やり直してください"}
    assert snapshot(api.session) == before


@pytest.mark.parametrize(
    "email",
    [
        "",
        "x",
        "@example.com",
        "x@",
        "x@@example.com",
        "x y@example.com",
        " x@example.com",
        "x@example.com\n",
        "x\x00@example.com",
        "x\x1f@example.com",
        "あ@example.com",
        "x@example",
        "a" * 243 + "@example.com",  # 255文字
        "<b>@example.com",
        "x@.example.com",
        "x@example..com",
        # ログイン画面（type=email）が受け付けない形。作ると、画面からログインできない
        # 見本のドメイン（RFC 2606）で終える。テストの名前が CI の結果に残り、CI の検査が
        # 見本でないメールアドレスを落とすため（PR #74 の CI で落ちた）
        "x@-a.example.com",
        "x@a-.example.com",
        "x@example.com-",
        "x@" + "a" * 64 + ".example.com",
    ],
)
def test_bad_email_is_422(api: Api, email: str) -> None:
    before = snapshot(api.session)
    res = api.post(USERS, NEW | {"email": email}, A_ADMIN)
    assert res.status_code == 422, email
    assert res.json()["detail"] == "メールアドレスの形が正しくありません"
    assert snapshot(api.session) == before


def test_lone_surrogate_is_422(api: Api) -> None:
    for field in ("email", "password"):
        raw = '{"email":"n@example.com","password":"aaaaaaaaaaaaaaaaaaaa","role":"editor"}'
        raw = raw.replace("n@" if field == "email" else "aaaaa", "\\ud800@", 1)
        res = api.client.post(
            USERS,
            content=raw,
            headers=api.headers(A_ADMIN) | {"Content-Type": "application/json"},
        )
        assert res.status_code == 422, field


def test_email_of_254_chars_is_ok(api: Api) -> None:
    assert api.post(USERS, NEW | {"email": "a" * 242 + "@example.com"}, A_ADMIN).status_code == 200


# ---- #11〜#15 パスワードのポリシー（追加と変更の両方の入口） ----


@pytest.fixture(params=["create", "change"])
def submit(request: pytest.FixtureRequest, api: Api):
    """パスワードを送る入口。返すのは (応答, ログインに使うメールアドレス)"""
    if request.param == "change":
        with_current_passwords(api.session)

    def send(password: str):
        if request.param == "create":
            return api.post(USERS, NEW | {"password": password}, A_ADMIN), NEW["email"]
        body = {"current_password": CURRENT_PASSWORD, "new_password": password}
        return api.put(ME, body, A_EDITOR), A_EDITOR

    return send


def accepted(res) -> bool:
    return res.status_code == 200


J = "鍵管理更新署名検証状況説明資料"  # 15文字（45バイト）。よく使われる一覧にはない
GA = unicodedata.normalize("NFD", "が")  # 2つの符号（か＋濁点）


@pytest.mark.parametrize(
    "password",
    [
        "qzvkwmxjrptnbl" + "h",  # 15文字、小文字だけ
        "829471650382946",  # 数字だけ
        "two words and more ",  # 空白を含む
        J,
        "qz" * 36,  # 72バイト
        "あ" * 22 + "qzvkwm",  # 66 + 6 = 72バイト
    ],
)
def test_allowed_passwords(api: Api, submit, password: str) -> None:
    res, email = submit(password)
    assert accepted(res), res.text
    assert login(api, email, password) == 200


@pytest.mark.parametrize(
    ("password", "reason"),
    [
        ("", "15文字以上"),
        ("qzvkwmxjrptnbl", "15文字以上"),  # 14文字
        ("qz" * 36 + "q", "72バイトまで"),
        ("あ" * 25, "72バイトまで"),  # 75バイト
        ("q" * 2000, "72バイトまで"),
        (" " * 15, "空白や見えない文字だけ"),
        ("​" * 15, "空白や見えない文字だけ"),
        ("qzvkwmxjrptnbl\x00h", "使えない文字"),
        ("ECUセキュリティ対策管理システム", "推測されやすい"),
        ("ecu security status management", "推測されやすい"),
    ],
)
def test_refused_passwords_with_reason(api: Api, submit, password: str, reason: str) -> None:
    before = api.session.scalars(select(User.password_hash).order_by(User.id)).all()
    res, _ = submit(password)
    assert res.status_code == 422
    assert isinstance(res.json()["detail"], str) and reason in res.json()["detail"]
    if len(password) > 5 and password.strip():
        assert password not in res.text
    api.session.expire_all()
    assert api.session.scalars(select(User.password_hash).order_by(User.id)).all() == before


def test_too_long_password_is_refused_before_nfc(
    api: Api, submit, monkeypatch: pytest.MonkeyPatch
) -> None:
    """長すぎる値は、NFC にする前に断る（行をロックしたまま、大きな入力を処理しない）"""
    seen: list[int] = []
    real = password_policy.normalize

    def spy(value: str) -> str:
        seen.append(len(value))
        return real(value)

    monkeypatch.setattr(password_policy, "normalize", spy)
    res, _ = submit("q" + "\u0301" * 1024)
    assert res.status_code == 422 and "72バイトまで" in res.json()["detail"]
    assert seen == []


def test_db_errors_do_not_show_values() -> None:
    """DB のエラーの文（サーバーの記録に出る）に、メールアドレス・ハッシュを並べない"""
    eng = make_engine()
    try:
        with eng.connect() as conn, pytest.raises(DBAPIError) as err:
            conn.execute(text("SELECT CAST(:v AS int) / 0"), {"v": "7301"})
        assert "7301" not in str(err.value)
        assert "hidden" in str(err.value)
    finally:
        eng.dispose()


def test_password_is_not_truncated(api: Api, submit) -> None:
    password = "qz" * 36
    res, email = submit(password)
    assert accepted(res)
    assert login(api, email, password + "x") == 401
    assert login(api, email, password[:-1]) == 401


def test_common_password_is_refused_and_part_is_ok(
    api: Api, submit, monkeypatch: pytest.MonkeyPatch
) -> None:
    from app import password_policy

    # 一覧はハッシュの先頭だけなので、テスト用の値を足して確かめる
    word = "Dummy Common Password"
    digest = password_policy.digest_of(word)
    original = password_policy.common_digests()
    monkeypatch.setattr(password_policy, "common_digests", lambda: original | {digest})
    for same in (word, word.lower(), word.upper()):
        res, _ = submit(same)
        assert res.status_code == 422 and "推測されやすい" in res.json()["detail"], same
    res, _ = submit(word + " plus more words")
    assert accepted(res), res.text


def test_common_list_is_really_loaded() -> None:
    from app import password_policy

    # 上のテストが差し替えたままになっていない（本物の、ファイルを読む関数）
    assert hasattr(password_policy.common_digests, "cache_info")
    assert len(password_policy.common_digests()) > 10_000
    # 一覧の中の、だれでも知っている値（テスト用に1つだけ書く）
    assert password_policy.digest_of("123456789012345") in password_policy.common_digests()


def test_own_names_are_refused(api: Api) -> None:
    long_email = "quite.long.local.part@example.com"
    company = api.session.get(Company, api.user(A_ADMIN).company_id)
    assert company is not None
    company.name = "架空電装とても長い名前の会社エー社"
    api.session.commit()
    for password in (long_email, long_email.upper(), "quite.long.local.part", company.name):
        res = api.post(USERS, NEW | {"email": long_email, "password": password}, A_ADMIN)
        assert res.status_code == 422 and "推測されやすい" in res.json()["detail"], password
    body = NEW | {"email": long_email, "password": "my quite.long.local.part"}
    assert api.post(USERS, body, A_ADMIN).status_code == 200
    # 変更でも、その人のメールアドレスと会社の名前で見る
    with_current_passwords(api.session)
    for password in (long_email, company.name):
        change = {"current_password": CURRENT_PASSWORD, "new_password": password}
        assert api.put(ME, change, long_email).status_code == 422


def test_sys_admin_uses_target_company_name(api: Api) -> None:
    company = api.session.get(Company, api.user(A_ADMIN).company_id)
    assert company is not None
    company.name = "架空電装とても長い名前の会社エー社"
    api.session.commit()
    body = NEW | {"password": company.name, "company_id": company.id}
    assert api.post(USERS, body, OEM_ADMIN).status_code == 422


@pytest.mark.parametrize(("registered", "typed"), [("NFD", "NFC"), ("NFC", "NFD")])
def test_normalized_forms_log_in(api: Api, submit, registered: str, typed: str) -> None:
    password = "がぎぐげござじずぜぞqzvkwm"
    res, email = submit(unicodedata.normalize(registered, password))
    assert accepted(res), res.text
    assert login(api, email, unicodedata.normalize(typed, password)) == 200


def test_length_is_counted_after_nfc(api: Api, submit) -> None:
    # 分解した形では16文字だが、合成すると14文字
    res, _ = submit(GA * 2 + "qzvkwmxjrptn")
    assert res.status_code == 422 and "15文字以上" in res.json()["detail"]


def test_bytes_are_counted_after_nfc(api: Api, submit) -> None:
    # 分解した形では 24 × 6 = 144バイトだが、合成すると 72バイト
    password = GA * 24
    res, email = submit(password)
    assert accepted(res), res.text
    assert login(api, email, password) == 200


def test_existing_ascii_hash_still_works() -> None:
    from pwdlib.hashers.bcrypt import BcryptHasher

    assert verify_password("plain ascii password", BcryptHasher().hash("plain ascii password"))
    assert hash_password("x" * 72)


# ---- #16・#17 職務分離：保存した人は承認できない ----


def make_role(api: Api, email: str, role: str) -> None:
    assert patch(api, email, {"role": role}).status_code == 200


def second_editor(api: Api) -> str:
    email = "a-editor2@example.com"
    if api.session.scalars(select(User).where(User.email == email)).one_or_none() is None:
        company_id = api.user(A_EDITOR).company_id
        user = User(company_id=company_id, email=email, password_hash="!", role="editor")
        api.session.add(user)
        api.session.commit()
    return email


def pending_saved_by_two(api: Api, part_no: str = DRAFT) -> str:
    """A_EDITOR が保存し、別の入力者が保存して申請した承認待ちの版の URL"""
    ecu = api.ecu(part_no)
    url = f"/api/ecus/{ecu.id}"
    assert api.put(f"{url}/draft", full_body(api), A_EDITOR).status_code == 200
    other = second_editor(api)
    assert api.put(f"{url}/draft", full_body(api), other).status_code == 200
    assert api.post(f"{url}/submit", None, other).status_code == 200
    return url


@pytest.mark.parametrize("action", ["approve", "reject"])
@pytest.mark.parametrize("part_no", [DRAFT, REJECTED])
def test_editor_turned_approver_cannot_review_own_work(api: Api, action: str, part_no: str) -> None:
    url = pending_saved_by_two(api, part_no)
    make_role(api, A_EDITOR, "approver")
    body = {"reason": "理由"} if action == "reject" else None
    before = snapshot(api.session)
    res = api.post(f"{url}/{action}", body, A_EDITOR)
    assert res.status_code == 403, res.text
    assert snapshot(api.session) == before
    for email, expected in ((A_EDITOR, False), (A_APPROVER, True)):
        res = api.get(f"{url}/assessment", email).json()
        assert (res["can_approve"], res["can_reject"]) == (expected, expected)
    # 保存していない承認者は承認できる
    assert api.post(f"{url}/{action}", body, A_APPROVER).status_code == 200


def test_seed_pending_version_keeps_its_editor(api: Api) -> None:
    """ダミーデータの承認待ちの版でも、保存した人（入力者）が記録されている"""
    ecu = api.ecu(PENDING)
    make_role(api, A_EDITOR, "approver")
    assert api.post(f"/api/ecus/{ecu.id}/approve", None, A_EDITOR).status_code == 403


def editors(api: Api, part_no: str) -> set[int]:
    newest = api.session.scalars(
        select(Assessment)
        .where(Assessment.ecu_id == api.ecu(part_no).id)
        .order_by(Assessment.version.desc())
    ).first()
    assert newest is not None
    query = select(AssessmentEditor.user_id).where(AssessmentEditor.assessment_id == newest.id)
    return set(api.session.scalars(query))


@pytest.mark.parametrize("part_no", ["DMY-A001", DRAFT, REJECTED])
def test_every_kind_of_save_records_editor_once(api: Api, part_no: str) -> None:
    """新しい版・下書き・差し戻しからの保存"""
    other = second_editor(api)
    url = f"/api/ecus/{api.ecu(part_no).id}/draft"
    for _ in range(2):
        assert api.put(url, full_body(api), other).status_code == 200
    expected = {api.user(other).id}
    if part_no != "DMY-A001":
        expected.add(api.user(A_EDITOR).id)  # ダミーデータの保存した人
    assert editors(api, part_no) == expected


@pytest.mark.parametrize("action", ["approve", "reject"])
def test_past_submitter_cannot_review(api: Api, action: str) -> None:
    """保存せずに申請だけした人も、あとで承認者になったときに承認・差し戻しできない。
    再申請で申請者が書き直されても（移行で入れた前の申請の記録と、同じ決まり）"""
    url, other = f"/api/ecus/{api.ecu(DRAFT).id}", second_editor(api)
    assert api.put(f"{url}/draft", full_body(api), A_EDITOR).status_code == 200
    assert api.post(f"{url}/submit", None, other).status_code == 200  # 保存していない人が申請
    assert api.post(f"{url}/reject", {"reason": "理由"}, A_APPROVER).status_code == 200
    assert api.put(f"{url}/draft", full_body(api), A_EDITOR).status_code == 200
    assert api.post(f"{url}/submit", None, A_EDITOR).status_code == 200
    make_role(api, other, "approver")
    before = snapshot(api.session)
    res = api.post(f"{url}/{action}", {"reason": "理由"} if action == "reject" else None, other)
    assert res.status_code == 403, res.text
    assert snapshot(api.session) == before
    view = api.get(f"{url}/assessment", other).json()
    assert (view["can_approve"], view["can_reject"]) == (False, False)


def test_failed_submit_records_nobody(api: Api) -> None:
    """断られた申請（未入力の項目がある・状態が違う）では、保存した人に入らない"""
    other = second_editor(api)
    api.session.add(MeasureItem(code="NEW", title="新", description="x", sort_order=999))
    api.session.commit()
    for part_no in (DRAFT, PENDING):
        assert api.post(f"/api/ecus/{api.ecu(part_no).id}/submit", None, other).status_code == 409
        assert api.user(other).id not in editors(api, part_no)


def test_failed_save_records_nobody(api: Api) -> None:
    other = second_editor(api)
    bad = {"entries": [{"item_id": 999_999, "status": "done", "evidence": "x"}]}
    url = f"/api/ecus/{api.ecu(DRAFT).id}/draft"
    assert api.put(url, bad, other).status_code == 422
    assert api.user(other).id not in editors(api, DRAFT)


def test_editor_of_old_version_can_approve_new_version(api: Api) -> None:
    other = second_editor(api)
    url = f"/api/ecus/{api.ecu('DMY-A001').id}"
    assert api.put(f"{url}/draft", full_body(api), other).status_code == 200
    assert api.post(f"{url}/submit", None, other).status_code == 200
    make_role(api, A_EDITOR, "approver")  # 前の承認済みの版だけを保存した人
    assert api.post(f"{url}/approve", None, A_EDITOR).status_code == 200


# ---- #19 パスワードの変更 ----


def test_change_password(api: Api) -> None:
    with_current_passwords(api.session)
    user_id = api.user(A_EDITOR).id
    others = select(User.id, User.password_hash).where(User.id != user_id).order_by(User.id)
    kept = api.session.execute(others).all()
    start = len(logs(api))
    body = {"current_password": CURRENT_PASSWORD, "new_password": NEW_PASSWORD}
    res = api.put(ME, body, A_EDITOR)
    assert res.status_code == 200 and res.json() == {"changed": True}
    assert logs(api)[start:] == [(user_id, "password_changed", f"user:{user_id}")]
    api.session.expire_all()
    assert api.session.execute(others).all() == kept
    assert login(api, A_EDITOR, CURRENT_PASSWORD) == 401
    assert login(api, A_EDITOR, NEW_PASSWORD) == 200


@pytest.mark.parametrize(
    "current", ["", "wrong", CURRENT_PASSWORD + "x", "あ" * 40, "a" * 1025, "\ud800"]
)
def test_wrong_current_password_changes_nothing(api: Api, current: str) -> None:
    with_current_passwords(api.session)
    user = api.user(A_EDITOR)
    old, start = user.password_hash, len(logs(api))
    # 片割れのサロゲートは、JSON の中の \\ud800 という書き方で送る
    raw = json.dumps({"current_password": current, "new_password": NEW_PASSWORD})
    res = api.client.put(
        ME,
        content=raw,
        headers=api.headers(A_EDITOR) | {"Content-Type": "application/json"},
    )
    assert res.status_code == 422 and res.json() == {"detail": "今のパスワードが違います"}
    api.session.expire_all()
    assert api.user(A_EDITOR).password_hash == old
    assert logs(api)[start:] == [(user.id, "password_change_failed", f"user:{user.id}")]


def test_too_long_current_password_is_not_computed(
    api: Api, monkeypatch: pytest.MonkeyPatch
) -> None:
    """長すぎる今のパスワードは、NFC・bcrypt の計算に渡さない（行をロックしたまま待たせない）"""
    seen: list[int] = []

    def verify(password: str, _hash: str | None) -> bool:
        seen.append(len(password))
        return False

    monkeypatch.setattr("app.security.verify_password", verify)
    for length in (1024, 1025):
        body = {"current_password": "a" * length, "new_password": NEW_PASSWORD}
        assert api.put(ME, body, A_EDITOR).status_code == 422
    assert seen == [1024]


@pytest.mark.parametrize("form", ["NFC", "NFD"])
def test_same_password_is_422(api: Api, form: str) -> None:
    """今と同じパスワードには変えられない（管理者の知る初めのパスワードのままになる）"""
    password = unicodedata.normalize("NFC", "がぎぐげご secret words")
    user = api.user(A_EDITOR)
    user.password_hash = hash_password(password)
    api.session.commit()
    old, start = user.password_hash, len(logs(api))
    body = {"current_password": password, "new_password": unicodedata.normalize(form, password)}
    res = api.put(ME, body, A_EDITOR)
    assert res.status_code == 422
    assert res.json() == {"detail": "今と違うパスワードにしてください"}
    api.session.expire_all()
    assert api.user(A_EDITOR).password_hash == old
    assert len(logs(api)) == start


def test_locked_user_cannot_change(api: Api) -> None:
    """ダミーデータの「!」のままの人は、何を今のパスワードとしても変えられない"""
    for current in ("!", ""):
        body = {"current_password": current, "new_password": NEW_PASSWORD}
        assert api.put(ME, body, A_EDITOR).status_code == 422
    assert api.user(A_EDITOR).password_hash == "!"


@pytest.mark.parametrize("extra", [{"user_id": 1}, {"email": "x@example.com"}, {"id": 1}])
def test_change_password_extra_fields_are_422(api: Api, extra: dict) -> None:
    with_current_passwords(api.session)
    before = snapshot(api.session)
    body = {"current_password": CURRENT_PASSWORD, "new_password": NEW_PASSWORD} | extra
    assert api.put(ME, body, A_EDITOR).status_code == 422
    assert snapshot(api.session) == before


def test_twenty_logins_at_once_check_the_password_ten_times(
    concurrent_engine: Engine,
) -> None:
    """同時に送っても、照合の結果を使うのは10回まで（SC3-36。先に数えてから照合する）"""
    password = "correct horse battery staple"  # noqa: S105
    with sessionmaker(concurrent_engine)() as s:
        user = s.scalars(select(User).where(User.email == A_EDITOR)).one()
        user.password_hash, user.is_active = hash_password(password), True
        s.commit()
        user_id = user.id
    client = client_on(concurrent_engine)
    gate = threading.Barrier(20)
    results: list[int] = []

    def run() -> None:
        gate.wait(timeout=30)
        res = client.post("/api/auth/login", json={"email": A_EDITOR, "password": "wrong"})
        results.append(res.status_code)

    threads = [threading.Thread(target=run) for _ in range(20)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=60)
    assert results == [401] * 20
    with sessionmaker(concurrent_engine)() as s:
        row = s.get(LoginAttempt, user_id)
        assert row is not None and row.failures == 10 and row.locked_until is not None
        locked = select(func.count()).where(
            AuditLog.action == "login_locked", AuditLog.user_id == user_id
        )
        assert s.scalar(locked) == 1
    body = {"email": A_EDITOR, "password": password}
    assert client.post("/api/auth/login", json=body).status_code == 401


PASSWORD = "correct horse battery staple"  # noqa: S105


def login_as(client: TestClient, password: str) -> int:
    return client.post(
        "/api/auth/login", json={"email": A_EDITOR, "password": password}
    ).status_code


def with_password(engine: Engine) -> int:
    """入力者のパスワードを決め、失敗の数をなくす。利用者の番号を返す"""
    with sessionmaker(engine)() as s:
        user = s.scalars(select(User).where(User.email == A_EDITOR)).one()
        user.password_hash, user.is_active = hash_password(PASSWORD), True
        s.execute(update(LoginAttempt).values(failures=0, locked_until=None))
        s.commit()
        return user.id


def test_right_password_is_refused_while_ten_checks_are_running(
    concurrent_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    """照合の前に数える（SC3-36 の D5）。照合中の10回のあとの11回目は、正しくても断る"""
    with_password(concurrent_engine)
    client = client_on(concurrent_engine)
    arrived, release = threading.Semaphore(0), threading.Event()

    def slow_when_wrong(password: str, password_hash: str | None) -> bool:
        if password == PASSWORD:
            return verify_password(password, password_hash)
        arrived.release()
        release.wait(timeout=60)
        return False

    monkeypatch.setattr("app.security.verify_password", slow_when_wrong)
    results: list[int] = []
    threads = [
        threading.Thread(target=lambda: results.append(login_as(client, "wrong")))
        for _ in range(10)
    ]
    try:
        for t in threads:
            t.start()
        assert all(arrived.acquire(timeout=30) for _ in threads), "10回が照合まで進んでいない"
        assert login_as(client, PASSWORD) == 401
    finally:
        release.set()
        for t in threads:
            t.join(timeout=60)
    assert results == [401] * 10


def test_success_does_not_remove_a_lock_set_by_another_request(
    concurrent_engine: Engine, monkeypatch: pytest.MonkeyPatch
) -> None:
    """9回目が正しいパスワードでも、その照合の間に10回目の失敗が付けた「止める」は消さない"""
    user_id = with_password(concurrent_engine)
    client = client_on(concurrent_engine)
    assert [login_as(client, "wrong") for _ in range(8)] == [401] * 8
    checking, release = threading.Event(), threading.Event()

    def slow_when_right(password: str, password_hash: str | None) -> bool:
        if password == PASSWORD:
            checking.set()
            release.wait(timeout=60)
        return verify_password(password, password_hash)

    monkeypatch.setattr("app.security.verify_password", slow_when_right)
    results: list[int] = []
    ninth = threading.Thread(target=lambda: results.append(login_as(client, PASSWORD)))
    try:
        ninth.start()
        assert checking.wait(timeout=30), "9回目が照合まで進んでいない"
        assert login_as(client, "wrong") == 401
    finally:
        release.set()
        ninth.join(timeout=60)
    assert results == [200]
    with sessionmaker(concurrent_engine)() as s:
        row = s.get(LoginAttempt, user_id)
        assert row is not None and row.failures == 10 and row.locked_until is not None
    assert login_as(client, PASSWORD) == 401


def test_tenth_try_with_the_right_password_removes_its_own_lock(
    concurrent_engine: Engine,
) -> None:
    """10回目が正しければ、自分が照合の前に付けた「止める」は消す"""
    with_password(concurrent_engine)
    client = client_on(concurrent_engine)
    assert [login_as(client, "wrong") for _ in range(9)] == [401] * 9
    assert [login_as(client, PASSWORD) for _ in range(2)] == [200, 200]
