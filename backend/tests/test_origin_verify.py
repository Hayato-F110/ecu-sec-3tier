"""CloudFront を通った印（X-Origin-Verify）の確かめ（docs/test-plans/SC3-23.md の V1〜V6）。

API Gateway の住所を直に呼ぶと、CloudFront の関数の IP の絞り込みを通らない。CloudFront が付ける
秘密の値を API が確かめ、なければ 403 にする（車載でいえば、ゲートウェイを通った印のない
メッセージを、受け手の ECU でも捨てる）。
DB にはつながない（どの要求も、DB を読む前に答えが決まる）。
"""

import pytest
from fastapi.testclient import TestClient
from pydantic import SecretStr, ValidationError

from app import lambda_handler
from app.config import Settings
from app.main import create_app
from tests.conftest import TEST_JWT_SECRET_KEY
from tests.test_lambda_handler import event

HEADER = "X-Origin-Verify"
SECRET = "test-only-origin-secret-0123456789abcdefghijkl"  # noqa: S105


def make_settings(secret: str | None) -> Settings:
    return Settings(
        _env_file=None,  # pyright: ignore[reportCallIssue]
        jwt_secret_key=SecretStr(TEST_JWT_SECRET_KEY),
        db_backend="dynamodb",
        dynamodb_endpoint_url="http://127.0.0.1:1",  # だれも待っていない場所（つなげば落ちる）
        dynamodb_local=True,
        origin_verify_secret=None if secret is None else SecretStr(secret),
    )


@pytest.fixture
def guarded() -> TestClient:
    return TestClient(create_app(make_settings(SECRET)))


ROUTES = [
    ("GET", "/api/health"),
    ("GET", "/api/ecus"),
    ("POST", "/api/auth/login"),
    ("GET", "/docs"),
    ("GET", "/api/no-such-route"),
]


@pytest.mark.parametrize(("method", "path"), ROUTES)
def test_without_header_is_403(guarded: TestClient, method: str, path: str) -> None:
    """V1：どの道も、印がなければ 403（死活確認・ログイン・ない道も同じ）"""
    res = guarded.request(method, path)
    assert res.status_code == 403


@pytest.mark.parametrize(
    "value", ["", "wrong", SECRET[:-1], SECRET + "x", SECRET.upper(), f"{SECRET},{SECRET}"]
)
def test_wrong_value_is_403_and_secret_is_not_shown(guarded: TestClient, value: str) -> None:
    """V2：値が違えば 403。応答に秘密の値を出さない"""
    res = guarded.get("/api/health", headers={HEADER: value})
    assert res.status_code == 403
    assert SECRET not in res.text + str(res.headers)


def test_non_ascii_value_is_403(guarded: TestClient) -> None:
    """V2：文字にできない値でも 500 にならない"""
    res = guarded.get("/api/health", headers={HEADER.encode(): b"\xff\xfe"})
    assert res.status_code == 403


def test_repeated_header_is_403(guarded: TestClient) -> None:
    """V2：印が2つあれば、片方が正しくても 403（CloudFront が付けるのは1つだけ）"""
    res = guarded.get("/api/health", headers=[(HEADER, "wrong"), (HEADER, SECRET)])
    assert res.status_code == 403


def test_correct_value_passes(guarded: TestClient) -> None:
    """V3：正しい印なら今までどおり（死活確認は 200、ログインなしは 401）"""
    headers = {HEADER: SECRET}
    assert guarded.get("/api/health", headers=headers).status_code == 200
    assert guarded.get("/api/ecus", headers=headers).status_code == 401


def test_without_setting_header_is_not_checked() -> None:
    """V4：設定がなければ確かめない（手元と AWS 従来型。従来型は ALB が確かめる）"""
    client = TestClient(create_app(make_settings(None)))
    assert client.get("/api/health").status_code == 200


@pytest.mark.parametrize("value", ["", "short", "x" * 31])
def test_short_secret_is_refused(value: str) -> None:
    """V5：空・短い値では起動しない（空の値だと、空の印で通ってしまう）"""
    with pytest.raises(ValidationError) as error:
        make_settings(value)
    assert "ORIGIN_VERIFY_SECRET" in str(error.value)


class FakeSsm:
    """SSM Parameter Store の代わり（AWS につながない）"""

    values = {"/test/jwt": TEST_JWT_SECRET_KEY, "/test/origin": SECRET}

    def get_parameter(self, **kwargs) -> dict:
        assert kwargs["WithDecryption"] is True
        return {"Parameter": {"Value": self.values[kwargs["Name"]]}}


class FakeBoto3:
    """lambda_handler.py が使う boto3 だけを差し替える（DynamoDB の側は変えない）"""

    @staticmethod
    def client(name: str) -> FakeSsm:
        assert name == "ssm"
        return FakeSsm()


@pytest.fixture
def lambda_env(monkeypatch: pytest.MonkeyPatch) -> pytest.MonkeyPatch:
    monkeypatch.setenv("DB_BACKEND", "dynamodb")
    monkeypatch.delenv("ORIGIN_VERIFY_SECRET", raising=False)
    monkeypatch.setenv("JWT_SECRET_KEY_PARAMETER", "/test/jwt")
    monkeypatch.setenv("ORIGIN_VERIFY_PARAMETER", "/test/origin")
    monkeypatch.setattr(lambda_handler, "_handler", None)
    monkeypatch.setattr(lambda_handler, "boto3", FakeBoto3)
    monkeypatch.setenv("DYNAMODB_ENDPOINT_URL", "http://127.0.0.1:1")
    monkeypatch.setenv("DYNAMODB_LOCAL", "true")
    return monkeypatch


def test_lambda_reads_secret_from_ssm_and_checks_it(lambda_env: pytest.MonkeyPatch) -> None:
    """V1・V3：Lambda の入口から呼んでも、印がなければ 403、正しければ 200"""
    assert lambda_handler.handler(event("/api/health"), None)["statusCode"] == 403
    request = event("/api/health")
    request["headers"][HEADER.lower()] = SECRET
    assert lambda_handler.handler(request, None)["statusCode"] == 200


def test_lambda_does_not_start_without_secret(lambda_env: pytest.MonkeyPatch) -> None:
    """V5：秘密の場所の設定がなければ、確かめないまま動かさず、起動に失敗する（何度呼んでも）"""
    lambda_env.delenv("ORIGIN_VERIFY_PARAMETER")
    for _ in range(2):
        with pytest.raises(RuntimeError, match="ORIGIN_VERIFY_PARAMETER"):
            lambda_handler.handler(event("/api/health"), None)


@pytest.mark.parametrize("path", ["/api/health", "/docs", "/"])
def test_403_is_not_stored(guarded: TestClient, path: str) -> None:
    """V6：403 も、途中の中継やブラウザに保存させない（/api/ の外の道も）"""
    res = guarded.get(path)
    assert res.status_code == 403
    assert res.headers.get_list("cache-control") == ["no-store"]
