# VPC・セキュリティグループ・RDS の決まりのテスト（SC3-18。docs/test-plans/SC3-18.md の I1〜I6）。
# AWS にはつながない：偽のプロバイダ（mock_provider）で plan を作り、その中身を確かめる。
# 流し方：terraform -chdir=infra/classic test
# 書き方：https://developer.hashicorp.com/terraform/language/tests

# 偽のプロバイダが作る番号は、ARN の形の確かめ（ALB・ターゲットグループ）を通らないので、見本の ARN を与える
mock_provider "aws" {
  mock_resource "aws_lb" {
    defaults = {
      arn = "arn:aws:elasticloadbalancing:ap-northeast-1:123456789012:loadbalancer/app/ecu-sec-classic/0123456789abcdef"
    }
  }
  mock_resource "aws_lb_target_group" {
    defaults = {
      arn = "arn:aws:elasticloadbalancing:ap-northeast-1:123456789012:targetgroup/ecu-sec-classic-app/0123456789abcdef"
    }
  }
  mock_resource "aws_lb_listener" {
    defaults = {
      arn = "arn:aws:elasticloadbalancing:ap-northeast-1:123456789012:listener/app/ecu-sec-classic/0123456789abcdef/0123456789abcdef"
    }
  }
  mock_resource "aws_cloudfront_function" {
    defaults = {
      arn = "arn:aws:cloudfront::123456789012:function/ecu-sec-viewer"
    }
  }
}
mock_provider "random" {}

variables {
  # テストの中だけの値。実際の値は variables.tf の既定
  db_instance_class = "db.t4g.micro"
  # SC3-19 で足した、既定のない値（文書用の IP の範囲。RFC 5737）
  allowed_cidr   = "203.0.113.10/32"
  app_git_ref    = "0123456789abcdef0123456789abcdef01234567"
  app_repository = "https://github.com/example/ecu-sec-3tier.git"
}

# I1 RDS：版・大きさ・公開しない・シングル AZ・暗号化・容量
run "rds_settings" {
  command = plan

  assert {
    condition     = aws_db_instance.main.engine == "postgres" && startswith(aws_db_instance.main.engine_version, "18")
    error_message = "RDS は PostgreSQL 18（ローカルと同じ主の版。2026-12-03 にオーナーが決めた）"
  }
  assert {
    condition     = endswith(aws_db_instance.main.instance_class, ".micro")
    error_message = "RDS の大きさは micro（無料プランの対象）"
  }
  assert {
    condition     = aws_db_instance.main.publicly_accessible == false
    error_message = "RDS を外から見えるようにしない（守りの決まり）"
  }
  assert {
    condition     = aws_db_instance.main.multi_az == false
    error_message = "マルチ AZ にしない（料金がほぼ2倍。費用ゼロのガードレール）"
  }
  assert {
    condition     = aws_db_instance.main.storage_encrypted == true
    error_message = "保存するデータを暗号化する"
  }
  assert {
    condition     = aws_db_instance.main.storage_type == "gp2" && aws_db_instance.main.allocated_storage == 20
    error_message = "容量は gp2 の 20 GB（無料枠の範囲）"
  }
  assert {
    condition     = aws_db_instance.main.backup_retention_period == 0 && aws_db_instance.main.skip_final_snapshot == true && aws_db_instance.main.deletion_protection == false
    error_message = "練習で毎回消すので、自動バックアップ・最後のスナップショット・削除の保護を使わない（残ると課金される）"
  }
}

# I2 RDS のサブネットはプライベートだけ（インターネットへの道がない）
run "rds_in_private_subnets_only" {
  # サブネットの番号は作るまで決まらないので apply まで流す（偽のプロバイダなので AWS には作らない）
  command = apply

  assert {
    condition     = length(aws_db_subnet_group.main.subnet_ids) == 2
    error_message = "RDS のサブネットの組は、2か所の AZ のプライベートサブネット"
  }
  assert {
    condition     = alltrue([for s in aws_subnet.private : s.map_public_ip_on_launch == false])
    error_message = "プライベートサブネットで、公開の IP を自動で付けない"
  }
  assert {
    condition     = length(aws_subnet.private) == 2 && length(distinct([for s in aws_subnet.private : s.availability_zone])) == 2
    error_message = "プライベートサブネットは別々の AZ に2つ"
  }
}

# I3 セキュリティグループ：0.0.0.0/0 から受け付けない。db は 5432 番を app・admin_shell からだけ
run "security_groups" {
  command = apply # SG の番号は作るまで決まらない（偽のプロバイダ）

  assert {
    condition = alltrue([
      for r in [aws_vpc_security_group_ingress_rule.db_from_app, aws_vpc_security_group_ingress_rule.db_from_admin_shell] :
      r.from_port == 5432 && r.to_port == 5432 && r.ip_protocol == "tcp" && r.cidr_ipv4 == null && r.cidr_ipv6 == null
    ])
    error_message = "db の受け付けは 5432 番の TCP だけで、相手は SG（IP の範囲ではない）"
  }
  assert {
    condition = alltrue([
      for r in [aws_vpc_security_group_egress_rule.app_to_db, aws_vpc_security_group_egress_rule.admin_shell_to_db] :
      r.from_port == 5432 && r.to_port == 5432 && r.cidr_ipv4 == null
    ])
    error_message = "app・admin_shell から出られるのは db の 5432 番だけ"
  }
  assert {
    condition     = length(aws_db_instance.main.vpc_security_group_ids) == 1
    error_message = "RDS に付ける SG は db の1つだけ"
  }
}

# I5 パスワード：記録（state・plan）に残る password ではなく、書き込みだけの password_wo を使う
run "password_not_in_state" {
  command = plan

  assert {
    condition     = aws_db_instance.main.password == null && aws_db_instance.main.manage_master_user_password != true
    error_message = "password（記録に残る）と manage_master_user_password（Secrets Manager。有料）を使わない"
  }
  # value は AWS が返す値の欄で、偽のプロバイダでは作り物が入るので見ない。
  # value・password を書いていないことは tests/infra/guardrails.test.mjs がファイルで確かめ、
  # 記録に残らないことは本物の apply のあとに state で確かめる（docs/test-plans/SC3-18.md）
  assert {
    condition     = aws_ssm_parameter.db_password.type == "SecureString" && aws_ssm_parameter.db_password.tier == "Standard" && aws_ssm_parameter.db_password.value_wo_version == 1
    error_message = "パスワードは SSM の標準（無料）の SecureString に、書き込みだけの value_wo で置く"
  }
  assert {
    condition     = aws_db_instance.main.password_wo_version == 1
    error_message = "RDS のパスワードは書き込みだけの password_wo で渡す"
  }
}

# I6 すべてに札（消し残しを探すため）
run "tags" {
  command = plan

  # tags_all は AWS が返す値で、偽のプロバイダでは作り物になるので、プロバイダに渡す札の値を見る
  assert {
    condition     = local.default_tags == { Project = "ecu-sec-3tier", Phase = "classic", ManagedBy = "terraform" }
    error_message = "全部のリソースに Project・Phase・ManagedBy の札（providers.tf の default_tags）"
  }
}

# VPC の範囲は /16 だけ（レビュー2回目。ほかの大きさでは、サブネットの計算が壊れる）
run "vpc_cidr_must_be_16" {
  command = plan
  variables {
    vpc_cidr = "10.20.0.0/20"
  }
  expect_failures = [var.vpc_cidr]
}
