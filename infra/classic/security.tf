# セキュリティグループ（SG。通してよい相手と番号を決める見張り）（SC3-18）。
# 0.0.0.0/0（だれでも）からの受け付けはどこにも作らない。相手は IP の範囲ではなく SG で決める。
# 規則は1つずつ別のリソースで書く（aws_vpc_security_group_*_rule。SG の中に書く古い形は使わない）。

# RDS に付ける SG
resource "aws_security_group" "db" {
  name        = "ecu-sec-classic-db"
  description = "RDS: accept PostgreSQL only from app and admin_shell SGs"
  vpc_id      = aws_vpc.main.id
}

# API のコンテナを動かす EC2 に付ける SG（Day 13 で使う。今日は RDS への出口だけ）
resource "aws_security_group" "app" {
  name        = "ecu-sec-classic-app"
  description = "API on EC2 (Day 13)"
  vpc_id      = aws_vpc.main.id
}

# 接続の確かめに使う CloudShell の VPC 環境に付ける SG
resource "aws_security_group" "admin_shell" {
  name        = "ecu-sec-classic-admin-shell"
  description = "CloudShell VPC environment for connection checks"
  vpc_id      = aws_vpc.main.id
}

# RDS の受け付け：5432 番（PostgreSQL）を app からだけ
resource "aws_vpc_security_group_ingress_rule" "db_from_app" {
  security_group_id            = aws_security_group.db.id
  referenced_security_group_id = aws_security_group.app.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

# RDS の受け付け：5432 番を admin_shell からだけ
resource "aws_vpc_security_group_ingress_rule" "db_from_admin_shell" {
  security_group_id            = aws_security_group.db.id
  referenced_security_group_id = aws_security_group.admin_shell.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

# app の出口：RDS の 5432 番だけ（Day 13 で、ほかに要る出口を足す）
resource "aws_vpc_security_group_egress_rule" "app_to_db" {
  security_group_id            = aws_security_group.app.id
  referenced_security_group_id = aws_security_group.db.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}

# admin_shell の出口：RDS の 5432 番だけ
resource "aws_vpc_security_group_egress_rule" "admin_shell_to_db" {
  security_group_id            = aws_security_group.admin_shell.id
  referenced_security_group_id = aws_security_group.db.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}
