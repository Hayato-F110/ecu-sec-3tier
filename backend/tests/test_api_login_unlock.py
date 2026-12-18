"""ログインの止めを解く API と、成功で 0 に戻す条件のテスト（docs/test-plans/SC3-92.md）。"""

import sys
import threading
from datetime import UTC, datetime, timedelta

import pytest
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app import login_limit
from app.dynamo_repository import DynamoRepository
from app.models import AuditLog, LoginAttempt, User
from app.repository import SqlRepository
from app.security import hash_password, verify_password
from tests.api_helpers import Api
from tests.permissions_table import (
    A_ADMIN,
    A_USERS,
    B_ADMIN,
    B_USERS,
    OEM_ADMIN,
    make_inactive_user,
    user_missing,
)
from tests.test_api_ecus import snapshot

USERS = "/api/users"
A_EDITOR, A_APPROVER, _ = A_USERS
B_EDITOR = B_USERS[0]
REVIEWER = "oem-reviewer@example.com"
# テスト用の架空の値
PASSWORD = "correct horse battery staple"  # noqa: S105
WRONG = "wrong password"
NOW = datetime(2026, 12, 17, 3, 0, tzinfo=UTC)
LOCKED = (10, NOW + login_limit.LOCK_TIME)


@pytest.fixture(autouse=True)
def fixed_clock(monkeypatch) -> None:
    monkeypatch.setattr(login_limit, "utcnow", lambda: NOW)


@pytest.fixture
def with_passwords(api: Api) -> Api:
    hashed = hash_password(PASSWORD)
    for email in (A_EDITOR, A_ADMIN, B_EDITOR, OEM_ADMIN):
        api.user(email).password_hash = hashed
    api.session.commit()
    return api


def login(api: Api, email: str, password: str) -> int:
    body = {"email": email, "password": password}
    return api.client.post("/api/auth/login", json=body).status_code


def fail(api: Api, times: int, email: str = A_EDITOR) -> None:
    for _ in range(times):
        assert login(api, email, WRONG) == 401


def put_attempts(api: Api, email: str, failures: int, locked_until: datetime | None) -> int:
    """失敗の数と期限を直に書く（10回のログインは遅いので、止まった形だけが要るとき）"""
    user_id = api.user(email).id
    api.session.merge(LoginAttempt(user_id=user_id, failures=failures, locked_until=locked_until))
    api.session.commit()
    return user_id


def attempts(session: Session, user_id: int) -> tuple[int, datetime | None] | None:
    session.expire_all()
    row = session.get(LoginAttempt, user_id)
    return None if row is None else (row.failures, row.locked_until)


def unlock(api: Api, user_id: int, email: str | None):
    return api.client.delete(f"{USERS}/{user_id}/login-lock", headers=api.headers(email))


def unlock_logs(api: Api) -> list[tuple[int | None, str]]:
    rows = api.session.scalars(select(AuditLog).where(AuditLog.action == "login_unlocked"))
    return [(x.user_id, x.target) for x in rows]


# ---- 止めを解く ----


@pytest.mark.parametrize("admin", [OEM_ADMIN, A_ADMIN])
def test_admin_unlocks_and_user_can_log_in_at_once(with_passwords: Api, admin: str) -> None:
    api = with_passwords
    fail(api, 10)
    assert login(api, A_EDITOR, PASSWORD) == 401
    user_id = api.user(A_EDITOR).id

    res = unlock(api, user_id, admin)
    assert res.status_code == 200, res.text
    assert (res.json()["id"], res.json()["login_locked"]) == (user_id, False)
    assert attempts(api.session, user_id) == (0, None)
    assert unlock_logs(api) == [(api.user(admin).id, f"user:{user_id}")]
    assert login(api, A_EDITOR, PASSWORD) == 200


def test_sys_admin_unlocks_users_of_two_companies(api: Api) -> None:
    for email in (A_EDITOR, B_EDITOR):
        user_id = put_attempts(api, email, *LOCKED)
        assert unlock(api, user_id, OEM_ADMIN).status_code == 200
        assert attempts(api.session, user_id) == (0, None)


def test_other_company_is_the_same_404_as_missing_and_stays_locked(api: Api) -> None:
    """守りの決まり2・7"""
    user_id = put_attempts(api, B_EDITOR, *LOCKED)
    before = snapshot(api.session)
    other = unlock(api, user_id, A_ADMIN)
    none = unlock(api, user_missing(api.session)["user_id"], A_ADMIN)
    assert other.status_code == none.status_code == 404
    assert other.content == none.content
    assert attempts(api.session, user_id) == LOCKED
    assert snapshot(api.session) == before and unlock_logs(api) == []


@pytest.mark.parametrize("email", [A_EDITOR, A_APPROVER, REVIEWER])
def test_non_admin_is_403_before_looking_for_the_user(api: Api, email: str) -> None:
    own = put_attempts(api, A_EDITOR, *LOCKED)
    other = put_attempts(api, B_EDITOR, *LOCKED)
    seen = {
        (res.status_code, res.text)
        for i in (own, other, user_missing(api.session)["user_id"])
        for res in [unlock(api, i, email)]
    }
    assert len(seen) == 1 and seen.pop()[0] == 403
    assert attempts(api.session, own) == attempts(api.session, other) == LOCKED
    assert unlock_logs(api) == []


def test_without_login_is_401(api: Api) -> None:
    user_id = put_attempts(api, A_EDITOR, *LOCKED)
    assert unlock(api, user_id, None).status_code == 401
    assert attempts(api.session, user_id) == LOCKED


@pytest.mark.parametrize("user_id", [0, -1, 2**63])
def test_bad_id_is_422(api: Api, user_id: int) -> None:
    assert unlock(api, user_id, OEM_ADMIN).status_code == 422


def test_unlocking_twice_or_a_user_never_counted_is_200(api: Api) -> None:
    """止まっていない人でも 200。失敗の数を消すことも状態の変更なので、記録は毎回残す（D3）"""
    user_id = api.user(A_EDITOR).id
    target = (api.user(A_ADMIN).id, f"user:{user_id}")
    assert unlock(api, user_id, A_ADMIN).status_code == 200  # 一度も間違えていない
    assert attempts(api.session, user_id) in (None, (0, None))
    put_attempts(api, A_EDITOR, 4, None)
    for _ in range(2):
        assert unlock(api, user_id, A_ADMIN).status_code == 200
        assert attempts(api.session, user_id) == (0, None)
    assert unlock_logs(api) == [target] * 3


def test_admin_with_a_token_can_unlock_self(with_passwords: Api) -> None:
    """止まる前に受け取ったトークンが有効なら、自分の止めも解ける（D2・D4）"""
    api = with_passwords
    user_id = put_attempts(api, OEM_ADMIN, *LOCKED)
    assert login(api, OEM_ADMIN, PASSWORD) == 401
    assert unlock(api, user_id, OEM_ADMIN).status_code == 200
    assert login(api, OEM_ADMIN, PASSWORD) == 200


def test_inactive_user_stays_inactive(api: Api) -> None:
    """止めを解いても、無効は有効にならない"""
    user = make_inactive_user(api.session)
    put_attempts(api, user.email, *LOCKED)
    res = unlock(api, user.id, A_ADMIN)
    assert res.status_code == 200 and res.json()["is_active"] is False
    assert api.user(user.email).is_active is False


def test_count_starts_from_zero_after_unlock(with_passwords: Api) -> None:
    api = with_passwords
    fail(api, 9)
    user_id = api.user(A_EDITOR).id
    assert unlock(api, user_id, A_ADMIN).status_code == 200
    fail(api, 9)
    assert attempts(api.session, user_id) == (9, None)
    fail(api, 1)
    assert attempts(api.session, user_id) == LOCKED


# ---- 利用者の一覧の「止まっているか」 ----


@pytest.mark.parametrize(
    ("until", "expected"),
    [
        (NOW + timedelta(microseconds=1), True),
        (NOW, False),  # 期限ちょうどは止まっていない（数える処理と同じ境目）
        (NOW - timedelta(seconds=1), False),
        (None, False),
    ],
)
def test_list_shows_who_is_locked(api: Api, until: datetime | None, expected: bool) -> None:
    user_id = put_attempts(api, A_EDITOR, 10 if until else 9, until)
    for admin in (A_ADMIN, OEM_ADMIN):
        users = api.get(USERS, admin).json()["users"]
        assert {u["id"] for u in users if u["login_locked"]} == ({user_id} if expected else set())
        assert all("locked_until" not in u and "failures" not in u for u in users)


def test_patch_keeps_showing_the_lock(api: Api) -> None:
    """役割を変えても止めは残り、応答にも出る"""
    user_id = put_attempts(api, A_EDITOR, *LOCKED)
    res = api.client.patch(
        f"{USERS}/{user_id}", json={"role": "approver"}, headers=api.headers(A_ADMIN)
    )
    assert res.status_code == 200 and res.json()["login_locked"] is True
    assert attempts(api.session, user_id) == LOCKED


def test_change_is_not_saved_when_the_lock_cannot_be_read(api: Api, monkeypatch) -> None:
    """止めの様子が読めない（混雑など）ときは、変更も確定しない（変わったのに誤りと見せない）"""
    user_id = api.user(A_EDITOR).id

    def busy(*_args, **_kwargs) -> set[int]:
        raise HTTPException(503)

    monkeypatch.setattr(SqlRepository, "login_locks", busy)
    monkeypatch.setattr(DynamoRepository, "login_locks", busy)
    res = api.client.patch(
        f"{USERS}/{user_id}", json={"is_active": False}, headers=api.headers(A_ADMIN)
    )
    assert res.status_code == 503
    api.session.rollback()
    assert api.user(A_EDITOR).is_active is True


# ---- 本人の成功で 0 に戻す条件 ----


def during_check(monkeypatch, action) -> None:
    """正しいパスワードの照合の間に、1回だけ action をする（照合の間にほかの要求が来た形）"""
    done = threading.Event()

    def verify(password: str, password_hash: str | None) -> bool:
        if password == PASSWORD and not done.is_set():
            done.set()
            action()
        return verify_password(password, password_hash)

    monkeypatch.setattr("app.security.verify_password", verify)


def test_success_keeps_failures_counted_during_the_check(with_passwords: Api, monkeypatch) -> None:
    """本人の照合の間に数えた攻撃者の失敗は、本人の成功で消さない"""
    api = with_passwords
    user_id = api.user(A_EDITOR).id

    def attacker() -> None:
        repo = api.repo()
        assert repo.count_login_attempt(user_id, now=NOW) == 2
        repo.commit()

    during_check(monkeypatch, attacker)
    assert login(api, A_EDITOR, PASSWORD) == 200
    assert attempts(api.session, user_id) == (2, None)


def test_success_keeps_a_failure_counted_after_an_unlock(with_passwords: Api, monkeypatch) -> None:
    """本人の照合の間に「管理者の解除 → 攻撃者の失敗」が入っても、攻撃者の失敗は残る"""
    api = with_passwords
    fail(api, 3)
    user_id = api.user(A_EDITOR).id

    def unlock_then_attack() -> None:
        repo = api.repo()
        repo.unlock_login(user_id)
        repo.commit()
        assert repo.count_login_attempt(user_id, now=NOW) == 1
        repo.commit()

    during_check(monkeypatch, unlock_then_attack)
    assert login(api, A_EDITOR, PASSWORD) == 200
    assert attempts(api.session, user_id) == (1, None)


def test_ninth_success_keeps_the_lock_set_during_the_check(
    with_passwords: Api, monkeypatch
) -> None:
    """9回目の照合の間に、攻撃者の10回目で付いた「止める」は消さない"""
    api = with_passwords
    fail(api, 8)
    user_id = api.user(A_EDITOR).id

    def attacker() -> None:
        repo = api.repo()
        assert repo.count_login_attempt(user_id, now=NOW) == 10
        repo.commit()

    during_check(monkeypatch, attacker)
    assert login(api, A_EDITOR, PASSWORD) == 200
    assert attempts(api.session, user_id) == LOCKED


@pytest.mark.parametrize("failed", [0, 3, 9])
def test_success_resets_when_nobody_else_failed(with_passwords: Api, failed: int) -> None:
    """ほかの失敗がなければ、今までどおり 0 に戻る。10回目が正しければ、自分が付けた止めも消える"""
    api = with_passwords
    fail(api, failed)
    assert login(api, A_EDITOR, PASSWORD) == 200
    assert attempts(api.session, api.user(A_EDITOR).id) == (0, None)


# ---- 最後の手段のコマンド（DB の持ち主の接続で流す。PostgreSQL だけ） ----


@pytest.fixture
def run_command(db_session: Session, monkeypatch):
    from types import SimpleNamespace

    from app import unlock_login

    # main() が自分で作る接続を、テストごとに取り消すトランザクションに差し替える
    monkeypatch.setattr(
        "app.unlock_login.make_engine", lambda: SimpleNamespace(dispose=lambda: None)
    )
    monkeypatch.setattr(
        "app.unlock_login.Session",
        lambda _: Session(bind=db_session.connection(), join_transaction_mode="create_savepoint"),
    )

    def run(*args: str) -> None:
        monkeypatch.setattr(sys, "argv", ["unlock_login", *args])
        unlock_login.main()

    return run


@pytest.mark.postgres_only(reason="コマンドは PostgreSQL の持ち主の接続だけで動く")
def test_command_unlocks_by_email(db_session: Session, run_command, capsys) -> None:
    users = {u.email: u.id for u in db_session.scalars(select(User))}
    for email in (OEM_ADMIN, A_EDITOR):
        db_session.add(LoginAttempt(user_id=users[email], failures=10, locked_until=LOCKED[1]))
    db_session.commit()
    run_command(OEM_ADMIN.upper())  # 大文字・小文字を区別しない（ログインと同じ）
    assert attempts(db_session, users[OEM_ADMIN]) == (0, None)
    assert attempts(db_session, users[A_EDITOR]) == LOCKED  # ほかの人の止めは残る
    log = db_session.scalars(select(AuditLog).where(AuditLog.action == "login_unlocked")).one()
    # した人は空：API を通らないので、だれが流したかは分からない
    assert (log.user_id, log.target, log.ip) == (None, f"user:{users[OEM_ADMIN]}", None)
    assert f"user:{users[OEM_ADMIN]}" in capsys.readouterr().out


@pytest.mark.postgres_only(reason="コマンドは PostgreSQL の持ち主の接続だけで動く")
def test_command_with_unknown_email_exits_1_and_changes_nothing(
    db_session: Session, run_command
) -> None:
    user_id = db_session.scalars(select(User.id).where(User.email == A_EDITOR)).one()
    db_session.add(LoginAttempt(user_id=user_id, failures=10, locked_until=LOCKED[1]))
    db_session.commit()
    with pytest.raises(SystemExit) as stopped:
        run_command("nobody@example.com")
    assert stopped.value.code not in (0, None)
    assert attempts(db_session, user_id) == LOCKED
    assert (
        list(db_session.scalars(select(AuditLog).where(AuditLog.action == "login_unlocked"))) == []
    )


def test_other_admin_of_the_same_kind_cannot_cross(api: Api) -> None:
    """B 社の管理者は、A 社の管理者の止めを解けない"""
    user_id = put_attempts(api, A_ADMIN, *LOCKED)
    assert unlock(api, user_id, B_ADMIN).status_code == 404
    assert attempts(api.session, user_id) == LOCKED
