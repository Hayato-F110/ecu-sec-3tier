# ネットワーク（SC3-18・SC3-19）。
# プライベートサブネット（RDS）には、インターネットへの道を作らない。
# パブリックサブネット（ALB・EC2）だけ IGW につなぐ（SC3-19）。NAT Gateway は有料なので作らない。

locals {
  # ALB は2か所の AZ のサブネットが要る（https://docs.aws.amazon.com/elasticloadbalancing/latest/application/application-load-balancers.html）
  public_subnets = {
    a = { az = "${var.region}a", cidr = cidrsubnet(var.vpc_cidr, 8, 1) } # 10.20.1.0/24
    c = { az = "${var.region}c", cidr = cidrsubnet(var.vpc_cidr, 8, 2) } # 10.20.2.0/24
  }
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

# ---- インターネットへの道（SC3-19。パブリックサブネットだけ） ----

# VPC の出入口（IGW。時間の料金はない）。1つだけ（tests/infra で数える）
resource "aws_internet_gateway" "main" {
  vpc_id = aws_vpc.main.id

  tags = { Name = "ecu-sec-classic" }
}

resource "aws_subnet" "public" {
  for_each = local.public_subnets

  vpc_id                  = aws_vpc.main.id
  availability_zone       = each.value.az
  cidr_block              = each.value.cidr
  map_public_ip_on_launch = false # 自動では付けない。付けるのは EC2 の設定で1台だけ（ec2.tf）

  tags = { Name = "ecu-sec-classic-public-${each.key}" }
}

# パブリックの経路表：VPC の外（0.0.0.0/0）は IGW へ
resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id

  tags = { Name = "ecu-sec-classic-public" }
}

resource "aws_route" "public_internet" {
  route_table_id         = aws_route_table.public.id
  destination_cidr_block = "0.0.0.0/0"
  gateway_id             = aws_internet_gateway.main.id
}

resource "aws_route_table_association" "public" {
  for_each = aws_subnet.public

  subnet_id      = each.value.id
  route_table_id = aws_route_table.public.id
}

# プライベートの経路表：VPC の中だけ（外への経路を書かない）。
# 書かないと VPC の既定の経路表につながり、だれかがそこに経路を足すと RDS が外に出られる
resource "aws_route_table" "private" {
  vpc_id = aws_vpc.main.id

  tags = { Name = "ecu-sec-classic-private" }
}

resource "aws_route_table_association" "private" {
  for_each = aws_subnet.private

  subnet_id      = each.value.id
  route_table_id = aws_route_table.private.id
}
