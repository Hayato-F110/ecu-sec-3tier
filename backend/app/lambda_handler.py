"""Lambda の入口（SC3-22 の L5・L8）。Lambda の設定で「app.lambda_handler.handler」を指す。

API Gateway の HTTP API（形式 2.0）のイベントを、Mangum が FastAPI の要求に直す。
アプリは最初の呼び出しのときに1回だけ作り、同じ Lambda の入れ物の中では使い回す
（DynamoDB の接続と、SSM から読んだ鍵を毎回作り直さない）。
"""

import os
from typing import Any

import boto3
from mangum import Mangum

from app.config import Settings
from app.main import create_app

# JWT の鍵を置いた SSM Parameter Store の名前（Terraform が環境変数に入れる。値ではなく名前）
KEY_PARAMETER_ENV = "JWT_SECRET_KEY_PARAMETER"
# CloudFront を通った印の値を置いた SSM の名前（SC3-23）
ORIGIN_PARAMETER_ENV = "ORIGIN_VERIFY_PARAMETER"
# SSM から読む値：場所の環境変数の名前 → 設定の名前
FROM_SSM = {KEY_PARAMETER_ENV: "jwt_secret_key", ORIGIN_PARAMETER_ENV: "origin_verify_secret"}


def load_settings(ssm: Any = None) -> Settings:
    """設定を読む。場所の設定があれば、秘密の値は SSM から読む（環境変数に値を置かない）"""
    values: dict[str, Any] = {}
    for env, field in FROM_SSM.items():
        name = os.environ.get(env)
        if name:
            ssm = ssm or boto3.client("ssm")
            res = ssm.get_parameter(Name=name, WithDecryption=True)
            values[field] = res["Parameter"]["Value"]
    return Settings(**values)


def make_handler(settings: Settings) -> Mangum:
    # lifespan="off"：このアプリは起動・終了の処理（lifespan）を使わない
    return Mangum(create_app(settings), lifespan="off")


_handler: Mangum | None = None


def handler(event: dict, context: Any) -> dict:
    global _handler
    if _handler is None:
        settings = load_settings()
        if settings.origin_verify_secret is None:
            # API Gateway の住所はだれからでも届く。印を確かめないまま動かさない（SC3-23）
            raise RuntimeError(f"{ORIGIN_PARAMETER_ENV} がないので起動しません")
        _handler = make_handler(settings)
    return _handler(event, context)
