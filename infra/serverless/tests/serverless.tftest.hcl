# サーバーレス構成の決まりのテスト（SC3-22。docs/test-plans/SC3-22.md の S5）。
# AWS にはつながない：偽のプロバイダ（mock_provider）で作ったつもりの中身を確かめる。
# 流し方：terraform -chdir=infra/serverless test
# 書き方：https://developer.hashicorp.com/terraform/language/tests

mock_provider "aws" {
  # 偽のプロバイダが作る文字は ARN の形の確かめを通らないので、見本の ARN を与える
  mock_resource "aws_iam_role" {
    defaults = {
      arn = "arn:aws:iam::123456789012:role/ecu-sec-serverless-api"
    }
  }
  mock_resource "aws_dynamodb_table" {
    defaults = {
      arn = "arn:aws:dynamodb:ap-northeast-1:123456789012:table/ecu-sec"
    }
  }
  mock_resource "aws_cloudwatch_log_group" {
    defaults = {
      arn = "arn:aws:logs:ap-northeast-1:123456789012:log-group:/aws/lambda/ecu-sec-api"
    }
  }
  mock_resource "aws_apigatewayv2_api" {
    defaults = {
      execution_arn = "arn:aws:execute-api:ap-northeast-1:123456789012:abcdef1234"
    }
  }
  mock_resource "aws_ssm_parameter" {
    defaults = {
      arn = "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ecu-sec/serverless/api/jwt-secret-key"
    }
  }
}
mock_provider "random" {}
mock_provider "archive" {}

variables {
  lambda_build_dir = "build/test"
}

# Lambda：版・VPC に入れない・大きさ・鍵は名前だけを渡す
run "lambda_settings" {
  command = apply

  assert {
    condition     = aws_lambda_function.api.runtime == "python3.14"
    error_message = "Lambda は Python 3.14（手元と同じ版。L5）"
  }
  assert {
    condition     = length(aws_lambda_function.api.vpc_config) == 0
    error_message = "Lambda を VPC に入れない（入れると NAT Gateway か有料の入口が要る。L8）"
  }
  assert {
    condition     = aws_lambda_function.api.memory_size <= 512 && aws_lambda_function.api.timeout <= 10
    error_message = "メモリーは 512MB・時間切れは 10 秒まで（無料枠の GB 秒を使いすぎない）"
  }
  assert {
    condition     = aws_lambda_function.api.environment[0].variables.DB_BACKEND == "dynamodb"
    error_message = "Lambda は DynamoDB を使う"
  }
  assert {
    condition     = !contains(keys(aws_lambda_function.api.environment[0].variables), "JWT_SECRET_KEY")
    error_message = "JWT の鍵の値を環境変数に置かない（画面と状態のファイルに見える）。置くのは SSM の名前だけ"
  }
  assert {
    condition     = aws_lambda_function.api.environment[0].variables.API_DOCS_ENABLED == "false"
    error_message = "AWS では API の説明の画面を出さない（SC3-37）"
  }
  assert {
    condition     = aws_lambda_function.api.logging_config[0].log_group == aws_cloudwatch_log_group.api.name && aws_cloudwatch_log_group.api.retention_in_days == 1
    error_message = "ログは Terraform が作った置き場所に出し、1日で消す（destroy で消え残らない）"
  }
}

# 役割：使う操作だけ。監査ログの表は追加と読み取りだけ（L4）
run "lambda_role_least_privilege" {
  command = apply

  assert {
    condition     = jsondecode(aws_iam_role.api.assume_role_policy).Statement[0].Principal.Service == "lambda.amazonaws.com"
    error_message = "この役割を使えるのは Lambda だけ"
  }
  assert {
    condition = sort(flatten([
      for s in jsondecode(aws_iam_role_policy.api.policy).Statement : s.Action if s.Sid == "AuditAppendOnly"
    ])) == tolist(["dynamodb:PutItem", "dynamodb:Query"])
    error_message = "監査ログの表には、追加（PutItem）と読み取り（Query）だけを許す（書き換え・消すことを許さない。L4）"
  }
  assert {
    condition = alltrue([
      for s in jsondecode(aws_iam_role_policy.api.policy).Statement :
      !contains(flatten([s.Action]), "dynamodb:DeleteItem") && !contains(flatten([s.Action]), "dynamodb:Scan") &&
      !anytrue([for a in flatten([s.Action]) : endswith(a, "*")]) && s.Effect == "Allow"
    ])
    error_message = "消す（DeleteItem）・全件読む（Scan）・「*」の付いた操作を許さない"
  }
  assert {
    condition = alltrue([
      for s in jsondecode(aws_iam_role_policy.api.policy).Statement : alltrue([for r in flatten([s.Resource]) : r != "*"])
    ])
    error_message = "どの権限も、相手（Resource）を「*」にしない"
  }
  assert {
    condition = tolist(flatten([
      for s in jsondecode(aws_iam_role_policy.api.policy).Statement : s.Resource if s.Sid == "AuditAppendOnly"
    ])) == tolist([aws_dynamodb_table.audit.arn])
    error_message = "監査ログの権限の相手は、監査ログの表だけ"
  }
  assert {
    condition = !contains(flatten([
      for s in jsondecode(aws_iam_role_policy.api.policy).Statement : s.Action
    ]), "logs:CreateLogGroup")
    error_message = "ログの置き場所を Lambda に作らせない（destroy で消え残る）"
  }
}

# DynamoDB：容量を決めた方式で、合計が読み 25・書き 25 以内（K6）。削除の保護なし
run "dynamodb_free_tier" {
  command = apply

  assert {
    condition     = aws_dynamodb_table.main.billing_mode == "PROVISIONED" && aws_dynamodb_table.audit.billing_mode == "PROVISIONED"
    error_message = "容量を決めた方式（呼んだ分だけの方式には無料の枠がない）"
  }
  assert {
    condition = (
      aws_dynamodb_table.main.read_capacity + aws_dynamodb_table.audit.read_capacity +
      sum([for g in aws_dynamodb_table.main.global_secondary_index : g.read_capacity])
    ) <= 25
    error_message = "読みの容量の合計は 25 以内（無料の枠）"
  }
  assert {
    condition = (
      aws_dynamodb_table.main.write_capacity + aws_dynamodb_table.audit.write_capacity +
      sum([for g in aws_dynamodb_table.main.global_secondary_index : g.write_capacity])
    ) <= 25
    error_message = "書きの容量の合計は 25 以内（無料の枠）"
  }
  assert {
    condition     = !aws_dynamodb_table.main.deletion_protection_enabled && !aws_dynamodb_table.audit.deletion_protection_enabled
    error_message = "削除の保護を付けない（terraform destroy で消せるようにする）"
  }
  assert {
    condition     = length(aws_dynamodb_table.main.global_secondary_index) == 2
    error_message = "索引は GSI1・GSI2 の2つ（backend/app/dynamo_tables.py と同じ）"
  }
}

# 入口：形式 2.0・流量の上限・呼べるのはこの API だけ
run "api_gateway" {
  command = apply

  assert {
    condition     = aws_apigatewayv2_api.api.protocol_type == "HTTP" && aws_apigatewayv2_integration.api.payload_format_version == "2.0"
    error_message = "HTTP API で、Lambda には形式 2.0 で渡す（Mangum が読む形）"
  }
  assert {
    condition     = aws_apigatewayv2_stage.default.default_route_settings[0].throttling_rate_limit <= 10 && aws_apigatewayv2_stage.default.default_route_settings[0].throttling_burst_limit <= 20
    error_message = "流量の上限（毎秒 10 回・瞬間 20 回）を付ける（L6）"
  }
  assert {
    condition     = aws_lambda_permission.api.source_arn == "${aws_apigatewayv2_api.api.execution_arn}/*/*"
    error_message = "Lambda を呼べるのは、この API だけ"
  }
}

# SSM：鍵は暗号化して標準（無料）に置く
run "jwt_key_in_ssm" {
  command = apply

  assert {
    condition     = aws_ssm_parameter.jwt_secret.type == "SecureString" && aws_ssm_parameter.jwt_secret.tier == "Standard"
    error_message = "JWT の鍵は SecureString・標準（無料）。Secrets Manager は使わない"
  }
}
