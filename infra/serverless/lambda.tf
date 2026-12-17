# API の処理を動かす Lambda（SC3-22 の L5・L8）。
# 車載に例えると：常に動いている ECU（EC2）ではなく、呼ばれたときだけ起きて処理する割り込みの処理。
# VPC に入れない：DynamoDB・SSM・CloudWatch Logs には AWS の公開の入口で届く（NAT Gateway が要らない）。

locals {
  function_name = "ecu-sec-api"
}

# Lambda に送る zip。中身は infra/serverless/build.py が作ったフォルダ（API のコードと、Linux 用の依存）
data "archive_file" "api" {
  type        = "zip"
  source_dir  = var.lambda_build_dir
  output_path = "${var.lambda_build_dir}.zip"
}

# ログの置き場所を先に作る。Lambda に自動で作らせると、destroy で消えずに残る
resource "aws_cloudwatch_log_group" "api" {
  name              = "/aws/lambda/${local.function_name}"
  retention_in_days = 1 # 1日で消える（保存の料金を増やさない）
}

# Lambda の役割（身分）。この役割を使えるのは Lambda だけ
resource "aws_iam_role" "api" {
  name = "ecu-sec-serverless-api"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "lambda.amazonaws.com" }
    }]
  })
}

# 役割に許すことを、API が実際に使う操作だけにする（backend/app/dynamo_repository.py で数えた）。
# 取引（TransactWriteItems）の中の書き込みも、1件ずつの操作（PutItem）の権限で判定される
# 出典：https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis-iam.html
resource "aws_iam_role_policy" "api" {
  name = "ecu-sec-api"
  role = aws_iam_role.api.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        # 本体の表：読む（1件・区画・まとめ読み〔利用者の一覧で、ログインを止められている人を見る。SC3-92〕）、書く（条件つき）、数え上げを1つ増やす、版が読んだ時のままかを確かめる
        # （取引の中の ConditionCheck。利用者の共有のロックの代わり）。消す（DeleteItem）・全件読む（Scan）は許さない
        Sid    = "MainTable"
        Effect = "Allow"
        Action = ["dynamodb:GetItem", "dynamodb:BatchGetItem", "dynamodb:Query", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:ConditionCheckItem"]
        # 索引は名前で書く（「index/*」にしない。あとで足した索引に、黙って権限が広がらない）
        Resource = [aws_dynamodb_table.main.arn, "${aws_dynamodb_table.main.arn}/index/GSI1", "${aws_dynamodb_table.main.arn}/index/GSI2"]
      },
      {
        # 監査ログの表：足すことと読むことだけ（UpdateItem・DeleteItem を許さない。L4）。
        # ただし PutItem は、同じキーの項目があれば上書きする。上書きしないのはアプリの条件
        # （attribute_not_exists(PK)）で、IAM はこの条件を強制できない。Lambda の中でコードを動かせる人
        # （またはアプリの誤り）は、監査ログを上書きできる（残るリスク。PostgreSQL 版は、API 用の DB ユーザーに
        # 追加と読み取りの権限しかないので上書きできない。docs/test-plans/SC3-22.md）
        Sid      = "AuditAppendOnly"
        Effect   = "Allow"
        Action   = ["dynamodb:PutItem", "dynamodb:Query"]
        Resource = [aws_dynamodb_table.audit.arn]
      },
      {
        # JWT の鍵と、CloudFront を通った印（SC3-23）の2つだけを読む。復号（kms:Decrypt）は書かない：AWS が管理する鍵（aws/ssm）は、
        # 同じアカウントの全員に復号を許している（従来型の infra/classic/iam.tf と同じ）
        Sid      = "ReadSecrets"
        Effect   = "Allow"
        Action   = ["ssm:GetParameter"]
        Resource = [aws_ssm_parameter.jwt_secret.arn, aws_ssm_parameter.origin_verify.arn]
      },
      {
        # ログを書く。置き場所の作成（CreateLogGroup）は許さない（上で Terraform が作る）。
        # 「:*」はこの置き場所の中の流れ（log stream。名前は Lambda が起動ごとに付ける）だけを指す
        # 出典：https://docs.aws.amazon.com/lambda/latest/dg/monitoring-cloudwatchlogs.html（必要な操作）、
        # https://aws.amazon.com/blogs/compute/operating-lambda-building-a-solid-security-foundation-part-1/（「:*」の形）
        Sid      = "WriteLogs"
        Effect   = "Allow"
        Action   = ["logs:CreateLogStream", "logs:PutLogEvents"]
        Resource = ["${aws_cloudwatch_log_group.api.arn}:*"]
      },
    ]
  })
}

resource "aws_lambda_function" "api" {
  function_name    = local.function_name
  role             = aws_iam_role.api.arn
  runtime          = "python3.14"                 # 手元と同じ版（非推奨は 2029-06-30）
  architectures    = ["x86_64"]                   # 依存を入れた形（build.py）に合わせる
  handler          = "app.lambda_handler.handler" # 呼ばれる関数
  filename         = data.archive_file.api.output_path
  source_code_hash = data.archive_file.api.output_base64sha256 # 中身が変わったときだけ送り直す
  memory_size      = 512                                       # MB
  timeout          = 10                                        # 秒

  environment {
    variables = {
      DB_BACKEND               = "dynamodb"
      DYNAMODB_TABLE_MAIN      = aws_dynamodb_table.main.name
      DYNAMODB_TABLE_AUDIT     = aws_dynamodb_table.audit.name
      JWT_SECRET_KEY_PARAMETER = aws_ssm_parameter.jwt_secret.name    # 値ではなく名前
      ORIGIN_VERIFY_PARAMETER  = aws_ssm_parameter.origin_verify.name # CloudFront を通った印の場所（SC3-23）
      # 番号を上げると Lambda の設定が変わり、動いている入れ物が作り直されて、SSM から新しい値を読み直す
      JWT_SECRET_KEY_VERSION = aws_ssm_parameter.jwt_secret.value_wo_version
      ORIGIN_VERIFY_VERSION  = aws_ssm_parameter.origin_verify.value_wo_version
      API_DOCS_ENABLED       = "false" # API の説明の画面を出さない（SC3-37）
    }
  }

  logging_config {
    log_format = "Text"
    log_group  = aws_cloudwatch_log_group.api.name
  }

  # 権限とログの置き場所ができてから作る（できる前に動くと、ログが自動の置き場所に出る）
  depends_on = [aws_iam_role_policy.api, aws_cloudwatch_log_group.api]
}
