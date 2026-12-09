# JWT の鍵（SC3-22 の L8）。従来型（infra/classic/rds.tf）と同じ形：その場だけの値で作り、
# 書き込みだけの値で SSM に置く（Terraform の状態のファイルと画面の表示に残らない）。
# Lambda は起動のときに1回、この名前で読む（backend/app/lambda_handler.py）。
# 出典：https://developer.hashicorp.com/terraform/language/resources/ephemeral

ephemeral "random_password" "jwt" {
  length  = 64
  special = false # 英数字だけ
}

resource "aws_ssm_parameter" "jwt_secret" {
  name             = "/ecu-sec/serverless/api/jwt-secret-key"
  description      = "JWT signing key for the API (write-only from Terraform)"
  type             = "SecureString" # 暗号化して置く（AWS が管理する鍵。無料）
  tier             = "Standard"     # 標準（無料）
  value_wo         = ephemeral.random_password.jwt.result
  value_wo_version = var.jwt_secret_version
}
