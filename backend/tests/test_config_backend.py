"""保存先の切り替えの設定（docs/test-plans/SC3-22.md の L1・S7）。

DB_BACKEND=postgres（既定。手元の compose・AWS 従来型）か dynamodb（AWS サーバーレス）。
dynamodb のときは PostgreSQL の設定を要らなくし、API は DynamoDB の読み書きの層を使う
（Lambda には PostgreSQL の接続先がない）。
"""

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr, ValidationError

from app.config import Settings
from app.main import create_app
from tests.conftest import TEST_JWT_SECRET_KEY
from tests.dynamo_helpers import DEFAULT_ENDPOINT

POSTGRES_ENV = ("POSTGRES_DB", "POSTGRES_APP_USER", "POSTGRES_APP_PASSWORD")


@pytest.fixture(autouse=True)
def _no_env(monkeypatch: pytest.MonkeyPatch) -> None:
    """CI などで環境変数に PostgreSQL の値があっても、「設定がないとき」を確かめる"""
    for name in (*POSTGRES_ENV, "DB_BACKEND", "DYNAMODB_ENDPOINT_URL"):
        monkeypatch.delenv(name, raising=False)


def settings(**values) -> Settings:
    base = {"jwt_secret_key": SecretStr(TEST_JWT_SECRET_KEY)}
    return Settings(_env_file=None, **(base | values))  # pyright: ignore[reportCallIssue]


PG = {"postgres_db": "x", "postgres_app_user": "x", "postgres_app_password": SecretStr("x")}


def test_postgres_is_the_default() -> None:
    """手元の compose・AWS 従来型は今のまま（設定を足さなくても PostgreSQL）"""
    assert settings(**PG).db_backend == "postgres"


def test_postgres_needs_its_settings() -> None:
    """PostgreSQL のときは、接続先の設定がなければ起動のときに断る（今までどおり）"""
    with pytest.raises(ValidationError, match="POSTGRES_"):
        settings()


def test_dynamodb_needs_no_postgres_settings() -> None:
    s = settings(db_backend="dynamodb")
    assert s.postgres_db is None
    assert (s.dynamodb_table_main, s.dynamodb_table_audit) == ("ecu-sec", "ecu-sec-audit")


@pytest.mark.parametrize("value", ["dynamo", "DynamoDB", "mysql", ""])
def test_unknown_backend_is_rejected(value: str) -> None:
    with pytest.raises(ValidationError):
        settings(db_backend=value, **PG)


def test_dynamodb_app_reads_dynamodb(dynamo_tables) -> None:
    """dynamodb のときは、PostgreSQL の接続を作らずに DynamoDB を読む。

    空の表で、いない利用者のログインが 401 になる（PostgreSQL を読もうとすれば、
    接続先の設定がないので 500 になる）"""
    _client, names = dynamo_tables
    app = create_app(
        settings(
            db_backend="dynamodb",
            dynamodb_endpoint_url=DEFAULT_ENDPOINT,
            dynamodb_local=True,
            dynamodb_table_main=names.main,
            dynamodb_table_audit=names.audit,
        )
    )
    assert app.state.session_factory is None
    with TestClient(app) as client:
        res = client.post(
            "/api/auth/login", json={"email": "nobody@example.com", "password": "x" * 12}
        )
    assert res.status_code == 401


@pytest.mark.parametrize(("local", "expected"), [(False, False), (True, True)])
def test_endpoint_alone_does_not_mean_local(
    monkeypatch: pytest.MonkeyPatch, local: bool, expected: bool
) -> None:
    """場所（DYNAMODB_ENDPOINT_URL）を書いただけでは、見本の鍵（DynamoDB Local 用）にしない。
    AWS の入口の場所を書いたときに、偽の鍵で送らないため（レビュー1回目の指摘8）"""
    import app.main

    calls: list[dict] = []
    monkeypatch.setattr(app.main, "make_client", lambda **kw: calls.append(kw))
    create_app(
        settings(
            db_backend="dynamodb",
            dynamodb_endpoint_url="https://dynamodb.ap-northeast-1.amazonaws.com",
            dynamodb_local=local,
        )
    )
    assert calls == [
        {"endpoint_url": "https://dynamodb.ap-northeast-1.amazonaws.com", "local": expected}
    ]
