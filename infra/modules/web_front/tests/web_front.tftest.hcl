# 画面と API の入口（S3 ＋ CloudFront）の部品のテスト（SC3-23。docs/test-plans/SC3-23.md の M1〜M9）。
# 従来型（SC3-20 の T1〜T3・T6・T8）から移したものと、サーバーレスの入力（HTTPS・Host を渡さない）の確かめ。
# AWS にはつながない：偽のプロバイダ（mock_provider）で apply を作り、その中身を確かめる。
# 流し方：terraform -chdir=infra/modules/web_front test
# 書き方：https://developer.hashicorp.com/terraform/language/tests

mock_provider "aws" {
  mock_resource "aws_cloudfront_distribution" {
    defaults = {
      arn         = "arn:aws:cloudfront::123456789012:distribution/EDFDVBD6EXAMPLE"
      domain_name = "d111111abcdef8.cloudfront.net"
    }
  }
  mock_resource "aws_s3_bucket" {
    defaults = {
      arn                         = "arn:aws:s3:::ecu-sec-web-123456789012"
      bucket_regional_domain_name = "ecu-sec-web-123456789012.s3.ap-northeast-1.amazonaws.com"
    }
  }
  mock_data "aws_caller_identity" {
    defaults = {
      account_id = "123456789012"
    }
  }
}
mock_provider "random" {}

# 管理された設定の番号（658327ea… など）は、main.tf の値を使い回さずにここに直接書く（同じ所を見ると、写し間違いを見つけられない）。
# 出典（SC3-86。2026-12-13 に確かめた）：
#   https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/using-managed-cache-policies.html
#   https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/using-managed-origin-request-policies.html

# 2つの関数に違う ARN を与える（同じだと、行き先と関数の取り違えを M3 で見つけられない）
override_resource {
  target = aws_cloudfront_function.api_viewer
  values = { arn = "arn:aws:cloudfront::123456789012:function/ecu-sec-api-viewer" }
}
override_resource {
  target = aws_cloudfront_function.web_viewer
  values = { arn = "arn:aws:cloudfront::123456789012:function/ecu-sec-web-viewer" }
}

# 既定は従来型の入力（テストの中だけの値。IP は文書用の範囲 203.0.113.0/24。RFC 5737）
variables {
  name_prefix        = "ecu-sec"
  comment            = "ecu-sec-3tier classic"
  allowed_cidr       = "203.0.113.10/32"
  api_domain         = "ecu-sec-classic-123456789.ap-northeast-1.elb.amazonaws.com"
  api_protocol       = "http-only"
  api_request_policy = "Managed-AllViewer"
}

# M1 S3：非公開、空でなくても消せる、名前に前置きとアカウントの番号（T1 から移した）
run "s3_bucket" {
  command = apply

  assert {
    condition     = aws_s3_bucket.web.bucket == "ecu-sec-web-123456789012"
    error_message = "バケットの名前は <前置き>-web-<アカウントの番号>（S3 の名前は世界で1つ）"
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
  assert {
    condition     = output.bucket == aws_s3_bucket.web.bucket
    error_message = "出力 bucket は画面のバケットの名前"
  }
}

# M2 バケットポリシー：CloudFront のサービスだけ、このディストリビューションだけ、読むだけ（T2 から移した）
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

# M3 ディストリビューション：行き先は2つ。API は保存せず全部渡す。画面は OAC。エラーの差し替えなし（T3 から移した）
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
    condition     = length(aws_cloudfront_distribution.main.logging_config) == 0
    error_message = "アクセスの記録を S3 に置かない（消し残しになる。G1）"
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
      for o in aws_cloudfront_distribution.main.origin : o.domain_name == var.api_domain && one(o.custom_origin_config).origin_protocol_policy == "http-only" && one(o.custom_origin_config).http_port == 80
      if o.origin_id == "api"
    ])
    error_message = "従来型の API の行き先は ALB の 80 番（ALB に証明書がないので HTTP。D7）"
  }
  assert {
    condition = (
      one(aws_cloudfront_distribution.main.default_cache_behavior).target_origin_id == "web" &&
      one(aws_cloudfront_distribution.main.default_cache_behavior).viewer_protocol_policy == "redirect-to-https" &&
      one(aws_cloudfront_distribution.main.default_cache_behavior).cache_policy_id == "658327ea-f89d-4fab-a63d-7e88639e58f6" &&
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
      aws_cloudfront_distribution.main.ordered_cache_behavior[0].origin_request_policy_id == "216adef6-5c7f-47e4-b989-5492eafa07d3" &&
      toset(aws_cloudfront_distribution.main.ordered_cache_behavior[0].allowed_methods) == toset(["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"])
    )
    error_message = "/api/* は API 行き、HTTPS へ転送、保存しない（CachingDisabled）、Host も含めて全部のヘッダーを渡す（AllViewer）、メソッド7つ"
  }
  assert {
    condition     = output.api_origin.request_policy == "Managed-AllViewer"
    error_message = "出力 api_origin の設定の名前は、/api/* に実際に付けた番号から引く（呼ぶ側のテスト web_front_wiring が取り違えを見つけられる。SC3-86）"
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
  assert {
    condition     = output.distribution_arn == aws_cloudfront_distribution.main.arn && output.domain_name == aws_cloudfront_distribution.main.domain_name
    error_message = "出力はディストリビューションの ARN とドメイン名"
  }
  assert {
    condition = output.api_origin == {
      domain_name    = var.api_domain
      protocol       = "http-only"
      request_policy = "Managed-AllViewer"
    }
    error_message = "出力 api_origin は、ディストリビューションに実際に書いた API の行き先（呼ぶ側のつなぎの確かめに使う）"
  }
}

# M4 秘密のヘッダー：API の行き先にだけ付け、値は英数字 32 文字以上の乱数。出力の値と同じ（T5 の一部を移した）
run "origin_secret" {
  command = apply

  assert {
    condition = (
      [for o in aws_cloudfront_distribution.main.origin : one(o.custom_header).name if o.origin_id == "api"] == ["X-Origin-Verify"] &&
      [for o in aws_cloudfront_distribution.main.origin : one(o.custom_header).value if o.origin_id == "api"] == [random_password.origin_secret.result]
    )
    error_message = "API の行き先に X-Origin-Verify を付け、値は乱数"
  }
  assert {
    condition     = random_password.origin_secret.length >= 32 && random_password.origin_secret.special == false
    error_message = "秘密のヘッダーは英数字 32 文字以上"
  }
  assert {
    condition     = output.origin_secret == random_password.origin_secret.result
    error_message = "出力 origin_secret は、CloudFront が付ける値と同じ（ALB・API が確かめる値）"
  }
}

# M4b 番号を上げると、秘密のヘッダーの値が作り直される（番号が同じなら作り直されない）
run "origin_secret_version" {
  command = apply

  variables {
    origin_secret_version = 2
  }

  assert {
    condition     = random_password.origin_secret.keepers == tomap({ version = "2" }) && output.origin_secret_version == 2
    error_message = "origin_secret_version の値で、乱数を作り直す（keepers）。出力にも同じ番号を出す"
  }
}

# M5 守りのヘッダー：nginx.conf と同じ3つを、元の値を上書きして付ける（T6 から移した）
run "security_headers" {
  command = apply

  assert {
    condition = (
      one(one(aws_cloudfront_response_headers_policy.security.security_headers_config).content_security_policy).content_security_policy ==
      regex("Content-Security-Policy \"([^\"]+)\"", file("../../../frontend/nginx.conf"))[0]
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

# M6 関数のコードは、テンプレートにオーナーの IP を埋めたものと同じ（T8 から移した）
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

# M7 名前：前置きを付ける（従来型と同じアカウントで、サーバーレスの名前がぶつからないように）。従来型は前の名前のまま
run "names_classic" {
  command = apply

  assert {
    condition = (
      aws_cloudfront_origin_access_control.web.name == "ecu-sec-web" &&
      aws_cloudfront_function.api_viewer.name == "ecu-sec-api-viewer" &&
      aws_cloudfront_function.web_viewer.name == "ecu-sec-web-viewer" &&
      aws_cloudfront_response_headers_policy.security.name == "ecu-sec-security-headers" &&
      aws_cloudfront_distribution.main.comment == "ecu-sec-3tier classic"
    )
    error_message = "従来型の名前と説明の文は SC3-20 のまま（変えると作り直し・書き換えになる）"
  }
  assert {
    condition     = output.owner_ip == "203.0.113.10"
    error_message = "出力 owner_ip は allowed_cidr の IP（呼ぶ側のつなぎの確かめに使う）"
  }
}

# M8 サーバーレスの入力：API Gateway へ HTTPS の 443 番、Host を渡さない設定、名前は ecu-sec-sls
run "serverless_inputs" {
  command = apply

  variables {
    name_prefix        = "ecu-sec-sls"
    comment            = "ecu-sec-3tier serverless"
    api_domain         = "abc123def4.execute-api.ap-northeast-1.amazonaws.com"
    api_protocol       = "https-only"
    api_request_policy = "Managed-AllViewerExceptHostHeader"
  }

  assert {
    condition = alltrue([
      for o in aws_cloudfront_distribution.main.origin : o.domain_name == "abc123def4.execute-api.ap-northeast-1.amazonaws.com" && one(o.custom_origin_config).origin_protocol_policy == "https-only" && one(o.custom_origin_config).https_port == 443 && one(o.custom_origin_config).origin_ssl_protocols == toset(["TLSv1.2"])
      if o.origin_id == "api"
    ])
    error_message = "サーバーレスの API の行き先は API Gateway の 443 番（HTTPS。TLS 1.2）"
  }
  assert {
    condition = (
      output.api_origin.request_policy == "Managed-AllViewerExceptHostHeader" &&
      aws_cloudfront_distribution.main.ordered_cache_behavior[0].origin_request_policy_id == "b689b0a8-53d0-40ab-baf2-68738e2966ac"
    )
    error_message = "API Gateway には Host を渡さない（渡すと API Gateway が断る）"
  }
  assert {
    condition = (
      aws_s3_bucket.web.bucket == "ecu-sec-sls-web-123456789012" &&
      aws_cloudfront_function.api_viewer.name == "ecu-sec-sls-api-viewer" &&
      aws_cloudfront_function.web_viewer.name == "ecu-sec-sls-web-viewer" &&
      aws_cloudfront_origin_access_control.web.name == "ecu-sec-sls-web" &&
      aws_cloudfront_response_headers_policy.security.name == "ecu-sec-sls-security-headers"
    )
    error_message = "サーバーレスの名前は ecu-sec-sls の前置き（従来型とぶつからない）"
  }
  assert {
    condition     = length(aws_cloudfront_distribution.main.custom_error_response) == 0 && length(aws_cloudfront_distribution.main.logging_config) == 0
    error_message = "サーバーレスでも、エラーの差し替えとアクセスの記録を使わない"
  }
}

# M9 入力の検証：決めた値のほかは断る
run "allowed_cidr_rejects_wide" {
  command = plan
  variables {
    allowed_cidr = "0.0.0.0/0"
  }
  expect_failures = [var.allowed_cidr]
}

run "allowed_cidr_rejects_24" {
  command = plan
  variables {
    allowed_cidr = "203.0.113.0/24"
  }
  expect_failures = [var.allowed_cidr]
}

run "api_protocol_rejects_match_viewer" {
  command = plan
  variables {
    api_protocol = "match-viewer"
  }
  expect_failures = [var.api_protocol]
}

run "api_request_policy_rejects_others" {
  command = plan
  variables {
    api_request_policy = "Managed-CORS-S3Origin"
  }
  expect_failures = [var.api_request_policy]
}

run "name_prefix_rejects_upper" {
  command = plan
  variables {
    name_prefix = "ECU-sec"
  }
  expect_failures = [var.name_prefix]
}
