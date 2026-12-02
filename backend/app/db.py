"""DB への接続。"""

from sqlalchemy import URL, Engine, create_engine
from sqlalchemy.orm import sessionmaker

from app.config import get_db_settings


def make_engine(url: URL | None = None) -> Engine:
    # pool_pre_ping：使う前に接続が生きているか確かめる（DB の再起動のあとも動く）
    # hide_parameters：エラーの文（サーバーの記録に出る）に、メールアドレスやハッシュを並べない
    return create_engine(
        url or get_db_settings().database_url(), pool_pre_ping=True, hide_parameters=True
    )


def make_session_factory(engine: Engine) -> sessionmaker:
    return sessionmaker(bind=engine, expire_on_commit=False)
