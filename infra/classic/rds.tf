# RDS for PostgreSQL（SC3-18）。
# パスワードは「その場だけの値」で作り、「書き込みだけの値」で RDS と SSM に渡す。
# どちらも Terraform の記録（state・plan のファイル）に残らない（Terraform 1.11 から）。
# 出典：https://developer.hashicorp.com/terraform/language/resources/ephemeral

# その場だけのパスワード（記録に残らない）。記号は接続の文字列で困らないものだけにする
ephemeral "random_password" "db" {
  length           = 32
  special          = true
  override_special = "-_.~" # URL に入れても意味が変わらない記号だけ
}

resource "aws_db_instance" "main" {
  identifier     = "ecu-sec-classic"
  engine         = "postgres"
  engine_version = var.db_engine_version
  instance_class = var.db_instance_class # 無料プランの micro だけ（variables.tf で確かめる）

  allocated_storage = 20    # GB。無料枠の範囲
  storage_type      = "gp2" # 無料枠の対象の汎用 SSD
  storage_encrypted = true  # 保存するデータを暗号化（AWS が管理する鍵。追加の費用なし）

  db_name  = "ecu_sec"
  username = "ecu_sec_admin" # 持ち主（表の作成・移行・ダミーデータ）。API 用は ecu_sec_api（ec2.tf の local.app_db_user。SC3-27）

  # 書き込みだけのパスワード。password_wo_version が変わったときだけ送られる
  password_wo         = ephemeral.random_password.db.result
  password_wo_version = var.db_password_version

  db_subnet_group_name   = aws_db_subnet_group.main.name
  vpc_security_group_ids = [aws_security_group.db.id]
  publicly_accessible    = false # 外から見えない（公開の IP を付けない）
  multi_az               = false # シングル AZ（マルチ AZ は料金がほぼ2倍）

  # 練習で毎回消すので、残ると課金されるものを作らない
  backup_retention_period = 0     # 自動バックアップなし
  skip_final_snapshot     = true  # 消すときのスナップショットなし
  deletion_protection     = false # terraform destroy で消せるようにする

  apply_immediately            = true  # 変更を次の保守の時間まで待たない
  auto_minor_version_upgrade   = true  # 18.x の不具合の直しは自動で入れる
  performance_insights_enabled = false # 有料の機能を使わない
}

# パスワードを SSM Parameter Store の標準（無料）に置く。EC2（Day 13）がここから読む
resource "aws_ssm_parameter" "db_password" {
  name             = "/ecu-sec/classic/db/admin-password"
  description      = "RDS admin password (write-only from Terraform)"
  type             = "SecureString" # AWS の鍵で暗号化して置く
  tier             = "Standard"     # 標準（無料）。Advanced は有料
  value_wo         = ephemeral.random_password.db.result
  value_wo_version = var.db_password_version

  # RDS とパスワードをずらさない（レビュー1回目）。RDS ができてから書き（RDS の作成に失敗したら
  # 書かない）、RDS を作り直したら、ここも作り直して同じ実行のパスワードを書く
  depends_on = [aws_db_instance.main]
  lifecycle {
    replace_triggered_by = [aws_db_instance.main.id]
  }
}

# ---- API 用の DB ユーザーのパスワード（SC3-27 の A1） ----
# 持ち主のパスワードと同じ形：その場だけの値で作り、書き込みだけの値で SSM に置く（記録に残らない）。
# RDS には渡さない（ユーザーは EC2 の起動の手順で app.db_roles が作る）ので、RDS の作り直しには合わせない。
# RDS を作り直すと EC2 も作り直され、起動の手順がこの値でユーザーを作り直す
ephemeral "random_password" "app_db" {
  length           = 32
  special          = true
  override_special = "-_.~" # URL に入れても意味が変わらない記号だけ（持ち主と同じ）
}

resource "aws_ssm_parameter" "app_db_password" {
  name             = "/ecu-sec/classic/db/app-password"
  description      = "Password for the API database user (write-only from Terraform)"
  type             = "SecureString"
  tier             = "Standard" # 標準（無料）
  value_wo         = ephemeral.random_password.app_db.result
  value_wo_version = var.app_db_password_version
}

# ---- JWT の鍵（SC3-19） ----
# DB のパスワードと同じ形：その場だけの値で作り、書き込みだけの値で SSM に置く（記録に残らない）。
# RDS とは関係がないので、RDS の作り直しには合わせない
ephemeral "random_password" "jwt" {
  length  = 64
  special = false # 英数字だけ（環境変数で渡すときに困らない）
}

resource "aws_ssm_parameter" "jwt_secret" {
  name             = "/ecu-sec/classic/api/jwt-secret-key"
  description      = "JWT signing key for the API (write-only from Terraform)"
  type             = "SecureString"
  tier             = "Standard" # 標準（無料）
  value_wo         = ephemeral.random_password.jwt.result
  value_wo_version = var.jwt_secret_version
}

# ---- 画面のログインのパスワード（SC3-20 の M1） ----
# AWS の DB のダミーの利用者にはパスワードがない（SC3-19 の D5）。この値を Run Command で
# `python -m app.seed --set-passwords` に渡す。オーナーは SSM の画面で値を見てログインする。
# JWT の鍵と同じく、その場だけの値を書き込みだけの値で置く（state・表示に残らない）
ephemeral "random_password" "seed_user" {
  length  = 24
  special = false # 英数字だけ（画面で入力しやすく、環境変数で渡すときに困らない）
}

resource "aws_ssm_parameter" "seed_password" {
  name             = "/ecu-sec/classic/api/seed-user-password"
  description      = "Password for the dummy users (write-only from Terraform)"
  type             = "SecureString"
  tier             = "Standard" # 標準（無料）
  value_wo         = ephemeral.random_password.seed_user.result
  value_wo_version = var.seed_password_version
}
