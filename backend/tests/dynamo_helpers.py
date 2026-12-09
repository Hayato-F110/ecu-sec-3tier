"""DynamoDB Local を使うテストの準備（SC3-22 の L2）。

- つなぐ先は環境変数 DYNAMODB_ENDPOINT_URL（既定は compose の DynamoDB Local、PC の側の 8001 番）
- テストごとに、名前の違う表を作り、終わったら消す（テスト同士が影響しない。
  DynamoDB Local は -inMemory で動かすので、消し忘れても止めれば消える）
- 手元で DynamoDB Local が動いていなければ飛ばす。CI（CI=true）では飛ばさずに落とす
"""

import os
import uuid
from collections.abc import Iterator

import pytest

from app.dynamo_tables import TableNames, create_tables, delete_tables, make_client

DEFAULT_ENDPOINT = "http://127.0.0.1:8001"


def local_client():
    # DynamoDB Local は鍵を確かめない。本物の AWS の鍵を使わないよう、見本の値を渡す
    return make_client(
        endpoint_url=os.environ.get("DYNAMODB_ENDPOINT_URL", DEFAULT_ENDPOINT),
        local=True,
    )


@pytest.fixture
def dynamo_client():
    client = local_client()
    try:
        client.list_tables(Limit=1)
    except Exception as exc:  # つながらない（DynamoDB Local が動いていない）
        if os.environ.get("CI") == "true":
            raise
        pytest.skip(f"DynamoDB Local につながらない（{type(exc).__name__}）")
    return client


@pytest.fixture
def dynamo_tables(dynamo_client) -> Iterator[tuple[object, TableNames]]:
    names = TableNames.with_prefix(f"test-{uuid.uuid4().hex[:8]}")
    create_tables(dynamo_client, names)
    try:
        yield dynamo_client, names
    finally:
        delete_tables(dynamo_client, names)
