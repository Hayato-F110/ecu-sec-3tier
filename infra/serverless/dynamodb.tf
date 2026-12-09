# DynamoDB の2つの表（SC3-22。キー設計は docs/dynamodb-design.md、形は backend/app/dynamo_tables.py と同じ）。
# 容量を決めた方式（PROVISIONED）で、表と索引の合計を読み 25・書き 25 以内にする（K6。無料の枠）。
# 呼んだ分だけの方式（PAY_PER_REQUEST）にしない：無料の枠がなく、呼ばれた分だけ課金される。

locals {
  # 本体の表 8・索引 5・索引 5・監査ログの表 5 ＝ 読み 23・書き 23
  capacity = {
    main  = 8
    gsi   = 5
    audit = 5
  }
}

# 本体の表：すべての種類を1つの表に入れ、キーの頭に種類を書く（K1）
resource "aws_dynamodb_table" "main" {
  name           = "ecu-sec"
  billing_mode   = "PROVISIONED"
  read_capacity  = local.capacity.main
  write_capacity = local.capacity.main
  hash_key       = "PK" # 区画のキー（会社・ECU など。会社ごとの絞り込みの元）
  range_key      = "SK" # 区画の中の並びのキー

  # キーに使う欄だけを書く（ほかの欄は項目ごとに自由）
  dynamic "attribute" {
    for_each = ["PK", "SK", "GSI1PK", "GSI1SK", "GSI2PK", "GSI2SK"]
    content {
      name = attribute.value
      type = "S" # 文字
    }
  }

  # 索引（GSI。別の並びで引くための写し）2つ。GSI1：全社の ECU・会社・利用者の一覧（K3）、
  # GSI2：1つの会社の ECU の一覧（docs/dynamodb-design.md の読み方の表）
  dynamic "global_secondary_index" {
    for_each = ["GSI1", "GSI2"]
    content {
      name = global_secondary_index.value
      # 索引のキー（hash_key・range_key の書き方は、プロバイダ 6.75 で古い書き方になった）
      key_schema {
        attribute_name = "${global_secondary_index.value}PK"
        key_type       = "HASH" # 区画のキー
      }
      key_schema {
        attribute_name = "${global_secondary_index.value}SK"
        key_type       = "RANGE" # 並びのキー
      }
      projection_type = "ALL" # 索引から項目の全部の欄を読む
      read_capacity   = local.capacity.gsi
      write_capacity  = local.capacity.gsi
    }
  }

  deletion_protection_enabled = false # terraform destroy で消せるようにする（練習で毎回消す）
}

# 監査ログの表：別の表にし、Lambda には追加と読み取りだけを許す（L4。権限は lambda.tf）
resource "aws_dynamodb_table" "audit" {
  name           = "ecu-sec-audit"
  billing_mode   = "PROVISIONED"
  read_capacity  = local.capacity.audit
  write_capacity = local.capacity.audit
  hash_key       = "PK"
  range_key      = "SK"

  attribute {
    name = "PK"
    type = "S"
  }
  attribute {
    name = "SK"
    type = "S"
  }

  deletion_protection_enabled = false
}
