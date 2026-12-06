# セキュリティグループ（SG。通してよい相手と番号を決める見張り）（SC3-18）。
# 0.0.0.0/0（だれでも）からの受け付けはどこにも作らない。相手は IP の範囲ではなく SG で決める。
# 規則は1つずつ別のリソースで書く（aws_vpc_security_group_*_rule。SG の中に書く古い形は使わない）。

# RDS に付ける SG
resource "aws_security_group" "db" {
  name        = "ecu-sec-classic-db"
  description = "RDS: accept PostgreSQL only from app and admin_shell SGs"
  vpc_id      = aws_vpc.main.id
}

# API のコンテナを動かす EC2 に付ける SG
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

# app の出口：RDS の 5432 番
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

# ---- ALB と EC2（SC3-19） ----
# 規則を足すときは tests/infra/guardrails.test.mjs の ALLOWED_RULES（規則の表）も直す

# ALB に付ける SG
resource "aws_security_group" "alb" {
  name        = "ecu-sec-classic-alb"
  description = "ALB: accept HTTP only from CloudFront origin-facing servers"
  vpc_id      = aws_vpc.main.id
}

# AWS が管理する「CloudFront の出口の IP の一覧」（SC3-20 の D3）。
# SG の規則 55 個分として数える（上限 60）ので、この SG にはほかに5つまでしか足せない
# 出典：https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/LocationsOfEdgeServers.html
data "aws_ec2_managed_prefix_list" "cloudfront" {
  name = "com.amazonaws.global.cloudfront.origin-facing"
}

# ALB の受け付け：80 番を、CloudFront の出口からだけ（SC3-20。前はオーナーの PC の IP だった）。
# オーナーの IP の確かめは CloudFront の関数（functions/*.js）で行い、
# ほかの人の CloudFront から来た要求は、ALB の秘密のヘッダーの規則（alb.tf）で 403 にする
resource "aws_vpc_security_group_ingress_rule" "alb_from_cloudfront" {
  security_group_id = aws_security_group.alb.id
  prefix_list_id    = data.aws_ec2_managed_prefix_list.cloudfront.id
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
}

# ALB の出口：API のコンテナ（app の SG）の 8000 番だけ
resource "aws_vpc_security_group_egress_rule" "alb_to_app" {
  security_group_id            = aws_security_group.alb.id
  referenced_security_group_id = aws_security_group.app.id
  ip_protocol                  = "tcp"
  from_port                    = 8000
  to_port                      = 8000
}

# app の受け付け：8000 番を ALB からだけ（外から EC2 に直接は届かない。22 番は開けない）
resource "aws_vpc_security_group_ingress_rule" "app_from_alb" {
  security_group_id            = aws_security_group.app.id
  referenced_security_group_id = aws_security_group.alb.id
  ip_protocol                  = "tcp"
  from_port                    = 8000
  to_port                      = 8000
}

# app の出口：443 番（Session Manager・Docker の部品・GitHub・PyPI・RDS の証明書。D1）。
# 相手の IP の範囲が決まらないので 0.0.0.0/0。残るリスク：乗っ取られた EC2 が 443 番で外に出せる
resource "aws_vpc_security_group_egress_rule" "app_https" {
  security_group_id = aws_security_group.app.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}
