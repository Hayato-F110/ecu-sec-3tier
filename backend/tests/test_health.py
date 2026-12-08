"""死活確認の API のテスト（docs/test-plans/SC3-19.md の A1）。

ALB（AWS のロードバランサー）が、後ろの API が生きているかを確かめる先。
ログインなしで呼べ、DB に触らず、会社のデータを返さない。
"""

from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.config import Settings
from app.main import create_app
from tests.api_helpers import Api
from tests.conftest import TEST_JWT_SECRET_KEY

HEALTH = "/api/health"


def test_health_is_ok_without_login(api: Api) -> None:
    res = api.client.get(HEALTH)
    assert res.status_code == 200
    # 応答の欄は status だけ（会社のデータや版を返さない）
    assert res.json() == {"status": "ok"}


def test_health_ignores_a_broken_token(api: Api) -> None:
    """壊れたトークンを付けても 200（ALB はトークンを持たないが、付いていても断らない）"""
    res = api.client.get(HEALTH, headers={"Authorization": "Bearer broken"})
    assert (res.status_code, res.json()) == (200, {"status": "ok"})


def test_health_accepts_only_get(api: Api) -> None:
    assert api.client.post(HEALTH).status_code == 405


def test_health_does_not_touch_the_db() -> None:
    """DB の接続先がない（1 番に向けた）アプリでも 200。

    DB の一時的な不調で、ALB に API を外させない"""
    settings = Settings(
        _env_file=None,  # pyright: ignore[reportCallIssue]
        postgres_db="nothing",
        postgres_app_user="nobody",
        postgres_app_password=SecretStr("x"),
        postgres_host="127.0.0.1",
        postgres_port=1,
        jwt_secret_key=SecretStr(TEST_JWT_SECRET_KEY),
    )
    with TestClient(create_app(settings)) as client:
        res = client.get(HEALTH)
    assert (res.status_code, res.json()) == (200, {"status": "ok"})
