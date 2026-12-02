"""API 用の DB ユーザーを作り、表ごとの権限を一覧のとおりに付け直す（SC3-27）。

流し方（持ち主の接続で、Alembic のあと）：uv run python -m app.db_roles
何度流しても同じ結果になる（余計な権限は外す）。一覧にない表があれば止まる（黙って権限を付けない）。

持ち主（表を作ったユーザー）は、権限を取り上げても自分に付け直せるので、API は別のユーザーでつなぐ。
出典：https://www.postgresql.org/docs/18/ddl-priv.html
"""

import re
import sys

import psycopg
from psycopg import sql
from sqlalchemy import Connection, create_engine, text

from app.config import get_app_db_settings, get_db_settings

# 表ごとに API 用のユーザーへ付ける権限。
# DELETE・TRUNCATE はどの表にも付けない（アプリは行を消さない）。
# UPDATE は、値を変える表と、行をロック（FOR UPDATE など）する表に付ける。
# ロックには UPDATE の権限が要る（https://www.postgresql.org/docs/18/sql-select.html の
# 「The Locking Clause」）
GRANTS: dict[str, frozenset[str]] = {
    # 利用者の追加で会社の行をロックする（users.py）
    "companies": frozenset({"SELECT", "INSERT", "UPDATE"}),
    # 役割の変更・無効化・パスワードの変更。認証で行をロックする（deps.py）
    "users": frozenset({"SELECT", "INSERT", "UPDATE"}),
    # 版の操作の前に ECU の行をロックする（ecus.py・comments.py・matrix.py）
    "ecus": frozenset({"SELECT", "INSERT", "UPDATE"}),
    "measure_items": frozenset({"SELECT", "INSERT"}),
    # 状態の変更（申請・承認・差し戻し・確認）
    "assessments": frozenset({"SELECT", "INSERT", "UPDATE"}),
    "assessment_editors": frozenset({"SELECT", "INSERT"}),
    # 下書きの保存で値を書き直す
    "assessment_entries": frozenset({"SELECT", "INSERT", "UPDATE"}),
    # 監査ログは追加と読み取りだけ（守りの決まり5を DB でも守る）
    "audit_logs": frozenset({"SELECT", "INSERT"}),
    "comments": frozenset({"SELECT", "INSERT"}),
    "comment_reads": frozenset({"SELECT", "INSERT"}),
}
# Alembic が使う表。API 用のユーザーには何も付けない
IGNORED = {"alembic_version"}
# ログインだけできる。管理者でない・DB もユーザーも作れない・RLS を飛ばせない・
# ほかの役割の権限を引き継がない
ROLE_OPTIONS = "LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION NOBYPASSRLS"
ROLE_NAME = re.compile(r"[a-z_][a-z0-9_]{0,62}")


class RoleError(Exception):
    """設定できない。文にパスワードを入れない。"""


class UnlistedTableError(RoleError):
    """権限の一覧（GRANTS）にない表がある。新しい表を足したら、一覧にも書く。"""


def apply(conn: Connection, role: str, password: str) -> None:
    """API 用のユーザーを作る（あれば属性とパスワードを直す）。権限を一覧のとおりにする。"""
    if not ROLE_NAME.fullmatch(role):
        raise RoleError(
            "API 用の DB ユーザーの名前は、英小文字・数字・_ の63文字までにしてください"
        )
    q = conn.dialect.identifier_preparer.quote
    tables = set(
        conn.scalars(text("SELECT tablename FROM pg_tables WHERE schemaname = 'public'")).all()
    )
    unlisted = sorted(tables - set(GRANTS) - IGNORED)
    if unlisted:
        raise UnlistedTableError(f"権限の一覧（GRANTS）にない表があります：{', '.join(unlisted)}")
    missing = sorted(set(GRANTS) - tables)
    if missing:
        raise RoleError(f"表がありません（Alembic のあとに流す）：{', '.join(missing)}")

    refuse_owner_or_admin(conn, role)
    set_role(conn, role, password)
    r = q(role)
    database = q(conn.scalar(text("SELECT current_database()")))
    # ほかの役割に入っていれば外す（入っていると、その役割の権限が使える）
    for parent in conn.scalars(
        text(
            "SELECT p.rolname FROM pg_auth_members m JOIN pg_roles p ON p.oid = m.roleid "
            "JOIN pg_roles c ON c.oid = m.member WHERE c.rolname = :r"
        ),
        {"r": role},
    ).all():
        conn.execute(text(f"REVOKE {q(parent)} FROM {r}"))
    # いったん全部外してから、一覧の分だけ付ける（表の権限を外すと、列の権限も外れる）
    conn.execute(text(f"REVOKE ALL ON ALL TABLES IN SCHEMA public FROM {r}"))
    conn.execute(text(f"REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM {r}"))
    conn.execute(text(f"REVOKE ALL ON SCHEMA public FROM {r}"))
    conn.execute(text(f"REVOKE ALL ON DATABASE {database} FROM {r}"))
    # 誰でも（PUBLIC）一時表を作れる・public に表を作れる、を外す
    # （API 用のユーザーも PUBLIC に入る）
    conn.execute(text(f"REVOKE TEMPORARY ON DATABASE {database} FROM PUBLIC"))
    conn.execute(text("REVOKE CREATE ON SCHEMA public FROM PUBLIC"))
    conn.execute(text(f"GRANT CONNECT ON DATABASE {database} TO {r}"))
    conn.execute(text(f"GRANT USAGE ON SCHEMA public TO {r}"))
    for table, privileges in sorted(GRANTS.items()):
        conn.execute(text(f"GRANT {', '.join(sorted(privileges))} ON public.{q(table)} TO {r}"))
    # 番号の採番（nextval）には USAGE だけを付ける（SELECT・UPDATE は値を読む・変えるので付けない）
    conn.execute(text(f"GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO {r}"))


def refuse_owner_or_admin(conn: Connection, role: str) -> None:
    """API 用の名前が、持ち主（今つないでいるユーザー）・何かを持つユーザー・管理者と
    同じなら止める。

    同じ名前を書くと、持ち主の属性と権限を API 用に書き換えてしまうため
    （例：見本の古い名前 ecu_sec_app を持ち主にしている .env に、新しい見本の API 用の名前を写す）。
    """
    if role == conn.scalar(text("SELECT current_user")):
        raise RoleError(
            "API 用の DB ユーザーの名前が、持ち主（POSTGRES_USER）と同じです。"
            "別の名前にしてください"
        )
    row = conn.execute(
        text(
            "SELECT r.rolsuper, r.rolcreaterole, "
            "EXISTS (SELECT 1 FROM pg_class c WHERE c.relowner = r.oid) "
            "OR EXISTS (SELECT 1 FROM pg_database d WHERE d.datdba = r.oid) "
            "OR EXISTS (SELECT 1 FROM pg_namespace n WHERE n.nspowner = r.oid) "
            "FROM pg_roles r WHERE r.rolname = :r"
        ),
        {"r": role},
    ).one_or_none()
    if row is not None and any(row):
        raise RoleError(
            "API 用の DB ユーザーの名前が、管理者か、表・DB・スキーマを持つユーザーと同じです。"
            "別の名前にしてください"
        )


def set_role(conn: Connection, role: str, password: str) -> None:
    """ユーザーを作る・直す。パスワードは文に入るので、誤りは元の文を出さずに知らせる。"""
    exists = conn.scalar(text("SELECT 1 FROM pg_roles WHERE rolname = :r"), {"r": role})
    verb = "ALTER" if exists else "CREATE"
    query = sql.SQL(f"{verb} ROLE {{}} WITH {ROLE_OPTIONS} PASSWORD {{}}").format(
        sql.Identifier(role), sql.Literal(password)
    )
    raw = conn.connection.driver_connection
    if not isinstance(raw, psycopg.Connection):
        raise RoleError("psycopg の接続で流してください")
    try:
        raw.execute(query)
    except psycopg.Error:
        raise RoleError(f"API 用の DB ユーザーを {verb} できませんでした") from None


def main() -> int:
    # 持ち主の接続で流し、API 用のユーザーの名前とパスワードは別の変数から読む
    app = get_app_db_settings()
    engine = create_engine(get_db_settings().database_url(), hide_parameters=True)
    with engine.begin() as conn:
        apply(conn, app.postgres_app_user, app.postgres_app_password.get_secret_value())
    engine.dispose()
    print(f"API 用の DB ユーザー {app.postgres_app_user} の権限を付け直しました")  # noqa: T201
    return 0


if __name__ == "__main__":
    sys.exit(main())
