"""DynamoDB の表の形。キー設計と、文の中の K1〜K7 は docs/dynamodb-design.md。

- 本体の表：すべての種類を1つの表に入れ、キーの頭に種類を書く（K1）。索引（GSI）は2つ
- 監査ログの表：別の表にし、Lambda には追加と読み取りだけを許す（権限は Terraform）。
  ただし「追加」の権限で同じキーの上書きもできるので、書くときの条件（attribute_not_exists）を外さない
- 容量を決めた方式（provisioned）で、表と索引の合計を読み 25・書き 25 以内にする（K6。無料の枠）

ここの値は手元（DynamoDB Local）とテストで表を作るときに使う。AWS の表は Terraform
（infra/serverless/）で作り、同じ値をそこにも書く（terraform test で確かめる）。
"""

from dataclasses import dataclass

import boto3

# 容量（1秒あたりの読み・書きの単位）。合計が 25 以内になるように分ける（K6）
MAIN_CAPACITY = {"ReadCapacityUnits": 8, "WriteCapacityUnits": 8}
GSI_CAPACITY = {"ReadCapacityUnits": 5, "WriteCapacityUnits": 5}
AUDIT_CAPACITY = {"ReadCapacityUnits": 5, "WriteCapacityUnits": 5}


def _string_keys(*names: str) -> list[dict]:
    return [{"AttributeName": n, "AttributeType": "S"} for n in names]


def _key(pk: str, sk: str) -> list[dict]:
    return [{"AttributeName": pk, "KeyType": "HASH"}, {"AttributeName": sk, "KeyType": "RANGE"}]


def _gsi(name: str) -> dict:
    return {
        "IndexName": name,
        "KeySchema": _key(f"{name}PK", f"{name}SK"),
        "Projection": {"ProjectionType": "ALL"},
        "ProvisionedThroughput": GSI_CAPACITY,
    }


MAIN_TABLE_SPEC = {
    "AttributeDefinitions": _string_keys("PK", "SK", "GSI1PK", "GSI1SK", "GSI2PK", "GSI2SK"),
    "KeySchema": _key("PK", "SK"),
    "GlobalSecondaryIndexes": [_gsi("GSI1"), _gsi("GSI2")],
    "BillingMode": "PROVISIONED",
    "ProvisionedThroughput": MAIN_CAPACITY,
}

AUDIT_TABLE_SPEC = {
    "AttributeDefinitions": _string_keys("PK", "SK"),
    "KeySchema": _key("PK", "SK"),
    "BillingMode": "PROVISIONED",
    "ProvisionedThroughput": AUDIT_CAPACITY,
}


def total_capacity() -> tuple[int, int]:
    """表と索引の容量の合計（読み, 書き）"""
    parts = [
        MAIN_TABLE_SPEC["ProvisionedThroughput"],
        *(g["ProvisionedThroughput"] for g in MAIN_TABLE_SPEC["GlobalSecondaryIndexes"]),
        AUDIT_TABLE_SPEC["ProvisionedThroughput"],
    ]
    return (
        sum(p["ReadCapacityUnits"] for p in parts),
        sum(p["WriteCapacityUnits"] for p in parts),
    )


@dataclass(frozen=True)
class TableNames:
    main: str
    audit: str

    @classmethod
    def with_prefix(cls, prefix: str) -> TableNames:
        return cls(main=f"{prefix}-ecu-sec", audit=f"{prefix}-ecu-sec-audit")


def make_client(*, endpoint_url: str | None = None, local: bool = False, region: str | None = None):
    """DynamoDB の接続。local：DynamoDB Local 用（鍵は見本の値。本物の鍵を読まない）"""
    if local:
        return boto3.client(
            "dynamodb",
            endpoint_url=endpoint_url,
            region_name=region or "ap-northeast-1",
            aws_access_key_id="local",
            # DynamoDB Local は鍵を確かめない（見本の値。秘密ではない）
            aws_secret_access_key="local",  # noqa: S106
        )
    return boto3.client("dynamodb", endpoint_url=endpoint_url, region_name=region)


def create_tables(client, names: TableNames) -> None:
    """手元・テスト用に表を作る（AWS の表は Terraform で作る）"""
    client.create_table(TableName=names.main, **MAIN_TABLE_SPEC)
    client.create_table(TableName=names.audit, **AUDIT_TABLE_SPEC)
    waiter = client.get_waiter("table_exists")
    for name in (names.main, names.audit):
        waiter.wait(TableName=name, WaiterConfig={"Delay": 1, "MaxAttempts": 30})


def delete_tables(client, names: TableNames) -> None:
    for name in (names.main, names.audit):
        client.delete_table(TableName=name)
