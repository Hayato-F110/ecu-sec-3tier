"""API 用の DB ユーザー（SC3-27。設計案 tmp/plan-SC3-27.md のテスト 1・2・3・5・7）。

完了条件：API 用のユーザーで audit_logs の UPDATE・DELETE が拒否される。
専用の DB（ecu_sec_test_roles）と、その場で作るパスワードを使う。ロールは DB をまたいで共有なので、
開発用の POSTGRES_APP_USER とは別の名前を使い、終わりに消す（R1）。
"""

import secrets
from collections.abc import Iterator

import pytest
from alembic import command
from sqlalchemy import URL, Connection, Engine, create_engine, text
from sqlalchemy.exc import DBAPIError, OperationalError, ProgrammingError
from sqlalchemy.orm import Session
from sqlalchemy.pool import NullPool

from app import db_roles
from app.config import get_db_settings
from app.models import Base
from app.seed import seed
from tests.api_helpers import Api, make_api
from tests.conftest import alembic_config, drop_test_database, recreate_test_database
from tests.permissions_table import A_USERS, OEM_USERS, ROUTES, Route
from tests.test_permissions import ROUTE_IDS, call, role_of

ROLES_DB = "ecu_sec_test_roles"
APP_ROLE = "ecu_sec_app_test"
PRIVILEGES = (
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "TRUNCATE",
    "REFERENCES",
    "TRIGGER",
    "MAINTAIN",
)


def owner_engine(url: URL) -> Engine:
    return create_engine(url, isolation_level="AUTOCOMMIT")


def app_url(url: URL, password: str) -> URL:
    return url.set(username=APP_ROLE, password=password)


def check_connect(url: URL) -> None:
    """1回つないで切る。接続をためない（ためたまま捨てると「閉じていない」という警告が、
    あとの関係のないテストで出て落ちる。SC3-28）。"""
    create_engine(url, poolclass=NullPool).connect().close()


def drop_role() -> None:
    admin = owner_engine(get_db_settings().database_url("postgres"))
    with admin.connect() as conn:
        if conn.scalar(text("SELECT 1 FROM pg_roles WHERE rolname = :r"), {"r": APP_ROLE}):
            conn.execute(text(f'DROP ROLE "{APP_ROLE}"'))
    admin.dispose()


@pytest.fixture(scope="module")
def roles_url() -> Iterator[URL]:
    # 前の実行が途中で止まると、ROLES_DB に API 用のユーザーへの権限が残り、ロールを消せない。
    # 終わりと同じ順（DB を消してからロール）で片付ける（レビュー1回目）
    drop_test_database(ROLES_DB)
    drop_role()
    url = recreate_test_database(ROLES_DB)
    command.upgrade(alembic_config(url), "head")
    yield url
    drop_test_database(ROLES_DB)
    drop_role()


@pytest.fixture(scope="module")
def password(roles_url: URL) -> str:
    value = secrets.token_urlsafe(32)
    eng = owner_engine(roles_url)
    with eng.connect() as conn:
        db_roles.apply(conn, APP_ROLE, value)
    eng.dispose()
    return value


@pytest.fixture
def owner(roles_url: URL) -> Iterator[Connection]:
    eng = owner_engine(roles_url)
    with eng.connect() as conn:
        yield conn
    eng.dispose()


@pytest.fixture
def app_conn(roles_url: URL, password: str) -> Iterator[Connection]:
    """API 用のユーザーの接続。テストごとのトランザクションで、終わったら取り消す。"""
    eng = create_engine(app_url(roles_url, password))
    with eng.connect() as conn:
        tx = conn.begin()
        yield conn
        tx.rollback()
    eng.dispose()


def granted(owner: Connection) -> dict[str, set[str]]:
    """表ごとに、API 用のユーザーが持つ権限（8種類のうち）。"""
    tables = owner.scalars(
        text("SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename")
    ).all()
    result = {}
    for table in tables:
        result[table] = {
            p
            for p in PRIVILEGES
            if owner.scalar(
                text("SELECT has_table_privilege(:r, :t, :p)"),
                {"r": APP_ROLE, "t": f"public.{table}", "p": p},
            )
        }
    return result


def refused(conn: Connection, sql: str) -> bool:
    """文が権限で断られるか。断られたら、その中のトランザクションだけ取り消す。"""
    savepoint = conn.begin_nested()
    try:
        conn.execute(text(sql))
    except ProgrammingError as exc:
        savepoint.rollback()
        return "permission denied" in str(exc.orig) or "must be owner" in str(exc.orig)
    savepoint.rollback()
    return False


# ---- 1. 完了条件 ----


@pytest.mark.parametrize(
    "sql",
    [
        "UPDATE audit_logs SET action = 'x'",
        "DELETE FROM audit_logs",
        "TRUNCATE audit_logs",
        "ALTER TABLE audit_logs DROP COLUMN ip",
        "DROP TABLE audit_logs",
    ],
)
def test_app_user_cannot_change_audit_logs(app_conn: Connection, sql: str) -> None:
    assert refused(app_conn, sql)


def test_app_user_can_add_and_read_audit_logs(app_conn: Connection) -> None:
    app_conn.execute(text("INSERT INTO audit_logs (action, target) VALUES ('test_action', 't:1')"))
    assert (
        app_conn.scalar(text("SELECT count(*) FROM audit_logs WHERE action = 'test_action'")) == 1
    )


@pytest.mark.parametrize("sql", ["DELETE FROM login_attempts", "TRUNCATE login_attempts"])
def test_app_user_cannot_delete_login_attempts(app_conn: Connection, sql: str) -> None:
    """失敗の数を、行ごと消してなかったことにできない（SC3-36）"""
    assert refused(app_conn, sql)


# ---- 2. 表ごとの権限が一覧とちょうど同じ ----


def test_table_privileges_match_the_list_exactly(owner: Connection, password: str) -> None:
    expected = {table: set(privileges) for table, privileges in db_roles.GRANTS.items()}
    expected["alembic_version"] = set()
    assert granted(owner) == expected


def test_every_model_table_is_in_the_list() -> None:
    assert set(Base.metadata.tables) == set(db_roles.GRANTS)


def test_no_column_privileges(owner: Connection, password: str) -> None:
    rows = owner.execute(
        text(
            "SELECT c.relname, a.attname FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid "
            "JOIN pg_namespace n ON n.oid = c.relnamespace "
            "WHERE n.nspname = 'public' AND a.attacl IS NOT NULL"
        )
    ).all()
    assert rows == []


def test_sequences_are_usage_only(owner: Connection, password: str) -> None:
    rows = owner.execute(
        text(
            "SELECT c.relname, has_sequence_privilege(:r, c.oid, 'USAGE'), "
            "has_sequence_privilege(:r, c.oid, 'SELECT'), "
            "has_sequence_privilege(:r, c.oid, 'UPDATE') "
            "FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace "
            "WHERE n.nspname = 'public' AND c.relkind = 'S'"
        ),
        {"r": APP_ROLE},
    ).all()
    assert rows
    assert all(usage and not select and not update for _, usage, select, update in rows), rows


# ---- 3. API 用のユーザーの属性 ----


def test_app_role_attributes(owner: Connection, password: str) -> None:
    row = owner.execute(
        text(
            "SELECT rolsuper, rolcreatedb, rolcreaterole, rolbypassrls, rolreplication, "
            "rolinherit, rolcanlogin FROM pg_roles WHERE rolname = :r"
        ),
        {"r": APP_ROLE},
    ).one()
    assert tuple(row) == (False, False, False, False, False, False, True)


def test_app_role_owns_nothing_and_is_member_of_nothing(owner: Connection, password: str) -> None:
    owned = owner.scalar(
        text(
            "SELECT count(*) FROM pg_class c JOIN pg_roles r ON r.oid = c.relowner "
            "WHERE r.rolname = :r"
        ),
        {"r": APP_ROLE},
    )
    member_of = owner.scalar(
        text(
            "SELECT count(*) FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member "
            "WHERE r.rolname = :r"
        ),
        {"r": APP_ROLE},
    )
    assert (owned, member_of) == (0, 0)


@pytest.mark.parametrize(
    "sql",
    [
        "CREATE TABLE public.x (id int)",
        "CREATE TEMP TABLE x (id int)",
        "CREATE SCHEMA x",
        "CREATE ROLE x",
        "ALTER TABLE audit_logs DISABLE ROW LEVEL SECURITY",
    ],
)
def test_app_user_cannot_create(app_conn: Connection, sql: str) -> None:
    # CREATE DATABASE はトランザクションの中では流せないので、ここでは確かめない。
    # DB を作れないこと（rolcreatedb）は test_app_role_attributes で確かめる
    assert refused(app_conn, sql)


@pytest.mark.parametrize("grantee", ["PUBLIC", APP_ROLE])
def test_app_user_cannot_grant_itself_more(app_conn: Connection, grantee: str) -> None:
    """付ける資格のない GRANT は、誤りではなく警告（何も付けない）になるので、結果で確かめる。"""
    target = grantee if grantee == "PUBLIC" else f'"{grantee}"'
    app_conn.execute(text(f"GRANT DELETE, UPDATE ON audit_logs TO {target}"))
    assert not app_conn.scalar(text("SELECT has_table_privilege('public.audit_logs', 'DELETE')"))
    assert not app_conn.scalar(text("SELECT has_table_privilege('public.audit_logs', 'UPDATE')"))


# ---- 5. 何度流しても同じ・余計な権限を外す・パスワードを変える ----


def test_apply_twice_gives_same_privileges(owner: Connection, password: str) -> None:
    before = granted(owner)
    db_roles.apply(owner, APP_ROLE, password)
    assert granted(owner) == before


def test_apply_removes_extra_privileges(owner: Connection, password: str) -> None:
    before = granted(owner)
    owner.execute(text(f'GRANT DELETE, TRUNCATE ON audit_logs TO "{APP_ROLE}"'))
    owner.execute(text(f'GRANT UPDATE (action) ON audit_logs TO "{APP_ROLE}"'))
    owner.execute(text(f'GRANT ALL ON alembic_version TO "{APP_ROLE}"'))
    owner.execute(text(f'ALTER ROLE "{APP_ROLE}" CREATEDB'))
    db_roles.apply(owner, APP_ROLE, password)
    assert granted(owner) == before
    assert not owner.scalar(
        text("SELECT rolcreatedb FROM pg_roles WHERE rolname = :r"), {"r": APP_ROLE}
    )
    assert not owner.scalar(
        text("SELECT has_column_privilege(:r, 'public.audit_logs', 'action', 'UPDATE')"),
        {"r": APP_ROLE},
    )


def test_apply_removes_membership_and_public_create(owner: Connection, password: str) -> None:
    """ほかの役割に入れられていても、だれでも public に表を作れる形に戻されていても、外れる。

    新しく作った API 用のユーザーは、もともと役割に入っておらず、PostgreSQL 15 からは PUBLIC の
    CREATE も既定で外れているので、外す処理を消しても前のテストは落ちなかった（守りを外す確かめ。
    2026-12-07）。先に付けてから流して確かめる。ロールは DB をまたいで残るので、終わりに消す
    （持ち主の接続は AUTOCOMMIT で、巻き戻らない。レビュー1回目）。
    """
    owner.execute(text('DROP ROLE IF EXISTS "sc3_27_parent"'))
    owner.execute(text('CREATE ROLE "sc3_27_parent" NOLOGIN'))
    try:
        owner.execute(text(f'GRANT "sc3_27_parent" TO "{APP_ROLE}"'))
        owner.execute(text("GRANT CREATE ON SCHEMA public TO PUBLIC"))
        assert owner.scalar(
            text("SELECT has_schema_privilege(:r, 'public', 'CREATE')"), {"r": APP_ROLE}
        )
        db_roles.apply(owner, APP_ROLE, password)
        member_of = owner.scalar(
            text(
                "SELECT count(*) FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member "
                "WHERE r.rolname = :r"
            ),
            {"r": APP_ROLE},
        )
        assert member_of == 0
        assert not owner.scalar(
            text("SELECT has_schema_privilege(:r, 'public', 'CREATE')"), {"r": APP_ROLE}
        )
    finally:
        owner.execute(text("REVOKE CREATE ON SCHEMA public FROM PUBLIC"))
        owner.execute(text('DROP ROLE IF EXISTS "sc3_27_parent"'))


def test_set_role_twice_as_non_superuser(owner: Connection) -> None:
    """RDS の管理者のように superuser でない持ち主でも、2回目（ALTER ROLE）が断られない。

    PostgreSQL は、値が同じでも NOSUPERUSER などを書くだけで断る（2026-12-07 に手元の 18.7 で
    確かめた。レビュー1回目）。EC2 を作り直すたびに流れるので、2回目で止まると API が起動しない。
    """
    admin, role = "sc3_27_try_admin", "sc3_27_try_app"
    for name in (role, admin):
        owner.execute(text(f'DROP ROLE IF EXISTS "{name}"'))
    owner.execute(text(f'CREATE ROLE "{admin}" NOLOGIN CREATEROLE'))
    try:
        owner.execute(text(f'SET ROLE "{admin}"'))
        db_roles.set_role(owner, role, secrets.token_urlsafe(16))
        db_roles.set_role(owner, role, secrets.token_urlsafe(16))
        owner.execute(text("RESET ROLE"))
        row = owner.execute(
            text(
                "SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolinherit, "
                "rolreplication, rolbypassrls FROM pg_roles WHERE rolname = :r"
            ),
            {"r": role},
        ).one()
        assert tuple(row) == (True, False, False, False, False, False, False)
    finally:
        owner.execute(text("RESET ROLE"))
        for name in (role, admin):
            owner.execute(text(f'DROP ROLE IF EXISTS "{name}"'))


def test_password_is_sent_as_scram_verifier(owner: Connection, password: str) -> None:
    """パスワードは手元で SCRAM-SHA-256 の形にして送る（文の記録に平文を残さない。レビュー1回目）。

    つながること自体は test_apply_with_new_password_replaces_old で確かめる。
    """
    verifier = db_roles.scram_verifier(password)
    assert verifier.startswith("SCRAM-SHA-256$4096:")
    assert password not in verifier
    stored = owner.scalar(
        text("SELECT rolpassword FROM pg_authid WHERE rolname = :r"), {"r": APP_ROLE}
    )
    assert stored.startswith("SCRAM-SHA-256$4096:")


def test_apply_stops_when_another_grantor_left_privileges(owner: Connection, password: str) -> None:
    """ほかのユーザーが付けた権限は REVOKE で外れない（公式：sql-revoke.html）。流したあとに確かめ、
    残っていれば止める（RDS で監査ログの DELETE が残るのを防ぐ。レビュー1回目）。"""
    other = "sc3_27_other_grantor"
    owner.execute(text(f'DROP ROLE IF EXISTS "{other}"'))
    owner.execute(text(f'CREATE ROLE "{other}" NOLOGIN'))
    try:
        owner.execute(text(f'GRANT DELETE ON audit_logs TO "{other}" WITH GRANT OPTION'))
        owner.execute(text(f'SET ROLE "{other}"'))
        owner.execute(text(f'GRANT DELETE ON audit_logs TO "{APP_ROLE}"'))
        owner.execute(text("RESET ROLE"))
        with pytest.raises(db_roles.RoleError, match="外せない権限"):
            db_roles.apply(owner, APP_ROLE, password)
    finally:
        owner.execute(text("RESET ROLE"))
        owner.execute(text(f'REVOKE ALL ON audit_logs FROM "{other}" CASCADE'))
        owner.execute(text(f'DROP ROLE IF EXISTS "{other}"'))
        db_roles.apply(owner, APP_ROLE, password)


def first_sequence(owner: Connection) -> str:
    return owner.scalar(
        text(
            "SELECT c.relname FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace "
            "AND c.relkind = 'S' ORDER BY c.relname LIMIT 1"
        )
    )


@pytest.mark.parametrize("kind", ["column", "sequence", "database"])
def test_apply_stops_when_another_grantor_left_other_privileges(
    owner: Connection, password: str, kind: str
) -> None:
    """表の権限のほかに、列・番号（シーケンス）・DB の権限がほかのユーザーから残っていても止める
    （レビュー2回目の指摘2。表の権限だけを見ていたので、列の UPDATE が残っても通っていた）。"""
    other = "sc3_27_other_grantor2"
    database = owner.scalar(text("SELECT current_database()"))
    seq = first_sequence(owner)
    grant_option, grant, cleanup = {
        "column": (
            "GRANT UPDATE (action) ON audit_logs TO {o} WITH GRANT OPTION",
            "GRANT UPDATE (action) ON audit_logs TO {a}",
            "REVOKE ALL ON audit_logs FROM {o} CASCADE",
        ),
        "sequence": (
            f'GRANT SELECT, UPDATE ON SEQUENCE "{seq}" TO {{o}} WITH GRANT OPTION',
            f'GRANT UPDATE ON SEQUENCE "{seq}" TO {{a}}',
            f'REVOKE ALL ON SEQUENCE "{seq}" FROM {{o}} CASCADE',
        ),
        "database": (
            f'GRANT CREATE ON DATABASE "{database}" TO {{o}} WITH GRANT OPTION',
            f'GRANT CREATE ON DATABASE "{database}" TO {{a}}',
            f'REVOKE ALL ON DATABASE "{database}" FROM {{o}} CASCADE',
        ),
    }[kind]
    names = {"o": f'"{other}"', "a": f'"{APP_ROLE}"'}
    owner.execute(text(f'DROP ROLE IF EXISTS "{other}"'))
    owner.execute(text(f'CREATE ROLE "{other}" NOLOGIN'))
    try:
        owner.execute(text(grant_option.format(**names)))
        owner.execute(text(f'SET ROLE "{other}"'))
        owner.execute(text(grant.format(**names)))
        owner.execute(text("RESET ROLE"))
        with pytest.raises(db_roles.RoleError, match="外せない権限"):
            db_roles.apply(owner, APP_ROLE, password)
    finally:
        owner.execute(text("RESET ROLE"))
        owner.execute(text(cleanup.format(**names)))
        owner.execute(text(f'DROP ROLE IF EXISTS "{other}"'))
        db_roles.apply(owner, APP_ROLE, password)


@pytest.mark.parametrize("target", ["table", "sequence"])
def test_apply_removes_privileges_given_to_public(
    owner: Connection, password: str, target: str
) -> None:
    """だれでも（PUBLIC）に付けた権限は、API 用のユーザーも使える。流せば外れる
    （レビュー2回目の指摘2。PUBLIC の分を外さず、確かめもしていなかった）。"""
    on = "TABLE audit_logs" if target == "table" else f'SEQUENCE "{first_sequence(owner)}"'
    privilege = "DELETE" if target == "table" else "UPDATE"
    owner.execute(text(f"GRANT {privilege} ON {on} TO PUBLIC"))
    try:
        db_roles.apply(owner, APP_ROLE, password)
        check = "has_table_privilege" if target == "table" else "has_sequence_privilege"
        name = "public.audit_logs" if target == "table" else f"public.{first_sequence(owner)}"
        assert not owner.scalar(
            text(f"SELECT {check}(:r, :t, :p)"), {"r": APP_ROLE, "t": name, "p": privilege}
        )
    finally:
        owner.execute(text(f"REVOKE {privilege} ON {on} FROM PUBLIC"))


def test_apply_resets_connection_limit_expiry_and_settings(
    roles_url: URL, owner: Connection, password: str
) -> None:
    """2回目以降（ALTER ROLE）でも、接続数の上限・パスワードの期限・ロールごとの設定を戻す
    （レビュー2回目の指摘3。上限 0 や過去の期限が残ると、API がつながらない。設定が残ると、
    search_path などで API の動きが変わる）。"""
    database = owner.scalar(text("SELECT current_database()"))
    owner.execute(text(f"ALTER ROLE \"{APP_ROLE}\" CONNECTION LIMIT 0 VALID UNTIL '2000-01-01'"))
    owner.execute(text(f'ALTER ROLE "{APP_ROLE}" SET search_path = pg_temp'))
    owner.execute(text(f'ALTER ROLE "{APP_ROLE}" IN DATABASE "{database}" SET work_mem = 64'))
    try:
        check_reset(roles_url, owner, password)
    finally:
        # 落ちても、後のテストに上限 0・過去の期限を残さない（2026-12-08、直す前の版で巻き込んだ）
        owner.execute(text(f"ALTER ROLE \"{APP_ROLE}\" CONNECTION LIMIT -1 VALID UNTIL 'infinity'"))
        owner.execute(text(f'ALTER ROLE "{APP_ROLE}" RESET ALL'))
        owner.execute(text(f'ALTER ROLE "{APP_ROLE}" IN DATABASE "{database}" RESET ALL'))


def check_reset(roles_url: URL, owner: Connection, password: str) -> None:
    db_roles.apply(owner, APP_ROLE, password)
    row = owner.execute(
        text(
            "SELECT rolconnlimit, rolvaliduntil IS NULL OR rolvaliduntil = 'infinity' "
            "FROM pg_roles WHERE rolname = :r"
        ),
        {"r": APP_ROLE},
    ).one()
    assert tuple(row) == (-1, True)
    settings = owner.scalar(
        text(
            "SELECT count(*) FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole "
            "WHERE r.rolname = :r"
        ),
        {"r": APP_ROLE},
    )
    assert settings == 0
    check_connect(app_url(roles_url, password))


@pytest.mark.parametrize("bad", ["pässword-1234567890", "tab\there-1234567890", ""])
def test_apply_refuses_passwords_outside_printable_ascii(
    owner: Connection, password: str, bad: str
) -> None:
    """SCRAM の形は手元で作り、文字の正規化（SASLprep）をしない。印字できる ASCII のほかの文字や
    空のパスワードは、サーバーの計算と合わずにつながらなくなるので、先に止める（レビュー2回目の指摘5）。
    """
    try:
        with pytest.raises(db_roles.RoleError, match="ASCII") as info:
            db_roles.apply(owner, APP_ROLE, bad)
        if bad:
            assert bad not in str(info.value)
    finally:
        # 止まらずにパスワードを替えてしまっても、後のテストに残さない
        db_roles.apply(owner, APP_ROLE, password)


def test_db_error_tells_sqlstate_but_not_the_password(owner: Connection) -> None:
    """SQL が失敗した道でも、文にパスワードを出さず、SQLSTATE と主な文は出す
    （レビュー2回目の指摘4・7。予約の名前 pg_… は CREATE ROLE が断る）。"""
    secret = "do-not-show-" + secrets.token_urlsafe(16)
    with pytest.raises(db_roles.RoleError) as info:
        db_roles.set_role(owner, "pg_sc3_27_reserved", secret)
    message = str(info.value)
    assert "42939" in message
    assert "reserved" in message
    assert secret not in message
    assert db_roles.scram_verifier(secret, b"0" * 16).split("$")[2] not in message
    assert info.value.__cause__ is None


def test_apply_with_new_password_replaces_old(
    roles_url: URL, owner: Connection, password: str
) -> None:
    new = secrets.token_urlsafe(32)
    db_roles.apply(owner, APP_ROLE, new)
    try:
        with pytest.raises(OperationalError):
            check_connect(app_url(roles_url, password))
        check_connect(app_url(roles_url, new))
    finally:
        db_roles.apply(owner, APP_ROLE, password)


def test_tables_missing_from_the_list_stop_apply(owner: Connection, password: str) -> None:
    owner.execute(text("CREATE TABLE extra_table (id int)"))
    try:
        with pytest.raises(db_roles.UnlistedTableError, match="extra_table"):
            db_roles.apply(owner, APP_ROLE, password)
    finally:
        owner.execute(text("DROP TABLE extra_table"))
        db_roles.apply(owner, APP_ROLE, password)


# ---- 4. 全部の API が、API 用のユーザーの接続で、今と同じ結果になる ----


@pytest.fixture(scope="module")
def seeded(roles_url: URL, password: str) -> None:
    """ダミーデータは持ち主で入れて確定する（R3）。"""
    eng = create_engine(roles_url)
    with Session(eng) as s:
        seed(s)
        s.commit()
    eng.dispose()


@pytest.fixture
def app_api(roles_url: URL, password: str, seeded: None) -> Iterator[Api]:
    """API 用のユーザーの接続の上で API を呼ぶ。テストごとのトランザクションは終わりに取り消す。"""
    eng = create_engine(app_url(roles_url, password))
    with eng.connect() as conn:
        tx = conn.begin()
        with Session(bind=conn, join_transaction_mode="create_savepoint") as s:
            yield make_api(s)
        tx.rollback()
    eng.dispose()


@pytest.mark.parametrize("route", ROUTES, ids=ROUTE_IDS)
@pytest.mark.parametrize("email", A_USERS + OEM_USERS)
def test_every_api_gives_same_result_as_app_user(app_api: Api, route: Route, email: str) -> None:
    """権限の表（tests/permissions_table.py）のとおりの状態の番号になる。
    DB の権限が足りないと、500 になって落ちる。"""
    role = role_of(app_api, email)
    params = route.own(app_api.session)
    a = app_api.user(A_USERS[0]).company_id
    res = call(app_api, route, params, app_api.headers(email), a if role == "sys_admin" else None)
    assert res.status_code == route.allowed[role], res.text


def test_app_api_really_uses_the_app_user(app_api: Api) -> None:
    assert app_api.session.scalar(text("SELECT current_user")) == APP_ROLE


# ---- 持ち主の名前を書いても、持ち主を書き換えない（実装のときに見つけた危険） ----


def test_apply_refuses_the_owner_name(owner: Connection, password: str) -> None:
    me = owner.scalar(text("SELECT current_user"))
    with pytest.raises(db_roles.RoleError, match="持ち主"):
        db_roles.apply(owner, me, password)
    assert owner.scalar(text("SELECT rolsuper FROM pg_roles WHERE rolname = current_user"))


@pytest.mark.parametrize("attribute", ["SUPERUSER", "CREATEROLE", "owns_table"])
def test_apply_refuses_admin_or_owner_roles(
    owner: Connection, password: str, attribute: str
) -> None:
    other = "ecu_sec_test_other_owner"
    # 前の実行が途中で止まって残っていても流せるようにする（レビュー2回目の指摘6）
    owner.execute(text("DROP SCHEMA IF EXISTS extra_s CASCADE"))
    owner.execute(text(f'DROP ROLE IF EXISTS "{other}"'))
    owner.execute(text(f'CREATE ROLE "{other}"'))
    try:
        if attribute == "owns_table":
            owner.execute(
                text(
                    # public の外に作る（public だと、一覧にない表として先に止まる）
                    "CREATE SCHEMA extra_s; CREATE TABLE extra_s.owned (id int); "
                    f'ALTER TABLE extra_s.owned OWNER TO "{other}"'
                )
            )
        else:
            owner.execute(text(f'ALTER ROLE "{other}" {attribute}'))
        with pytest.raises(db_roles.RoleError, match="別の名前"):
            db_roles.apply(owner, other, password)
    finally:
        owner.execute(text("DROP SCHEMA IF EXISTS extra_s CASCADE"))
        owner.execute(text(f'DROP ROLE IF EXISTS "{other}"'))


# ---- 7. パスワードが出ない ----


def test_password_is_not_in_errors(owner: Connection, password: str) -> None:
    secret = "do-not-show-" + secrets.token_urlsafe(16)
    with pytest.raises(db_roles.RoleError) as info:
        db_roles.apply(owner, 'bad"name', secret)
    assert secret not in str(info.value)
    assert secret not in repr(info.value.__cause__)
    assert info.value.__cause__ is None


def test_password_is_not_in_db_errors(roles_url: URL) -> None:
    """接続の誤り（パスワードの違い）の文にも、パスワードは出ない。"""
    secret = "do-not-show-" + secrets.token_urlsafe(16)
    with pytest.raises(DBAPIError) as info:
        check_connect(app_url(roles_url, secret))
    assert secret not in str(info.value)
