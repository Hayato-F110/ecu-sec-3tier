"""設定のテスト（docs/test-plans/SC3-19.md の A2・A3）。

A2：API の説明の画面（/docs・/redoc・/openapi.json）を設定で出さなくできる
（SC3-37。AWS では出さない）。
A3：DB への SSL の設定（AWS では verify-full。相手が本物の RDS かを証明書で確かめる）。
"""

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr, ValidationError

from app.config import DbSettings, Settings
from app.main import create_app
from tests.conftest import TEST_JWT_SECRET_KEY

DOCS = ["/docs", "/redoc", "/openapi.json"]
CERT = "/etc/ecu-sec/rds-global-bundle.pem"


@pytest.fixture(autouse=True)
def _no_env(monkeypatch: pytest.MonkeyPatch) -> None:
    """環境変数に AWS 用の値（EC2 の上など）があっても、既定の確かめを変えない。

    （レビュー1回目）"""
    for name in ("API_DOCS_ENABLED", "POSTGRES_SSLMODE", "POSTGRES_SSLROOTCERT"):
        monkeypatch.delenv(name, raising=False)


def settings(**values) -> Settings:
    base = {
        "postgres_db": "x",
        "postgres_app_user": "x",
        "postgres_app_password": SecretStr("x"),
        "jwt_secret_key": SecretStr(TEST_JWT_SECRET_KEY),
    }
    return Settings(_env_file=None, **(base | values))  # pyright: ignore[reportCallIssue]


def db_settings(**values) -> DbSettings:
    base = {"postgres_db": "x", "postgres_user": "x", "postgres_password": SecretStr("x")}
    return DbSettings(_env_file=None, **(base | values))  # pyright: ignore[reportCallIssue]


# 接続の URL：API は API 用のユーザー（SC3-27）、移行（Alembic）などは持ち主
def api_url(**values):
    return settings(**values).app_database_url()


def owner_url(**values):
    return db_settings(**values).database_url()


# ---- A2 API の説明の画面 ----


def test_docs_are_shown_by_default() -> None:
    """手元の既定は今までどおり出す（2026-11-25 にオーナーが決めた）"""
    assert settings().api_docs_enabled is True
    with TestClient(create_app(settings())) as client:
        for path in DOCS:
            assert client.get(path).status_code == 200, path


def test_docs_can_be_hidden() -> None:
    """AWS では出さない（SC3-37。2026-12-04 にオーナーが決めた）。死活確認はそのまま動く"""
    with TestClient(create_app(settings(api_docs_enabled=False))) as client:
        for path in DOCS:
            assert client.get(path).status_code == 404, path
        assert client.get("/api/health").status_code == 200


def test_hidden_docs_keep_the_route_list() -> None:
    """出さなくしても、アプリの中の API の一覧（app.openapi()）は作れる。

    全部の API の突き合わせのテスト（test_auth.py）が使う"""
    app = create_app(settings(api_docs_enabled=False))
    assert "/api/health" in app.openapi()["paths"]


# ---- A3 DB への SSL ----


@pytest.mark.parametrize("url_of", [api_url, owner_url])
def test_ssl_is_not_added_by_default(url_of) -> None:
    """既定では接続の URL を変えない（手元の compose の接続を変えない）"""
    assert dict(url_of().query) == {}


@pytest.mark.parametrize("url_of", [api_url, owner_url])
def test_verify_full_uses_the_given_certificate(url_of) -> None:
    """移行（Alembic）も API も、同じ SSL の設定で RDS につなぐ"""
    url = url_of(postgres_sslmode="verify-full", postgres_sslrootcert=CERT)
    assert dict(url.query) == {"sslmode": "verify-full", "sslrootcert": CERT}


def test_require_needs_no_certificate() -> None:
    url = api_url(postgres_sslmode="require")
    assert dict(url.query) == {"sslmode": "require"}


@pytest.mark.parametrize("mode", ["verify-full", "verify-ca"])
def test_verifying_modes_need_a_certificate(mode: str) -> None:
    """相手を確かめる形なのに証明書の場所の設定がなければ、起動のときに断る。

    ファイルがあるかまでは見ない（AWS の手順 M2 で、実際に RDS につながることを確かめる）"""
    with pytest.raises(ValidationError):
        settings(postgres_sslmode=mode)


@pytest.mark.parametrize("mode", [None, "disable", "allow", "prefer", "require"])
def test_certificate_without_verifying_mode_is_rejected(mode: str | None) -> None:
    """証明書の場所だけを書いて、確かめる形（verify-ca・verify-full）を書き忘れたら断る。

    書き忘れると libpq の既定（prefer）になり、相手を確かめずにつながる（レビュー1回目）"""
    with pytest.raises(ValidationError):
        settings(postgres_sslmode=mode, postgres_sslrootcert=CERT)


@pytest.mark.parametrize("mode", ["bogus", "VERIFY-FULL", "", "verify_full"])
def test_unknown_ssl_mode_is_rejected(mode: str) -> None:
    """libpq の6つの値だけを許す（https://www.postgresql.org/docs/current/libpq-ssl.html ）。

    証明書は渡さない（渡すと「証明書だけで確かめる形がない」の確かめで落ち、6つに絞る守りを
    外しても緑のままになる。レビュー2回目）"""
    with pytest.raises(ValidationError, match="literal_error|Input should be"):
        settings(postgres_sslmode=mode)
