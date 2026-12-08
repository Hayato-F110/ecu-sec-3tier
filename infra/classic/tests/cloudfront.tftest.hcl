# S3 ＋ CloudFront と、ALB を CloudFront からだけにする決まりのテスト（SC3-20。docs/test-plans/SC3-20.md の T1〜T8）。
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

# 2つの関数に違う ARN を与える（同じだと、行き先と関数の取り違えを T3 で見つけられない）
override_resource {
  target = aws_cloudfront_function.api_viewer
  values = { arn = "arn:aws:cloudfront::123456789012:function/ecu-sec-api-viewer" }
}
override_resource {
  target = aws_cloudfront_function.web_viewer
  values = { arn = "arn:aws:cloudfront::123456789012:function/ecu-sec-web-viewer" }
}

variables {
  # テストの中だけの値（文書用の IP の範囲 203.0.113.0/24。RFC 5737）
  allowed_cidr   = "203.0.113.10/32"
  app_git_ref    = "0123456789abcdef0123456789abcdef01234567"
  app_repository = "https://github.com/example/ecu-sec-3tier.git"
}

# T1 S3：非公開、空でなくても消せる、名前にアカウントの番号、バージョニングを作らない
run "s3_bucket" {
  command = apply

  assert {
    condition     = aws_s3_bucket.web.bucket == "ecu-sec-web-123456789012"
    error_message = "バケットの名前は ecu-sec-web-<アカウントの番号>（S3 の名前は世界で1つ）"
  }
  assert {
    condition     = aws_s3_bucket.web.force_destroy == true
    error_message = "画面のファイルが入ったままでも destroy で消せる（force_destroy）"
  }
  assert {
    condition = (
      aws_s3_bucket_public_access_block.web.bucket == aws_s3_bucket.web.id &&
      aws_s3_bucket_public_access_block.web.block_public_acls == true &&
      aws_s3_bucket_public_access_block.web.block_public_policy == true &&
      aws_s3_bucket_public_access_block.web.ignore_public_acls == true &&
      aws_s3_bucket_public_access_block.web.restrict_public_buckets == true
    )
    error_message = "公開を止める4つの設定をすべて true にする"
  }
}

# T2 バケットポリシー：CloudFront のサービスだけ、このディストリビューションだけ、読むだけ
run "s3_bucket_policy" {
  command = apply

  assert {
    condition     = aws_s3_bucket_policy.web.bucket == aws_s3_bucket.web.id
    error_message = "ポリシーは画面のバケットに付ける"
  }
  assert {
    condition = jsondecode(aws_s3_bucket_policy.web.policy).Statement == [{
      Sid       = "AllowCloudFrontRead"
      Effect    = "Allow"
      Principal = { Service = "cloudfront.amazonaws.com" }
      Action    = "s3:GetObject"
      Resource  = "${aws_s3_bucket.web.arn}/*"
      Condition = { StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.main.arn } }
    }]
    error_message = "許すのは、このディストリビューション（AWS:SourceArn）からの s3:GetObject だけ"
  }
  assert {
    condition = (
      aws_cloudfront_origin_access_control.web.origin_access_control_origin_type == "s3" &&
      aws_cloudfront_origin_access_control.web.signing_behavior == "always" &&
      aws_cloudfront_origin_access_control.web.signing_protocol == "sigv4"
    )
    error_message = "OAC は S3 向けに、いつも sigv4 で署名する"
  }
}

# T3 ディストリビューション：行き先は2つ。API は保存せず全部渡す。画面は OAC。エラーの差し替えなし
run "distribution" {
  command = apply

  assert {
    condition     = aws_cloudfront_distribution.main.enabled == true && aws_cloudfront_distribution.main.is_ipv6_enabled == false
    error_message = "IPv6 は受けない（オーナーが IPv6 で来ると、関数で 403 になるため）"
  }
  assert {
    condition     = length(aws_cloudfront_distribution.main.custom_error_response) == 0
    error_message = "エラーの応答の差し替えを使わない（API の 404 が画面のファイルの 200 に化ける。D5）"
  }
  assert {
    condition     = one(aws_cloudfront_distribution.main.viewer_certificate).cloudfront_default_certificate == true
    error_message = "*.cloudfront.net の証明書を使う（独自ドメインを買わない）"
  }
  assert {
    condition     = toset([for o in aws_cloudfront_distribution.main.origin : o.origin_id]) == toset(["web", "api"])
    error_message = "行き先は画面（web）と API（api）の2つ"
  }
  assert {
    condition = alltrue([
      for o in aws_cloudfront_distribution.main.origin : o.domain_name == aws_s3_bucket.web.bucket_regional_domain_name && o.origin_access_control_id == aws_cloudfront_origin_access_control.web.id && length(o.custom_header) == 0
      if o.origin_id == "web"
    ])
    error_message = "画面の行き先は S3（リージョンの住所）で、OAC を使う。秘密のヘッダーは S3 に送らない"
  }
  assert {
    condition = alltrue([
      for o in aws_cloudfront_distribution.main.origin : o.domain_name == aws_lb.main.dns_name && one(o.custom_origin_config).origin_protocol_policy == "http-only" && one(o.custom_origin_config).http_port == 80
      if o.origin_id == "api"
    ])
    error_message = "API の行き先は ALB の 80 番（ALB に証明書がないので HTTP。D7）"
  }
  assert {
    condition = (
      one(aws_cloudfront_distribution.main.default_cache_behavior).target_origin_id == "web" &&
      one(aws_cloudfront_distribution.main.default_cache_behavior).viewer_protocol_policy == "redirect-to-https" &&
      one(aws_cloudfront_distribution.main.default_cache_behavior).cache_policy_id == data.aws_cloudfront_cache_policy.optimized.id &&
      toset(one(aws_cloudfront_distribution.main.default_cache_behavior).allowed_methods) == toset(["GET", "HEAD"])
    )
    error_message = "既定（画面）は S3 行き、HTTPS へ転送、CachingOptimized、読むだけ"
  }
  assert {
    condition = (
      length(aws_cloudfront_distribution.main.ordered_cache_behavior) == 1 &&
      aws_cloudfront_distribution.main.ordered_cache_behavior[0].path_pattern == "/api/*" &&
      aws_cloudfront_distribution.main.ordered_cache_behavior[0].target_origin_id == "api" &&
      aws_cloudfront_distribution.main.ordered_cache_behavior[0].viewer_protocol_policy == "redirect-to-https" &&
      aws_cloudfront_distribution.main.ordered_cache_behavior[0].cache_policy_id == "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" &&
      aws_cloudfront_distribution.main.ordered_cache_behavior[0].origin_request_policy_id == data.aws_cloudfront_origin_request_policy.all_viewer.id &&
      toset(aws_cloudfront_distribution.main.ordered_cache_behavior[0].allowed_methods) == toset(["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"])
    )
    error_message = "/api/* は ALB 行き、HTTPS へ転送、保存しない（CachingDisabled）、ヘッダーを全部渡す（AllViewer）、メソッド7つ"
  }
  assert {
    condition     = data.aws_cloudfront_cache_policy.optimized.name == "Managed-CachingOptimized" && data.aws_cloudfront_origin_request_policy.all_viewer.name == "Managed-AllViewer"
    error_message = "管理された設定を名前で引く"
  }
  assert {
    condition = (
      one(one(aws_cloudfront_distribution.main.default_cache_behavior).function_association).event_type == "viewer-request" &&
      one(one(aws_cloudfront_distribution.main.default_cache_behavior).function_association).function_arn == aws_cloudfront_function.web_viewer.arn &&
      one(aws_cloudfront_distribution.main.ordered_cache_behavior[0].function_association).event_type == "viewer-request" &&
      one(aws_cloudfront_distribution.main.ordered_cache_behavior[0].function_association).function_arn == aws_cloudfront_function.api_viewer.arn
    )
    error_message = "2つの行き先の両方に、受け付けの関数を付ける（付け忘れた行き先はだれでも通る。D4）"
  }
  assert {
    condition = (
      one(aws_cloudfront_distribution.main.default_cache_behavior).response_headers_policy_id == aws_cloudfront_response_headers_policy.security.id &&
      aws_cloudfront_distribution.main.ordered_cache_behavior[0].response_headers_policy_id == aws_cloudfront_response_headers_policy.security.id
    )
    error_message = "2つの行き先の両方の応答に、守りのヘッダーを付ける"
  }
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
    condition = (
      one(one(aws_lb_listener_rule.from_cloudfront.condition).http_header).values == toset([random_password.origin_secret.result]) &&
      [for o in aws_cloudfront_distribution.main.origin : one(o.custom_header).value if o.origin_id == "api"] == [random_password.origin_secret.result] &&
      [for o in aws_cloudfront_distribution.main.origin : one(o.custom_header).name if o.origin_id == "api"] == ["X-Origin-Verify"]
    )
    error_message = "CloudFront が付ける値と ALB が見る値は、同じ乱数"
  }
  assert {
    condition     = random_password.origin_secret.length >= 32 && random_password.origin_secret.special == false
    error_message = "秘密のヘッダーは英数字 32 文字以上"
  }
}

# T6 守りのヘッダー：nginx.conf と同じ3つを、元の値を上書きして付ける
run "security_headers" {
  command = apply

  assert {
    condition = (
      one(one(aws_cloudfront_response_headers_policy.security.security_headers_config).content_security_policy).content_security_policy ==
      regex("Content-Security-Policy \"([^\"]+)\"", file("../../frontend/nginx.conf"))[0]
    )
    error_message = "CSP の文字は nginx.conf と完全に同じ"
  }
  assert {
    condition = (
      one(one(aws_cloudfront_response_headers_policy.security.security_headers_config).content_security_policy).override == true &&
      one(one(aws_cloudfront_response_headers_policy.security.security_headers_config).content_type_options).override == true &&
      one(one(aws_cloudfront_response_headers_policy.security.security_headers_config).referrer_policy).override == true &&
      one(one(aws_cloudfront_response_headers_policy.security.security_headers_config).referrer_policy).referrer_policy == "no-referrer"
    )
    error_message = "nosniff・no-referrer を付け、3つとも元の値を上書きする"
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

# T8 関数のコードは、テンプレートにオーナーの IP を埋めたものと同じ（F1・F2 で確かめたものを配る）
run "functions_from_templates" {
  command = apply

  assert {
    condition = (
      aws_cloudfront_function.api_viewer.code == templatefile("functions/api-viewer.js", { owner_ip = "203.0.113.10" }) &&
      aws_cloudfront_function.web_viewer.code == templatefile("functions/web-viewer.js", { owner_ip = "203.0.113.10" })
    )
    error_message = "関数のコードは functions/*.js に allowed_cidr の IP を埋めたもの"
  }
  assert {
    condition = (
      aws_cloudfront_function.api_viewer.runtime == "cloudfront-js-2.0" &&
      aws_cloudfront_function.web_viewer.runtime == "cloudfront-js-2.0" &&
      aws_cloudfront_function.api_viewer.publish == true &&
      aws_cloudfront_function.web_viewer.publish == true
    )
    error_message = "関数は cloudfront-js-2.0 で、公開した版を使う"
  }
}
