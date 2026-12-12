"""CloudFront を通った印（X-Origin-Verify）のない要求を断る（SC3-23。docs/test-plans/SC3-23.md）。

AWS サーバーレスでは、API Gateway の住所がだれからでも届く。直に呼ぶと、CloudFront の関数の
IP の絞り込みを通らない。CloudFront が要求に付ける秘密の値を、ここで確かめる。
従来型では ALB の規則が同じ値を確かめるので、この部品は付けない。

この印は「CloudFront を通った」ことだけを示す。だれが呼んだかは、今までどおり JWT で確かめる。

出典（CloudFront が付けるヘッダーで、行き先への直の呼び出しを断る）：
https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/add-origin-custom-headers.html
書き方は cache_control.py と同じ pure ASGI。
"""

import hmac

from pydantic import SecretStr
from starlette.responses import JSONResponse
from starlette.types import ASGIApp, Receive, Scope, Send

HEADER = b"x-origin-verify"  # ASGI はヘッダーの名前を小文字のバイト列で渡す


class OriginVerifyMiddleware:
    """印が1つだけあり、値が同じ要求だけを通す。ほかは 403（どの道も。死活確認も同じ）"""

    def __init__(self, app: ASGIApp, secret: SecretStr) -> None:
        self.app = app
        self._expected = secret.get_secret_value().encode("utf-8")

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        # 起動・終了の知らせ（lifespan）だけは要求ではないので、そのまま渡す
        if scope["type"] == "lifespan":
            await self.app(scope, receive, send)
            return
        values = [value for name, value in scope["headers"] if name == HEADER]
        # compare_digest：一致した長さで、かかる時間が変わらない比べ方
        # （時間の差から値を1文字ずつ推測されない）
        if len(values) == 1 and hmac.compare_digest(values[0], self._expected):
            await self.app(scope, receive, send)
            return
        # 何が足りないかは書かない。保存もさせない（保存させない部品は /api/ の外の道には付けない）
        response = JSONResponse(
            status_code=403,
            content={"detail": "アクセスできません"},
            headers={"Cache-Control": "no-store"},
        )
        await response(scope, receive, send)
