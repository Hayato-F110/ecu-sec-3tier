"""設定。値はリポジトリの直下の .env（Git の対象外）と環境変数から読む。

コードに接続先やパスワードを直書きしない。
AWS では同じ名前の値を SSM Parameter Store から渡す（Phase 3）。
"""

from pathlib import Path
from typing import Literal

from pydantic import Field, SecretStr, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict
from sqlalchemy import URL

# backend/app/config.py → リポジトリの直下
REPO_ROOT = Path(__file__).resolve().parents[2]
MIN_KEY_BYTES = 32
# libpq の sslmode の6つの値（https://www.postgresql.org/docs/current/libpq-ssl.html ）
SslMode = Literal["disable", "allow", "prefer", "require", "verify-ca", "verify-full"]
# 相手の証明書を確かめる形。CA の証明書の場所の設定がなければ、起動のときに断る
# （ファイルがあるかまでは見ない。なければ、DB につなぐときに失敗する）
VERIFYING = {"verify-ca", "verify-full"}


class DbPlace(BaseSettings):
    """DB の場所（名前・ホスト・ポート）。だれでつなぐかは、下の2つのクラスで決める。"""

    # 環境変数が .env より優先される（CI や AWS では環境変数で渡す）
    model_config = SettingsConfigDict(env_file=REPO_ROOT / ".env", extra="ignore")

    postgres_db: str
    # localhost にすると Windows では IPv6（::1）を先に試し、断られるまで約2秒待つ。
    # docker compose は 127.0.0.1 で待ち受けているので、それに合わせる
    postgres_host: str = "127.0.0.1"
    postgres_port: int = 5432
    # DB への SSL（SC3-19）。既定（None）は接続の URL に何も足さない（手元の compose は今のまま）。
    # AWS の EC2 → RDS では verify-full と、RDS の CA の証明書の場所を渡す
    # （相手が本物の RDS かを確かめる）
    postgres_sslmode: SslMode | None = None
    postgres_sslrootcert: str | None = None

    @model_validator(mode="after")
    def verifying_needs_certificate(self):
        if self.postgres_sslmode in VERIFYING and not self.postgres_sslrootcert:
            raise ValueError(
                "POSTGRES_SSLMODE が verify-ca・verify-full のときは "
                "POSTGRES_SSLROOTCERT が要ります"
            )
        # 証明書だけを書いて形を書き忘れると、libpq の既定（prefer）で相手を確かめずにつながる
        # （レビュー1回目）。確かめる形と証明書は、必ず両方そろえる
        if self.postgres_sslrootcert and self.postgres_sslmode not in VERIFYING:
            raise ValueError(
                "POSTGRES_SSLROOTCERT を書くときは、POSTGRES_SSLMODE を verify-ca か "
                "verify-full にします"
            )
        return self

    def _url(self, user: str, password: SecretStr, database: str | None) -> URL:
        # DB への SSL の設定（SC3-19）は、持ち主・API 用のどちらの接続にも付ける
        query = {}
        if self.postgres_sslmode is not None:
            query["sslmode"] = self.postgres_sslmode
        if self.postgres_sslrootcert:
            query["sslrootcert"] = self.postgres_sslrootcert
        return URL.create(
            "postgresql+psycopg",
            username=user,
            password=password.get_secret_value(),
            host=self.postgres_host,
            port=self.postgres_port,
            database=database or self.postgres_db,
            query=query,
        )


class DbSettings(DbPlace):
    """持ち主（表を作ったユーザー）の接続先。マイグレーション（Alembic）・権限の付け直し
    （app.db_roles）・ダミーデータ・テストの準備はこれを読む（JWT の鍵がなくても動く）。"""

    postgres_user: str
    # SecretStr：print やログに出しても「**********」になる
    postgres_password: SecretStr

    def database_url(self, database: str | None = None) -> URL:
        """接続先。database を渡すと、その DB（テスト用など）に向ける。"""
        return self._url(self.postgres_user, self.postgres_password, database)


class AppDbSettings(DbPlace):
    """API 用の DB ユーザーの接続先（SC3-27）。

    API はこのユーザーでつなぐ（表を持たず、監査ログは追加と読み取りだけ）。
    持ち主のパスワードは読まない（API のコンテナには渡さない）。どちらも必須で、既定の値はない。
    権限を付けるのは app.db_roles（持ち主の接続で流す）。
    """

    postgres_app_user: str
    postgres_app_password: SecretStr

    def app_database_url(self) -> URL:
        return self._url(self.postgres_app_user, self.postgres_app_password, None)


class Settings(AppDbSettings):
    """API が使う設定（保存先＋認証）。"""

    # 保存先（SC3-22 の L1）。手元の compose・AWS 従来型は postgres、AWS サーバーレスは dynamodb
    db_backend: Literal["postgres", "dynamodb"] = "postgres"
    # dynamodb のときは PostgreSQL の接続先が要らない（Lambda には PostgreSQL がない）。
    # postgres のときは、下の確かめで今までどおり必須にする
    postgres_db: str | None = None  # pyright: ignore[reportIncompatibleVariableOverride]
    postgres_app_user: str | None = None  # pyright: ignore[reportIncompatibleVariableOverride]
    postgres_app_password: SecretStr | None = None  # pyright: ignore[reportIncompatibleVariableOverride]
    # DynamoDB の表の名前（Terraform の infra/serverless/ と同じ名前）
    dynamodb_table_main: str = "ecu-sec"
    dynamodb_table_audit: str = "ecu-sec-audit"
    # 手元の DynamoDB Local の場所。AWS では書かない（AWS の既定の入口と、Lambda の役割の鍵を使う）
    dynamodb_endpoint_url: str | None = None
    # 手元の DynamoDB Local を使う（鍵は見本の値）。場所を書いただけでは見本の鍵にしない
    # （AWS の入口の場所を書いたときに、偽の鍵で送らないため。レビュー1回目の指摘8）
    dynamodb_local: bool = False

    @model_validator(mode="after")
    def postgres_needs_its_settings(self):
        if self.db_backend == "postgres":
            missing = [
                name.upper()
                for name in ("postgres_db", "postgres_app_user", "postgres_app_password")
                if getattr(self, name) is None
            ]
            if missing:
                raise ValueError(f"DB_BACKEND=postgres のときは {', '.join(missing)} が要ります")
        return self

    # トークン（JWT）に署名する鍵。既定の値は置かない（鍵がなければ起動しない）。
    # HS256 の鍵は 32バイト以上（RFC 7518 3.2：ハッシュの長さ以上）
    jwt_secret_key: SecretStr
    # トークンの有効期限（分）。切れたらログインし直す。
    # 上限は1日：取り消しの仕組みがないので長くしない（大きすぎる値は日時の計算で 500 にもなる）
    access_token_expire_minutes: int = Field(default=30, ge=1, le=1440)
    # API の説明の画面（/docs・/redoc・/openapi.json）を出すか（SC3-37）。
    # 手元は出す（2026-11-25 に決めた）。
    # AWS では false にして、API の形を外に見せない（2026-12-04 にオーナーが決めた）
    api_docs_enabled: bool = True
    # CloudFront を通った印（X-Origin-Verify）の値（SC3-23）。AWS サーバーレスだけで使い、
    # Lambda の入口（lambda_handler.py）が SSM から読む。なければ確かめない
    # （手元は PC の中だけ、AWS 従来型は ALB が確かめる）
    origin_verify_secret: SecretStr | None = None

    @field_validator("origin_verify_secret")
    @classmethod
    def origin_secret_is_long_enough(cls, value: SecretStr | None) -> SecretStr | None:
        # 空の値を「設定なし」にしない（確かめないまま動いてしまうため。起動に失敗させる）
        if value is not None and len(value.get_secret_value().encode("utf-8")) < MIN_KEY_BYTES:
            raise ValueError(f"ORIGIN_VERIFY_SECRET は {MIN_KEY_BYTES} バイト以上にしてください")
        return value

    @field_validator("jwt_secret_key")
    @classmethod
    def key_is_long_enough(cls, value: SecretStr) -> SecretStr:
        if len(value.get_secret_value().encode("utf-8")) < MIN_KEY_BYTES:
            # 値そのものはエラーに出さない
            raise ValueError(f"JWT_SECRET_KEY は {MIN_KEY_BYTES} バイト以上にしてください")
        return value


def get_settings() -> Settings:
    return Settings()  # pyright: ignore[reportCallIssue]（値は .env・環境変数から入る）


def get_app_db_settings() -> AppDbSettings:
    return AppDbSettings()  # pyright: ignore[reportCallIssue]（値は .env・環境変数から入る）


def get_db_settings() -> DbSettings:
    return DbSettings()  # pyright: ignore[reportCallIssue]（値は .env・環境変数から入る）
