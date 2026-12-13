"""アプリの入口。

API だけを PC で動かす：uv run uvicorn app.main:create_app --factory --no-proxy-headers
（docker-compose.yml の先頭に、付ける理由と注意がある。SC3-41）
（読み込んだだけで .env を読まないよう、アプリは関数で作る）
"""

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from app import security
from app.api import audit, auth, comments, ecus, health, master, matrix, users
from app.cache_control import NoStoreMiddleware
from app.config import Settings, get_settings
from app.db import make_engine, make_session_factory
from app.dynamo_tables import TableNames, make_client
from app.origin_verify import OriginVerifyMiddleware
from app.repository import Conflict, TooLarge


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or get_settings()
    security.warm_up()
    # API の説明の画面を出さないときは、/docs・/redoc・/openapi.json の3つとも外す（SC3-37）。
    # openapi_url=None で /docs・/redoc も動かなくなるが、行き先が 404 になるよう
    # 3つとも None にする。
    # 出典：https://fastapi.tiangolo.com/tutorial/metadata/
    docs = settings.api_docs_enabled
    app = FastAPI(
        title="ECU セキュリティ対策状況の管理システム（練習用・ダミーデータ）",
        version="0.1.0",
        openapi_url="/openapi.json" if docs else None,
        docs_url="/docs" if docs else None,
        redoc_url="/redoc" if docs else None,
    )
    app.state.settings = settings
    # 保存先を選ぶ（SC3-22 の L1）。どちらも、接続はここでは開かない（最初の問い合わせのときに開く）
    app.state.session_factory = None
    app.state.dynamo = None
    if settings.db_backend == "dynamodb":
        names = TableNames(main=settings.dynamodb_table_main, audit=settings.dynamodb_table_audit)
        endpoint = settings.dynamodb_endpoint_url
        # DYNAMODB_LOCAL=true のときだけ手元の DynamoDB Local（見本の鍵）。AWS では役割の鍵
        client = make_client(endpoint_url=endpoint, local=settings.dynamodb_local)
        app.state.dynamo = (client, names)
    else:
        # API 用の DB ユーザーでつなぐ（表を持たず、監査ログは追加と読み取りだけ。SC3-27）
        app.state.session_factory = make_session_factory(make_engine(settings.app_database_url()))
    app.include_router(auth.router)
    app.include_router(ecus.router)
    app.include_router(comments.router)
    app.include_router(matrix.router)
    app.include_router(users.router)
    app.include_router(master.router)
    app.include_router(audit.router)
    app.include_router(health.router)
    app.add_exception_handler(RequestValidationError, validation_error)
    # 確定のときに書き込みが断られた（同時の操作など）ら、
    # 個別に扱っていない API でも 409（SC3-22）。
    # 出典：https://fastapi.tiangolo.com/tutorial/handling-errors/#install-custom-exception-handlers
    app.add_exception_handler(Conflict, conflict_error)
    # 保存先の1項目の上限を超える入力（DynamoDB は 400KB）は 422（500 にしない）
    app.add_exception_handler(TooLarge, too_large_error)
    # CloudFront を通った印のない要求を断る（SC3-23。AWS サーバーレスだけ）
    if settings.origin_verify_secret is not None:
        app.add_middleware(OriginVerifyMiddleware, secret=settings.origin_verify_secret)
    # API の応答を中継・ブラウザに保存させない（SC3-33）
    app.add_middleware(NoStoreMiddleware)
    return app


async def conflict_error(_request: Request, _exc: Exception) -> JSONResponse:
    """書き込みが断られた（409）。中の事情（例外の文・表の名前）は返さない。
    何も確定していない（PostgreSQL は確定せずに接続を閉じ、
    DynamoDB はまとめた書き込みが全部断られる）"""
    return JSONResponse(
        status_code=409,
        content={"detail": "ほかの操作と重なりました。読み直してから、やり直してください"},
    )


async def too_large_error(_request: Request, _exc: Exception) -> JSONResponse:
    """入力が大きすぎて保存できない（422）。何も確定していない"""
    return JSONResponse(
        status_code=422,
        content={"detail": "入力が大きすぎて保存できません。根拠などを短くしてください"},
    )


async def validation_error(_request: Request, exc: Exception) -> JSONResponse:
    """入力の誤り（422）。送られた値（input）は応答に入れない。

    既定の応答は送られた値をそのまま返すため、UTF-8 にできない値で 500 になる。
    また、送られたものを返さないほうが、ほかの人の画面にそのまま出る心配もない。
    """
    if not isinstance(exc, RequestValidationError):  # 登録した型でしか呼ばれない
        raise exc
    errors = [
        {
            "type": e["type"],
            "loc": e["loc"],
            # 種類（kind・result）の値の誤りは、msg に送られた値が入るので、決まった文にする
            "msg": "種類の値が正しくありません" if e["type"] == "union_tag_invalid" else e["msg"],
        }
        for e in exc.errors()
    ]
    return JSONResponse(status_code=422, content={"detail": errors})
