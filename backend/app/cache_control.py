"""API の応答すべてに `Cache-Control: no-store` を付ける（SC3-33。docs/test-plans/SC3-33.md）。

ブラウザ・CloudFront などの中継に、応答を保存させない。保存されると、ほかの人
（別の会社）に同じ応答が返るおそれがある。CloudFront の設定（`/api/*` はキャッシュしない）
と2重の守りにする。

書き方は pure ASGI（Starlette が勧める素の書き方）。BaseHTTPMiddleware は使わない。
出典：https://starlette.dev/middleware/ （Pure ASGI Middleware）
"""

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

API_PREFIX = "/api/"


def app_path(scope: Scope) -> str:
    """入口の前に付いた住所（root_path。API Gateway のステージ名など）を外した住所。

    Starlette は scope["path"] に root_path を含める。道案内（Router）と同じく外してから見る。
    外さないと /prod/api/... が /api/ で始まらず、no-store が付かない（SC3-33 レビュー2回目）。
    判定は Starlette の道案内（starlette/_utils.py の get_route_path）に合わせる。
    内部用の関数なので読み込まず、同じ判定を書く（入口の住所のすぐ後が / のときだけ外す）
    """
    path: str = scope["path"]
    root: str = scope.get("root_path", "")
    if root and path.startswith(root + "/"):
        return path[len(root) :]
    return path


def is_api_path(path: str) -> bool:
    return path == API_PREFIX.rstrip("/") or path.startswith(API_PREFIX)


class NoStoreMiddleware:
    """`/api/` の応答（成功・失敗とも）の頭に `Cache-Control: no-store` を1つだけ付ける"""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or not is_api_path(app_path(scope)):
            await self.app(scope, receive, send)
            return

        async def send_no_store(message: Message) -> None:
            if message["type"] == "http.response.start":
                # 代入は、同じ名前のヘッダーがすでにあれば全部置きかえて1つにする（D5）
                MutableHeaders(scope=message)["Cache-Control"] = "no-store"
            await send(message)

        await self.app(scope, receive, send_no_store)
