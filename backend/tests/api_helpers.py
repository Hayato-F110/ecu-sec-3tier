"""API のテストの共通の準備（tests/conftest.py から読み込む）。

- ダミーデータ（app.seed）を入れた DB を、テストごとのトランザクションの中で使う（終わると取り消す）
- 本物のトークン（JWT）をテストの中で設定の鍵で署名して作り、`Authorization: Bearer` で API を呼ぶ。
  毎回ログインすると bcrypt の計算で遅くなるため（ログインそのものは test_api_auth.py で確かめる）
- app.main などはここで読み込まず、使うときに読み込む（API がまだない段階でも、
  DB のテストは読み込みで落ちないように）
"""

from collections.abc import Callable, Iterator
from dataclasses import dataclass
from typing import Any

import pytest
from sqlalchemy import Connection, select
from sqlalchemy.orm import Session

from app.models import Ecu, User
from app.seed import seed


def with_revision(client: Any, path: str, body: object, headers: dict) -> object:
    """下書きの保存・承認・差し戻しの本文に、今の中身の印を足す（画面が、読んだ応答の印を送るのと同じ）。
    印を書いた本文はそのまま（印の誤りは test_api_save_conflict.py・test_api_approve_conflict.py で
    確かめる）"""
    base, _, action = path.rpartition("/")
    if action == "approve" and body is None:
        body = {}
    if (
        action not in ("draft", "approve", "reject")
        or not isinstance(body, dict)
        or "revision" in body
    ):
        return body
    res = client.get(f"{base}/assessment", headers=headers)
    # 読めない人（他社・権限なし）にも、形は正しい印を付ける。形の誤り（422）で先に断られない
    revision = res.json().get("revision") if res.status_code == 200 else "0" * 64
    return body | {"revision": revision}


@dataclass
class Api:
    """テストから API を呼ぶ道具。email を渡すと、その人のトークンを付ける。"""

    client: Any  # fastapi.testclient.TestClient
    session: Session
    # 今の保存先の読み書きの層を新しく作る（API が書いた結果をテストで読むときに使う。SC3-22）。
    # 保存先が PostgreSQL ならテストの接続の上、DynamoDB ならテスト用の表
    repo: Callable[[], Any]
    backend: str = "postgres"

    def user(self, email: str) -> User:
        return self.session.scalars(select(User).where(User.email == email)).one()

    def ecu(self, part_no: str) -> Ecu:
        return self.session.scalars(select(Ecu).where(Ecu.part_no == part_no)).one()

    def headers_for(self, user: User) -> dict[str, str]:
        from app.config import get_settings
        from app.security import create_access_token

        return {"Authorization": f"Bearer {create_access_token(user.id, get_settings())}"}

    def headers(self, email: str | None) -> dict[str, str]:
        return self.headers_for(self.user(email)) if email else {}

    def get(self, path: str, email: str | None = None, headers: dict | None = None):
        return self.client.get(path, headers=headers or self.headers(email))

    def put(self, path: str, body: object, email: str | None = None, headers: dict | None = None):
        headers = headers or self.headers(email)
        body = with_revision(self.client, path, body, headers)
        return self.client.put(path, json=body, headers=headers)

    def post(
        self,
        path: str,
        body: object = None,
        email: str | None = None,
        headers: dict | None = None,
    ):
        """body が None なら本文なしで送る（申請は本文なしで呼ぶ。承認には今の印を足す）"""
        headers = headers or self.headers(email)
        body = with_revision(self.client, path, body, headers)
        return self.client.post(path, json=body, headers=headers)


def sql_api(client: Any, session: Session) -> Api:
    """保存先を PostgreSQL にした Api（同時の操作のテストなど、PostgreSQL だけで流すテスト用）"""
    from app.repository import SqlRepository

    return Api(client, session, repo=lambda: SqlRepository(session))


@pytest.fixture
def db_session(conn: Connection) -> Iterator[Session]:
    with Session(bind=conn, join_transaction_mode="create_savepoint") as session:
        seed(session)
        session.commit()
        yield session


def make_api(session: Session, dynamo: tuple[Any, Any] | None = None) -> Api:
    """dynamo（接続, 表の名前）を渡すと、API の保存先を DynamoDB にする。
    テストのデータは、PostgreSQL に入れたダミーデータを同じ番号のまま写す（app.dynamo_copy）"""
    from fastapi.testclient import TestClient

    from app.config import get_settings
    from app.deps import get_db, get_repo
    from app.main import create_app

    app = create_app(get_settings())

    def override_db() -> Iterator[Session]:
        yield session

    app.dependency_overrides[get_db] = override_db
    if dynamo is None:
        return sql_api(TestClient(app), session)

    from app.dynamo_repository import DynamoRepository
    from tests import dynamo_sync

    client, names = dynamo

    class SyncedClient(TestClient):
        """API を1回呼ぶごとに、PostgreSQL と DynamoDB を写し合い、形を確かめる
        （tests/dynamo_sync.py）"""

        def request(self, *args, **kwargs):
            mirror.push()
            response = super().request(*args, **kwargs)
            mirror.pull_and_check()
            return response

    mirror = dynamo_sync.Mirror(session, client, names)

    # 要求ごとに新しい層を作る（読んだ項目の覚えを、要求をまたいで持ち越さない）
    app.dependency_overrides[get_repo] = lambda: DynamoRepository(client, names)
    return Api(
        SyncedClient(app),
        session,
        repo=lambda: DynamoRepository(client, names),
        backend="dynamodb",
    )


@pytest.fixture
def api(db_session: Session, request: pytest.FixtureRequest) -> Api:
    if request.config.getoption("--db-backend") == "dynamodb":
        return make_api(db_session, request.getfixturevalue("dynamo_tables"))
    return make_api(db_session)
