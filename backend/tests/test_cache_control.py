"""API の応答に `Cache-Control: no-store` が付くことを確かめる（docs/test-plans/SC3-33.md）。

`Cache-Control: no-store`：ブラウザにも中継（CloudFront など）にも、応答を保存させない指示。
中継が応答を覚えると、ほかの人（別の会社）に返るおそれがある。CloudFront の設定
（`/api/*` はキャッシュしない）に加えて、API の側でも言っておく（守りを2重にする）。
"""

import pytest

from tests.api_helpers import Api
from tests.test_api_auth import PASSWORD

EDITOR = "a-editor@example.com"  # A 社の入力者
OEM_REVIEWER = "oem-reviewer@example.com"
OTHER_ECU = "DMY-B004"  # B 社の ECU（A 社の人には 404）


def assert_no_store(res, label: str) -> None:
    """Cache-Control がちょうど1つで、値が no-store であること（D4・D5）"""
    values = res.headers.get_list("cache-control")
    assert values == ["no-store"], f"{label}: {res.status_code} {values}"


# ---- C1 成功の応答 ----


@pytest.mark.parametrize(
    ("path", "email"),
    [
        ("/api/matrix", OEM_REVIEWER),
        ("/api/ecus", EDITOR),
        ("/api/health", None),
    ],
)
def test_success_responses_are_no_store(api: Api, path: str, email: str | None) -> None:
    res = api.get(path, email)
    assert res.status_code == 200
    assert_no_store(res, path)


def test_login_success_is_no_store(api: Api) -> None:
    from app.security import hash_password

    api.user(EDITOR).password_hash = hash_password(PASSWORD)
    api.session.commit()
    res = api.client.post("/api/auth/login", json={"email": EDITOR, "password": PASSWORD})
    assert res.status_code == 200
    assert_no_store(res, "login")


# ---- C2 失敗の応答 ----


def test_unauthenticated_is_no_store(api: Api) -> None:
    res = api.get("/api/ecus")
    assert res.status_code == 401
    assert_no_store(res, "401")


def test_forbidden_is_no_store(api: Api) -> None:
    res = api.get("/api/matrix", EDITOR)  # サプライヤはマトリクスを読めない
    assert res.status_code == 403
    assert_no_store(res, "403")


def test_other_company_404_is_no_store(api: Api) -> None:
    res = api.get(f"/api/ecus/{api.ecu(OTHER_ECU).id}", EDITOR)
    assert res.status_code == 404
    assert_no_store(res, "他社 404")


def test_unknown_path_404_is_no_store(api: Api) -> None:
    res = api.get("/api/nothing", EDITOR)
    assert res.status_code == 404
    assert_no_store(res, "ない住所 404")


def test_wrong_method_405_is_no_store(api: Api) -> None:
    res = api.post("/api/health")
    assert res.status_code == 405
    assert_no_store(res, "405")


def test_validation_error_422_is_no_store(api: Api) -> None:
    res = api.client.post("/api/auth/login", json={})
    assert res.status_code == 422
    assert_no_store(res, "422")


# ---- C3 /api/ でない住所には付けない（範囲の確かめ） ----


def test_non_api_path_is_not_marked() -> None:
    from fastapi.testclient import TestClient

    from app.config import get_settings
    from app.main import create_app

    # 環境変数で説明の画面を止めた環境（EC2 など）でも、出す設定で作って確かめる
    settings = get_settings().model_copy(update={"api_docs_enabled": True})
    res = TestClient(create_app(settings)).get("/openapi.json")
    assert res.status_code == 200
    assert "cache-control" not in res.headers


# ---- C4 API がすでに付けた Cache-Control も、no-store の1つに置きかえる（D5） ----


def test_existing_cache_control_is_replaced() -> None:
    from fastapi import Response
    from fastapi.testclient import TestClient

    from app.config import get_settings
    from app.main import create_app

    app = create_app(get_settings())

    @app.get("/api/test-cached")
    def cached() -> Response:
        res = Response("x")
        res.headers.append("Cache-Control", "max-age=60")
        res.headers.append("Cache-Control", "public")
        return res

    res = TestClient(app).get("/api/test-cached")
    assert res.status_code == 200
    assert_no_store(res, "置きかえ")


# ---- C5 入口の前に住所（root_path）が付いても付ける ----
# API Gateway のステージの名前（/prod など）や uvicorn の --root-path で、
# アプリに届く住所の前に入口の住所が付く。Starlette は scope["path"] にそれを含める。


@pytest.mark.parametrize("root", ["/prod", "/stage/v1"])
def test_no_store_under_root_path(root: str) -> None:
    from fastapi.testclient import TestClient

    from app.config import get_settings
    from app.main import create_app

    client = TestClient(create_app(get_settings()), root_path=root)
    res = client.get(f"{root}/api/health")
    assert res.status_code == 200
    assert_no_store(res, f"{root} の下")
    # 入口の住所の下でも、/api/ でない住所には付けない
    res = client.get(f"{root}/not-api")
    assert "cache-control" not in res.headers


# ---- C6 /api ちょうど（末尾のスラッシュなし）にも付ける ----


def test_bare_api_path_is_no_store(api: Api) -> None:
    res = api.get("/api", EDITOR)
    assert res.status_code == 404
    assert_no_store(res, "/api ちょうど")
