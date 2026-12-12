"""DynamoDB の表の形（SC3-22。キー設計は docs/dynamodb-design.md、監査ログを別の表にするのは L4）。

DynamoDB Local（docker compose --profile dynamodb up -d dynamodb）に表を作って確かめる。
手元で DynamoDB Local が動いていなければ飛ばす（CI では飛ばさずに落とす）。
"""

from app.dynamo_tables import (
    AUDIT_TABLE_SPEC,
    MAIN_TABLE_SPEC,
    total_capacity,
)


def describe(client, name: str) -> dict:
    return client.describe_table(TableName=name)["Table"]


def keys(schema: list[dict]) -> dict[str, str]:
    return {k["KeyType"]: k["AttributeName"] for k in schema}


def test_本体の表は_PK_と_SK_と索引2つ(dynamo_tables):
    client, names = dynamo_tables
    table = describe(client, names.main)
    assert keys(table["KeySchema"]) == {"HASH": "PK", "RANGE": "SK"}
    indexes = {i["IndexName"]: keys(i["KeySchema"]) for i in table["GlobalSecondaryIndexes"]}
    assert indexes == {
        "GSI1": {"HASH": "GSI1PK", "RANGE": "GSI1SK"},
        "GSI2": {"HASH": "GSI2PK", "RANGE": "GSI2SK"},
    }


def test_監査ログは別の表で_索引を持たない(dynamo_tables):
    client, names = dynamo_tables
    table = describe(client, names.audit)
    assert names.audit != names.main
    assert keys(table["KeySchema"]) == {"HASH": "PK", "RANGE": "SK"}
    assert "GlobalSecondaryIndexes" not in table


def test_容量を決めた方式で_合計が読み25_書き25以内():
    # 無料の枠は容量を決めた方式（provisioned）だけ。表と索引の合計で数える（キー設計の K6）
    for spec in (MAIN_TABLE_SPEC, AUDIT_TABLE_SPEC):
        assert spec["BillingMode"] == "PROVISIONED"
    reads, writes = total_capacity()
    assert 0 < reads <= 25
    assert 0 < writes <= 25
