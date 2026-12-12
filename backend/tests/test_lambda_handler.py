"""Lambda の入口（docs/test-plans/SC3-22.md の S4・L5・L8）。

API Gateway の HTTP API は、要求を「形式 2.0」のイベントにして Lambda に渡す。
Mangum がそれを FastAPI の要求に直す（車載でいえば、CAN のフレームを
アプリの信号に直すゲートウェイの層）。
"""

import json

import pytest
from pydantic import SecretStr

from app import lambda_handler
from app.config import Settings
from tests.conftest import TEST_JWT_SECRET_KEY
from tests.dynamo_helpers import DEFAULT_ENDPOINT


def event(path: str, method: str = "GET") -> dict:
    """HTTP API の形式 2.0 のイベント（必要な欄だけ。値はダミー）。

    形：https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-develop-integrations-lambda.html
    """
    return {
        "version": "2.0",
        "routeKey": "$default",
        "rawPath": path,
        "rawQueryString": "",
        "headers": {"host": "example.execute-api.ap-northeast-1.amazonaws.com"},
        "requestContext": {
            "http": {
                "method": method,
                "path": path,
                "protocol": "HTTP/1.1",
                "sourceIp": "192.0.2.10",
                "userAgent": "test",
            },
            "stage": "$default",
            "requestId": "test",
        },
        "isBase64Encoded": False,
    }


@pytest.fixture
def handler(dynamo_tables):
    _client, names = dynamo_tables
    settings = Settings(
        _env_file=None,  # pyright: ignore[reportCallIssue]
        jwt_secret_key=SecretStr(TEST_JWT_SECRET_KEY),
        db_backend="dynamodb",
        dynamodb_endpoint_url=DEFAULT_ENDPOINT,
        dynamodb_local=True,
        dynamodb_table_main=names.main,
        dynamodb_table_audit=names.audit,
    )
    return lambda_handler.make_handler(settings)


def test_health_is_200(handler) -> None:
    res = handler(event("/api/health"), None)
    assert res["statusCode"] == 200
    assert json.loads(res["body"]) == {"status": "ok"}


def test_ecus_without_login_is_401(handler) -> None:
    res = handler(event("/api/ecus"), None)
    assert res["statusCode"] == 401


class FakeSsm:
    """SSM Parameter Store の代わり（AWS につながない）"""

    def __init__(self) -> None:
        self.calls: list[dict] = []

    def get_parameter(self, **kwargs) -> dict:
        self.calls.append(kwargs)
        return {"Parameter": {"Value": TEST_JWT_SECRET_KEY}}


def test_jwt_key_is_read_from_ssm(monkeypatch: pytest.MonkeyPatch) -> None:
    """鍵は Lambda の環境変数に置かず、起動のときに SSM から読む（L8。環境変数は
    Lambda の画面や Terraform の状態のファイルに値が見える）"""
    monkeypatch.delenv("JWT_SECRET_KEY", raising=False)
    monkeypatch.setenv("JWT_SECRET_KEY_PARAMETER", "/ecu-sec/jwt-secret-key")
    monkeypatch.setenv("DB_BACKEND", "dynamodb")
    ssm = FakeSsm()
    settings = lambda_handler.load_settings(ssm)
    assert settings.jwt_secret_key.get_secret_value() == TEST_JWT_SECRET_KEY
    # 暗号化した値（SecureString）を復号して読む
    assert ssm.calls == [{"Name": "/ecu-sec/jwt-secret-key", "WithDecryption": True}]


def test_without_parameter_ssm_is_not_called(monkeypatch: pytest.MonkeyPatch) -> None:
    """場所の設定がなければ SSM を呼ばない（手元では環境変数・.env の鍵を使う）"""
    monkeypatch.delenv("JWT_SECRET_KEY_PARAMETER", raising=False)
    monkeypatch.setenv("DB_BACKEND", "dynamodb")
    ssm = FakeSsm()
    lambda_handler.load_settings(ssm)
    assert ssm.calls == []
