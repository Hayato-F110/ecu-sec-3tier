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
      api_endpoint  = "https://abcdef1234.execute-api.ap-northeast-1.amazonaws.com"
    }
  }
  mock_resource "aws_ssm_parameter" {
    defaults = {
      arn = "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ecu-sec/serverless/api/jwt-secret-key"
    }
  }
}
# 画面の入口の部品（SC3-23）が作る資源
override_resource {
  target = module.web_front.aws_cloudfront_distribution.main
  values = {
    arn         = "arn:aws:cloudfront::123456789012:distribution/EDFDVBD6EXAMPLE"
    domain_name = "d111111abcdef8.cloudfront.net"
  }
}
override_resource {
  target = module.web_front.aws_cloudfront_function.api_viewer
  values = { arn = "arn:aws:cloudfront::123456789012:function/ecu-sec-sls-api-viewer" }
}
override_resource {
  target = module.web_front.aws_cloudfront_function.web_viewer
  values = { arn = "arn:aws:cloudfront::123456789012:function/ecu-sec-sls-web-viewer" }
}
override_data {
  target = module.web_front.data.aws_caller_identity.current
  values = { account_id = "123456789012" }
}
override_resource {
  target = aws_ssm_parameter.origin_verify
  values = { arn = "arn:aws:ssm:ap-northeast-1:123456789012:parameter/ecu-sec/serverless/api/origin-verify" }
}
mock_provider "random" {}
mock_provider "archive" {}

variables {
  lambda_build_dir = "build/test"
  allowed_cidr     = "203.0.113.10/32" # 文書用の IP の範囲（RFC 5737）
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
    # 一覧の「止まっているか」のまとめ読み（SC3-92）。本体の表だけ（監査ログの表には足さない）
    condition = length([
      for s in jsondecode(aws_iam_role_policy.api.policy).Statement : s if contains(flatten([s.Action]), "dynamodb:BatchGetItem")
      ]) == 1 && contains(flatten([
        for s in jsondecode(aws_iam_role_policy.api.policy).Statement : s.Action if s.Sid == "MainTable"
    ]), "dynamodb:BatchGetItem")
    error_message = "利用者の一覧で、止まっている人をまとめて読む（BatchGetItem）。許すのは本体の表だけ"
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

# T1 部品へのつなぎ（SC3-23）：API の行き先は API Gateway（HTTPS）、Host は渡さない、IP はオーナーの PC だけ
run "web_front_wiring" {
  command = apply

  assert {
    condition = module.web_front.api_origin == {
      domain_name    = "abcdef1234.execute-api.ap-northeast-1.amazonaws.com"
      protocol       = "https-only"
      request_policy = "Managed-AllViewerExceptHostHeader"
    }
    error_message = "API の行き先は API Gateway（HTTPS）で、Host を渡さない（渡すと API Gateway が断る）"
  }
  assert {
    condition     = module.web_front.owner_ip == "203.0.113.10"
    error_message = "受け付けの関数に埋める IP は allowed_cidr（決め打ちの IP を渡さない）"
  }
  assert {
    condition     = module.web_front.bucket == "ecu-sec-sls-web-123456789012"
    error_message = "画面のバケットの名前は、従来型（ecu-sec-web-…）とぶつからない前置きにする"
  }
  assert {
    condition     = output.web_url == "https://d111111abcdef8.cloudfront.net" && output.web_bucket == module.web_front.bucket
    error_message = "画面の住所とバケットの名前を出す"
  }
}

# T2 CloudFront を通った印（SC3-23）：値は SSM に暗号化して置き、Lambda には名前だけを渡す。読めるのは2つの値だけ
run "origin_verify_secret" {
  command = apply

  assert {
    condition = (
      aws_ssm_parameter.origin_verify.type == "SecureString" && aws_ssm_parameter.origin_verify.tier == "Standard" &&
      aws_ssm_parameter.origin_verify.name == "/ecu-sec/serverless/api/origin-verify"
    )
    error_message = "印の値は SSM の標準（無料）に暗号化して置く"
  }
  assert {
    condition     = aws_lambda_function.api.environment[0].variables.ORIGIN_VERIFY_PARAMETER == aws_ssm_parameter.origin_verify.name
    error_message = "Lambda に印の場所（名前）を渡す。ないと Lambda は起動しない"
  }
  assert {
    condition     = !contains(keys(aws_lambda_function.api.environment[0].variables), "ORIGIN_VERIFY_SECRET")
    error_message = "印の値を環境変数に置かない（Lambda の画面に見える）"
  }
  assert {
    condition = flatten([
      for s in jsondecode(aws_iam_role_policy.api.policy).Statement : s.Resource if contains(s.Action, "ssm:GetParameter")
    ]) == [aws_ssm_parameter.jwt_secret.arn, aws_ssm_parameter.origin_verify.arn]
    error_message = "Lambda が SSM で読めるのは、JWT の鍵と印の2つだけ"
  }
}

# T2b 印も、番号を上げれば SSM の値を送り直せる（番号が固定だと、値を作り直したときに SSM だけ古いままになる）
run "origin_verify_version" {
  command = apply

  variables {
    origin_verify_version = 2
  }

  assert {
    condition     = aws_ssm_parameter.origin_verify.value_wo_version == 2
    error_message = "origin_verify_version の値を、書き込みだけの値の番号に使う"
  }
  assert {
    condition     = module.web_front.origin_secret_version == 2
    error_message = "同じ番号で、CloudFront が付ける値も作り直す（片方だけ変わると全部 403 になる。レビュー2回目の2）"
  }
  # SSM の値だけ変えても、動いている Lambda は起動のときに読んだ古い値のまま（全部 403 になる）。
  # 環境変数が変わると入れ物が作り直され、SSM を読み直す（レビュー1回目の1）
  assert {
    condition     = aws_lambda_function.api.environment[0].variables.ORIGIN_VERIFY_VERSION == "2"
    error_message = "印の番号を上げたら、Lambda の設定も変わる（動いている入れ物に読み直させる）"
  }
}

# JWT の鍵も同じ：番号を上げたら、SSM の値と Lambda の設定の両方が変わる（レビュー1回目の1）
run "jwt_secret_version" {
  command = apply

  variables {
    jwt_secret_version = 3
  }

  assert {
    condition = (
      aws_ssm_parameter.jwt_secret.value_wo_version == 3 &&
      aws_lambda_function.api.environment[0].variables.JWT_SECRET_KEY_VERSION == "3"
    )
    error_message = "JWT の鍵の番号を上げたら、Lambda も新しい鍵を読み直す（古い鍵のトークンを通し続けない）"
  }
}
