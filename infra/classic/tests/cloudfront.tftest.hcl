# ALB を CloudFront からだけにする決まりと、画面と API の入口の部品（infra/modules/web_front）へのつなぎのテスト（SC3-20・23）。
# S3・ディストリビューション・守りのヘッダー・関数の中身（T1〜T3・T6・T8）は、SC3-23 で部品のテスト（M1〜M6）へ移した。
# AWS にはつながない：偽のプロバイダ（mock_provider）で apply を作り、その中身を確かめる。
# 流し方：terraform -chdir=infra/classic test
# 書き方：https://developer.hashicorp.com/terraform/language/tests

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
  mock_resource "aws_cloudfront_distribution" {
    defaults = {
      arn         = "arn:aws:cloudfront::123456789012:distribution/EDFDVBD6EXAMPLE"
      domain_name = "d111111abcdef8.cloudfront.net"
    }
  }
  mock_data "aws_caller_identity" {
    defaults = {
      account_id = "123456789012"
    }
  }
  mock_data "aws_ec2_managed_prefix_list" {
    defaults = {
      id = "pl-58a04531"
    }
  }
}
mock_provider "random" {}

variables {
  # テストの中だけの値（文書用の IP の範囲 203.0.113.0/24。RFC 5737）
  allowed_cidr   = "203.0.113.10/32"
  app_git_ref    = "0123456789abcdef0123456789abcdef01234567"
  app_repository = "https://github.com/example/ecu-sec-3tier.git"
}

# T4 ALB の SG：受け付けは CloudFront の出口の一覧の 80 番だけ（オーナーの IP・0.0.0.0/0 を書かない）
run "alb_only_from_cloudfront" {
  command = apply

  assert {
    condition     = data.aws_ec2_managed_prefix_list.cloudfront.name == "com.amazonaws.global.cloudfront.origin-facing"
    error_message = "AWS が管理する CloudFront の出口の一覧を名前で引く"
  }
  assert {
    condition = (
      aws_vpc_security_group_ingress_rule.alb_from_cloudfront.security_group_id == aws_security_group.alb.id &&
      aws_vpc_security_group_ingress_rule.alb_from_cloudfront.prefix_list_id == data.aws_ec2_managed_prefix_list.cloudfront.id &&
      aws_vpc_security_group_ingress_rule.alb_from_cloudfront.cidr_ipv4 == null &&
      aws_vpc_security_group_ingress_rule.alb_from_cloudfront.cidr_ipv6 == null &&
      aws_vpc_security_group_ingress_rule.alb_from_cloudfront.from_port == 80 &&
      aws_vpc_security_group_ingress_rule.alb_from_cloudfront.to_port == 80 &&
      aws_vpc_security_group_ingress_rule.alb_from_cloudfront.ip_protocol == "tcp"
    )
    error_message = "ALB は CloudFront の出口の一覧から、80 番だけを受け付ける"
  }
}

# T5 ALB：秘密のヘッダーがない要求は 403。CloudFront が付ける値と ALB が見る値は同じ
run "alb_secret_header" {
  command = apply

  assert {
    condition = (
      one(aws_lb_listener.http.default_action).type == "fixed-response" &&
      one(one(aws_lb_listener.http.default_action).fixed_response).status_code == "403"
    )
    error_message = "ALB の既定の応答は 403（ヘッダーのない要求を EC2 に送らない）"
  }
  assert {
    condition = (
      aws_lb_listener_rule.from_cloudfront.listener_arn == aws_lb_listener.http.arn &&
      one(aws_lb_listener_rule.from_cloudfront.action).type == "forward" &&
      one(aws_lb_listener_rule.from_cloudfront.action).target_group_arn == aws_lb_target_group.app.arn &&
      one(one(aws_lb_listener_rule.from_cloudfront.condition).http_header).http_header_name == "X-Origin-Verify"
    )
    error_message = "ヘッダー X-Origin-Verify の規則に当たったものだけを EC2 に送る"
  }
  assert {
    # CloudFront が付ける値・名前・長さは部品のテスト（infra/modules/web_front/tests の M4）で確かめる
    condition     = one(one(aws_lb_listener_rule.from_cloudfront.condition).http_header).values == toset([module.web_front.origin_secret])
    error_message = "ALB が見る値は、部品（CloudFront）が付ける値と同じ乱数"
  }
}

# T7 画面のログインのパスワード：SSM（標準・暗号化）に置き、EC2 が読めるのは3つの値だけ
run "seed_password" {
  command = apply

  assert {
    condition = (
      aws_ssm_parameter.seed_password.type == "SecureString" &&
      aws_ssm_parameter.seed_password.tier == "Standard" &&
      aws_ssm_parameter.seed_password.name == "/ecu-sec/classic/api/seed-user-password"
    )
    error_message = "画面のログインのパスワードは SSM の標準（無料）に暗号化して置く"
  }
  assert {
    condition = jsondecode(aws_iam_role_policy.read_parameters.policy).Statement == [{
      Effect   = "Allow"
      Action   = ["ssm:GetParameter"]
      Resource = [aws_ssm_parameter.db_password.arn, aws_ssm_parameter.app_db_password.arn, aws_ssm_parameter.jwt_secret.arn, aws_ssm_parameter.seed_password.arn]
    }]
    error_message = "EC2 が読めるのは、DB の持ち主のパスワード・API 用のパスワード（SC3-27）・JWT の鍵・画面のパスワードの4つだけ"
  }
}

# T7b 画面のパスワードも、ほかの2つと同じく番号を上げれば作り直せる（レビュー2回目。番号が 1 の固定だと作り直せない）
run "seed_password_version" {
  command = apply

  variables {
    seed_password_version = 2
  }

  assert {
    condition     = aws_ssm_parameter.seed_password.value_wo_version == 2
    error_message = "seed_password_version の値を、書き込みだけの値の番号に使う"
  }
}

# W1 部品へのつなぎ（SC3-23）：API の行き先は ALB の 80 番（HTTP。ALB に証明書がない）、Host も渡す、名前は ecu-sec
run "web_front_wiring" {
  command = apply

  assert {
    condition = module.web_front.api_origin == {
      domain_name    = aws_lb.main.dns_name
      protocol       = "http-only"
      request_policy = "Managed-AllViewer"
    }
    error_message = "従来型の API の行き先は ALB（HTTP）で、Host も渡す（AllViewer）"
  }
  assert {
    condition     = module.web_front.owner_ip == "203.0.113.10"
    error_message = "受け付けの関数に埋める IP は、従来型の allowed_cidr（レビュー1回目の1。決め打ちの IP を渡さない）"
  }
  assert {
    condition     = module.web_front.bucket == "ecu-sec-web-123456789012"
    error_message = "画面のバケットの名前は SC3-20 のまま（ecu-sec の前置き）"
  }
  assert {
    condition     = output.cloudfront_domain_name == module.web_front.domain_name && output.web_bucket == module.web_front.bucket
    error_message = "従来型の出力は部品の出力から読む"
  }
}
