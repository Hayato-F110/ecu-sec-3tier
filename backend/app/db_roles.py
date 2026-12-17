"""API 用の DB ユーザーを作り、表ごとの権限を一覧のとおりに付け直す（SC3-27）。

流し方（持ち主の接続で、Alembic のあと）：uv run python -m app.db_roles
何度流しても同じ結果になる（余計な権限は外す）。一覧にない表があれば止まる（黙って権限を付けない）。

持ち主（表を作ったユーザー）は、権限を取り上げても自分に付け直せるので、API は別のユーザーでつなぐ。
出典：https://www.postgresql.org/docs/18/ddl-priv.html
"""

import base64
import hashlib
import hmac
import os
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
    # ログインの失敗の数（SC3-36）。行を消して数をなかったことにはできない
    "login_attempts": frozenset({"SELECT", "INSERT", "UPDATE"}),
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
# SCRAM-SHA-256 の回数と塩の長さ（PostgreSQL の既定と同じ：scram_iterations=4096、塩 16バイト）
SCRAM_ITERATIONS = 4096
SCRAM_SALT_BYTES = 16


class RoleError(Exception):
    """設定できない。文にパスワードを入れない。"""


class UnlistedTableError(RoleError):
    """権限の一覧（GRANTS）にない表がある。新しい表を足したら、一覧にも書く。"""


PRINTABLE_ASCII = re.compile(r"[\x20-\x7e]+")
TABLE_PRIVILEGES = (
    "SELECT",
    "INSERT",
    "UPDATE",
    "DELETE",
    "TRUNCATE",
    "REFERENCES",
    "TRIGGER",
    "MAINTAIN",
)
# 列ごとに付けられる権限（https://www.postgresql.org/docs/18/sql-grant.html）
COLUMN_PRIVILEGES = ("SELECT", "INSERT", "UPDATE", "REFERENCES")


def apply(conn: Connection, role: str, password: str) -> None:
    """API 用のユーザーを作る（あれば属性とパスワードを直す）。権限を一覧のとおりにする。"""
    if not ROLE_NAME.fullmatch(role):
        raise RoleError(
            "API 用の DB ユーザーの名前は、英小文字・数字・_ の63文字までにしてください"
        )
    # SCRAM の形は手元で作り、文字の正規化（SASLprep）をしないので、正規化で変わりうる文字は
    # 受け付けない（サーバーの計算と合わずにつながらなくなる。レビュー2回目の指摘5）
    if not PRINTABLE_ASCII.fullmatch(password):
        raise RoleError(
            "API 用の DB ユーザーのパスワードは、印字できる ASCII の文字だけにしてください"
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
    # PUBLIC に付けた表・番号の権限も、API 用のユーザーが使える（レビュー2回目の指摘2）
    conn.execute(text("REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC"))
    conn.execute(text("REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC"))
    conn.execute(text(f"GRANT CONNECT ON DATABASE {database} TO {r}"))
    conn.execute(text(f"GRANT USAGE ON SCHEMA public TO {r}"))
    for table, privileges in sorted(GRANTS.items()):
        conn.execute(text(f"GRANT {', '.join(sorted(privileges))} ON public.{q(table)} TO {r}"))
    # 番号の採番（nextval）には USAGE だけを付ける（SELECT・UPDATE は値を読む・変えるので付けない）
    conn.execute(text(f"GRANT USAGE ON ALL SEQUENCES IN SCHEMA public TO {r}"))
    verify(conn, role)


def verify(conn: Connection, role: str) -> None:
    """付け直したあとの権限が、一覧（GRANTS）とちょうど同じかを確かめる。違えば止める。

    REVOKE は、自分が付けた権限しか外さない（公式：
    https://www.postgresql.org/docs/current/sql-revoke.html の「A user can only revoke
    privileges that were granted directly by that user」）。RDS のように持ち主が superuser で
    ないと、ほかのユーザーが付けた権限が警告だけで残るので、結果を見る（レビュー1回目）。
    """
    # 付けた記録（ACL）ではなく、実際に使える権限を has_*_privilege で見る。PUBLIC に付けた分・
    # 列だけに付けた分・番号（シーケンス）・DB の分も入る（レビュー2回目の指摘2）
    tables = conn.execute(
        text(
            "SELECT c.oid, c.relname FROM pg_class c "
            "WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'p')"
        )
    ).all()
    actual: dict[str, set[str]] = {}
    expected: dict[str, set[str]] = {}
    for oid, table in tables:
        expected[table] = set(GRANTS.get(table, frozenset()))
        actual[table] = {
            p
            for p in TABLE_PRIVILEGES
            if conn.scalar(
                text("SELECT has_table_privilege(:r, :o, :p)"), {"r": role, "o": oid, "p": p}
            )
        }
        # 列だけに付けた権限（表の権限より広くないか）
        actual[table] |= {
            f"{p}(列)"
            for p in COLUMN_PRIVILEGES
            if p not in expected[table]
            and conn.scalar(
                text("SELECT has_any_column_privilege(:r, :o, :p)"), {"r": role, "o": oid, "p": p}
            )
        }
    sequences_wrong = conn.scalar(
        text(
            "SELECT count(*) FROM pg_class c "
            "WHERE c.relnamespace = 'public'::regnamespace AND c.relkind = 'S' AND ("
            "NOT has_sequence_privilege(:r, c.oid, 'USAGE') "
            "OR has_sequence_privilege(:r, c.oid, 'SELECT') "
            "OR has_sequence_privilege(:r, c.oid, 'UPDATE'))"
        ),
        {"r": role},
    )
    database_wrong = conn.scalar(
        text(
            "SELECT has_database_privilege(:r, current_database(), 'CREATE') "
            "OR has_database_privilege(:r, current_database(), 'TEMPORARY') "
            "OR NOT has_database_privilege(:r, current_database(), 'CONNECT')"
        ),
        {"r": role},
    )
    # 接続数の上限・パスワードの期限・ロールごとの設定（レビュー2回目の指摘3）
    role_wrong = conn.scalar(
        text(
            "SELECT r.rolconnlimit <> -1 "
            "OR NOT (r.rolvaliduntil IS NULL OR r.rolvaliduntil = 'infinity') "
            "OR EXISTS (SELECT 1 FROM pg_db_role_setting s WHERE s.setrole = r.oid) "
            "FROM pg_roles r WHERE r.rolname = :r"
        ),
        {"r": role},
    )
    member_of = conn.scalar(
        text(
            "SELECT count(*) FROM pg_auth_members m JOIN pg_roles r ON r.oid = m.member "
            "WHERE r.rolname = :r"
        ),
        {"r": role},
    )
    can_create = conn.scalar(
        text("SELECT has_schema_privilege(:r, 'public', 'CREATE')"), {"r": role}
    )
    if (
        actual != expected
        or member_of
        or can_create
        or sequences_wrong
        or database_wrong
        or role_wrong
    ):
        raise RoleError(
            "外せない権限が残っています（ほかのユーザーが付けた権限・役割など）。"
            "DB の管理者が外してから、もう一度流してください"
        )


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


def scram_verifier(password: str, salt: bytes | None = None) -> str:
    """パスワードを、手元で SCRAM-SHA-256 の形（サーバーが保存する値）にする。

    PostgreSQL は、この形の値を受け取ると、そのまま保存する（公式：sql-createrole.html の
    「already in MD5-encrypted or SCRAM-encrypted format」）。平文を文に入れないので、DB の記録
    （誤りのときの文の記録など）にパスワードが残らない（レビュー1回目）。作り方は RFC 5802・7677
    （SaltedPassword＝PBKDF2、StoredKey＝H(HMAC(SaltedPassword, "Client Key"))、
    ServerKey＝HMAC(SaltedPassword, "Server Key")）。パスワードは英数字と記号だけを使う前提で、
    SASLprep（文字の正規化）はしない（英数字と記号では変わらない）。
    """
    salt = salt if salt is not None else os.urandom(SCRAM_SALT_BYTES)
    salted = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, SCRAM_ITERATIONS)
    client_key = hmac.new(salted, b"Client Key", hashlib.sha256).digest()
    stored_key = hashlib.sha256(client_key).digest()
    server_key = hmac.new(salted, b"Server Key", hashlib.sha256).digest()
    b64 = lambda raw: base64.b64encode(raw).decode("ascii")  # noqa: E731
    return f"SCRAM-SHA-256${SCRAM_ITERATIONS}:{b64(salt)}${b64(stored_key)}:{b64(server_key)}"


def set_role(conn: Connection, role: str, password: str) -> None:
    """ユーザーを作る・直す。誤りは元の文を出さずに知らせる。

    既にあるときは、今と違う属性だけを ALTER ROLE に書く。superuser でない持ち主（RDS の管理者）は、
    値が同じでも NOSUPERUSER・NOREPLICATION・NOBYPASSRLS・NOCREATEDB を書くだけで断られるため
    （2026-12-07 に手元の PostgreSQL 18.7 で確かめた。レビュー1回目）。
    """
    row = conn.execute(
        text(
            "SELECT rolcanlogin, rolcreatedb, rolinherit, rolsuper, rolcreaterole, "
            "rolreplication, rolbypassrls, rolconnlimit <> -1, "
            "NOT (rolvaliduntil IS NULL OR rolvaliduntil = 'infinity') "
            "FROM pg_roles WHERE rolname = :r"
        ),
        {"r": role},
    ).one_or_none()
    if row is None:
        verb = "CREATE"
        options = ROLE_OPTIONS
    else:
        verb = "ALTER"
        (
            login,
            createdb,
            inherit,
            superuser,
            createrole,
            replication,
            bypassrls,
            limited,
            expires,
        ) = row
        # 管理者・ユーザーを作れる・複製・RLS を飛ばせるロールは、直さずに止める
        # （superuser でない持ち主には直せない。refuse_owner_or_admin でも止める）
        if superuser or createrole or replication or bypassrls:
            raise RoleError(
                "API 用の DB ユーザーが、管理者・ユーザーを作れる・複製・RLS を飛ばせる"
                "属性を持っています。別の名前にしてください"
            )
        changes = [
            word
            for word, needed in (
                ("LOGIN", not login),
                ("NOCREATEDB", createdb),
                ("NOINHERIT", inherit),
                # 接続数の上限 0 や過去の期限が残ると、API がつながらない（レビュー2回目の指摘3。
                # -1 は上限なし、'infinity' は期限なし：sql-createrole.html・sql-alterrole.html）
                ("CONNECTION LIMIT -1", limited),
                ("VALID UNTIL 'infinity'", expires),
            )
            if needed
        ]
        options = " ".join(changes)
    query = sql.SQL(f"{verb} ROLE {{}} WITH {options} PASSWORD {{}}").format(
        sql.Identifier(role), sql.Literal(scram_verifier(password))
    )
    raw = conn.connection.driver_connection
    if not isinstance(raw, psycopg.Connection):
        raise RoleError("psycopg の接続で流してください")
    try:
        raw.execute(query)
        # ロールごとの設定（ALTER ROLE … SET）を消す。DB を指定した設定は別に消す
        # （search_path などで API の動きが変わるため。レビュー2回目の指摘3）
        databases = raw.execute(
            "SELECT s.setdatabase, d.datname FROM pg_db_role_setting s "
            "JOIN pg_roles r ON r.oid = s.setrole "
            "LEFT JOIN pg_database d ON d.oid = s.setdatabase WHERE r.rolname = %s",
            (role,),
        ).fetchall()
        for oid, name in databases:
            if oid == 0:
                raw.execute(sql.SQL("ALTER ROLE {} RESET ALL").format(sql.Identifier(role)))
            else:
                raw.execute(
                    sql.SQL("ALTER ROLE {} IN DATABASE {} RESET ALL").format(
                        sql.Identifier(role), sql.Identifier(name)
                    )
                )
    except psycopg.Error as exc:
        # SQLSTATE と主な文だけを出す（文の全体や詳細は出さない。パスワードは文に入れていない）
        # （レビュー2回目の指摘4）
        raise RoleError(
            f"API 用の DB ユーザーを {verb} できませんでした"
            f"（SQLSTATE {exc.sqlstate}：{exc.diag.message_primary}）"
        ) from None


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
