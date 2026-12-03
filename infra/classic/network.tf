# ネットワーク（SC3-18）。
# 今日はプライベートサブネットだけ。インターネットへの道（IGW・NAT）は作らない。
# パブリックサブネットと IGW は Day 13（ALB）で足す。NAT Gateway は有料なので作らない。

locals {
  # RDS は2か所の AZ のサブネットの組が要る。東京の a と c を使う
  private_subnets = {
    a = { az = "${var.region}a", cidr = cidrsubnet(var.vpc_cidr, 8, 11) } # 10.20.11.0/24
    c = { az = "${var.region}c", cidr = cidrsubnet(var.vpc_cidr, 8, 12) } # 10.20.12.0/24
  }
}

resource "aws_vpc" "main" {
  cidr_block           = var.vpc_cidr
  enable_dns_support   = true # VPC の中で名前を引けるようにする（RDS の接続先は名前で渡される）
  enable_dns_hostnames = true

  tags = { Name = "ecu-sec-classic" }
}

resource "aws_subnet" "private" {
  for_each = local.private_subnets

  vpc_id                  = aws_vpc.main.id
  availability_zone       = each.value.az
  cidr_block              = each.value.cidr
  map_public_ip_on_launch = false # 公開の IP を自動で付けない（付けると課金され、外から届く）

  tags = { Name = "ecu-sec-classic-private-${each.key}" }
}

# RDS を置くサブネットの組（プライベートだけ）
resource "aws_db_subnet_group" "main" {
  name       = "ecu-sec-classic"
  subnet_ids = [for s in aws_subnet.private : s.id]
}
