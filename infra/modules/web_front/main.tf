# 画面と API の入口の部品（SC3-23）：S3（非公開）＋ CloudFront。従来型（infra/classic）とサーバーレス（infra/serverless）で使う。
# SC3-20 の infra/classic/cloudfront.tf をそのまま移し、違い（名前の前置き・API の行き先・HTTP か HTTPS か・Host を渡すか）を入力にした。
#
# オーナーのブラウザ ──HTTPS──▶ CloudFront ─┬─ /api/*  ──秘密のヘッダー──▶ API（従来型：ALB に HTTP、サーバーレス：API Gateway に HTTPS）
#                                            └─ それ以外 ──OAC（署名つき）──▶ S3（非公開）
#
# テスト：tests/web_front.tftest.hcl（M1〜M9）、tests/infra/functions.test.mjs（F1・F2）
# 資料：https://github.com/hashicorp/terraform-provider-aws/blob/main/website/docs/r/cloudfront_distribution.html.markdown

data "aws_caller_identity" "current" {}

locals {
  # allowed_cidr は「IP/32」の形（variables.tf で確かめ済み）。関数には IP だけを埋める
  owner_ip = split("/", var.allowed_cidr)[0]
}

# ---- S3（画面のファイル。非公開） ----

resource "aws_s3_bucket" "web" {
  bucket        = "${var.name_prefix}-web-${data.aws_caller_identity.current.account_id}" # S3 の名前は世界で1つなので、アカウントの番号を付ける
  force_destroy = true                                                                    # 画面のファイルが入ったままでも destroy で消す（消し残しを防ぐ）
}

# 公開を止める4つの設定（どれか1つでも外すと、公開の入口になる）
resource "aws_s3_bucket_public_access_block" "web" {
  bucket                  = aws_s3_bucket.web.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}

# 読めるのは、このディストリビューション（AWS:SourceArn）からの s3:GetObject だけ
# 出典：https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/private-content-restricting-access-to-s3.html
resource "aws_s3_bucket_policy" "web" {
  bucket = aws_s3_bucket.web.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Sid       = "AllowCloudFrontRead"
      Effect    = "Allow"
      Principal = { Service = "cloudfront.amazonaws.com" }
      Action    = "s3:GetObject"
      Resource  = "${aws_s3_bucket.web.arn}/*"
      Condition = { StringEquals = { "AWS:SourceArn" = aws_cloudfront_distribution.main.arn } }
    }]
  })

  # 公開を止める設定ができてからポリシーを置く（順番が逆だと、一瞬だけ設定のない状態になる）
  depends_on = [aws_s3_bucket_public_access_block.web]
}

# CloudFront が S3 に署名つきで読みに行くための設定（OAC）
resource "aws_cloudfront_origin_access_control" "web" {
  name                              = "${var.name_prefix}-web"
  origin_access_control_origin_type = "s3"
  signing_behavior                  = "always" # いつも署名する
  signing_protocol                  = "sigv4"
}

# ---- 受け付けの関数（D4・D5） ----

resource "aws_cloudfront_function" "api_viewer" {
  name    = "${var.name_prefix}-api-viewer"
  runtime = "cloudfront-js-2.0"
  comment = "Allow only the owner IP for /api/*"
  publish = true # 公開した版を使う（下書きの版は動かない）
  code    = templatefile("${path.module}/functions/api-viewer.js", { owner_ip = local.owner_ip })
}

resource "aws_cloudfront_function" "web_viewer" {
  name    = "${var.name_prefix}-web-viewer"
  runtime = "cloudfront-js-2.0"
  comment = "Allow only the owner IP and rewrite SPA paths to /index.html"
  publish = true
  code    = templatefile("${path.module}/functions/web-viewer.js", { owner_ip = local.owner_ip })
}

# ---- 守りのヘッダー（D8。frontend/nginx.conf と同じ3つ） ----

resource "aws_cloudfront_response_headers_policy" "security" {
  name    = "${var.name_prefix}-security-headers"
  comment = "Same security headers as frontend/nginx.conf"

  security_headers_config {
    content_security_policy {
      # nginx.conf の文字と完全に同じ（M5 で比べる）
      content_security_policy = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'"
      override                = true # API・S3 が返した値より、こちらを優先する
    }
    content_type_options {
      override = true # X-Content-Type-Options: nosniff
    }
    referrer_policy {
      referrer_policy = "no-referrer"
      override        = true
    }
  }
}

# ---- 管理された設定（AWS が中身を決める。公式の番号で指す） ----

# 名前で引く（data）と、terraform test の偽のプロバイダでは番号が空になり、取り違えをテストで見つけられない（SC3-86）
# 出典：https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/using-managed-cache-policies.html
#       https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/using-managed-origin-request-policies.html
locals {
  # 保存の設定
  cache_policy_ids = {
    "Managed-CachingOptimized" = "658327ea-f89d-4fab-a63d-7e88639e58f6" # 画面のファイル：拠点で保存する
    "Managed-CachingDisabled"  = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad" # API：保存しない（D6）
  }
  # API に渡すヘッダーの設定
  request_policy_ids = {
    "Managed-AllViewer"                 = "216adef6-5c7f-47e4-b989-5492eafa07d3" # 従来型：Host も渡す
    "Managed-AllViewerExceptHostHeader" = "b689b0a8-53d0-40ab-baf2-68738e2966ac" # サーバーレス：Host を渡すと API Gateway が断る
  }
}

# ---- API への秘密のヘッダー（D3。SC3-23 の Q1＝A） ----

# CloudFront が付け、API の手前（従来型は ALB、サーバーレスは API の中）が見る値。両方に同じ値が要るので、
# state に残る random_password で作る（state は Hook と .gitignore で守る秘密のファイル。表示には出さない：result は sensitive）
resource "random_password" "origin_secret" {
  length  = 48
  special = false                                   # 英数字だけ（ヘッダーの値に使えない文字を避ける）
  keepers = { version = var.origin_secret_version } # 番号が変わったときだけ、値を作り直す
}

# ---- ディストリビューション ----

resource "aws_cloudfront_distribution" "main" {
  enabled         = true
  is_ipv6_enabled = false # オーナーが IPv6 で来ると、関数が IPv4 と比べて 403 になるため
  comment         = var.comment
  price_class     = "PriceClass_200" # 日本の拠点を含む（料金は使った分だけで、無料枠の中）

  # 画面：S3（非公開）を OAC で読む
  origin {
    origin_id                = "web"
    domain_name              = aws_s3_bucket.web.bucket_regional_domain_name
    origin_access_control_id = aws_cloudfront_origin_access_control.web.id
  }

  # API：従来型は ALB（証明書がないので HTTP。D7）、サーバーレスは API Gateway（HTTPS）。秘密のヘッダーを付ける（D3）
  origin {
    origin_id   = "api"
    domain_name = var.api_domain

    custom_origin_config {
      http_port              = 80
      https_port             = 443
      origin_protocol_policy = var.api_protocol
      origin_ssl_protocols   = ["TLSv1.2"]
    }

    custom_header {
      name  = "X-Origin-Verify"
      value = random_password.origin_secret.result
    }
  }

  # 既定（画面）：保存する、読むだけ
  default_cache_behavior {
    target_origin_id           = "web"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD"]
    cached_methods             = ["GET", "HEAD"]
    cache_policy_id            = local.cache_policy_ids["Managed-CachingOptimized"]
    response_headers_policy_id = aws_cloudfront_response_headers_policy.security.id
    compress                   = true

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.web_viewer.arn
    }
  }

  # /api/*：保存しない（D6）、ヘッダーを渡す、メソッド7つ（POST がないとログインも保存もできない）
  ordered_cache_behavior {
    path_pattern               = "/api/*"
    target_origin_id           = "api"
    viewer_protocol_policy     = "redirect-to-https"
    allowed_methods            = ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"]
    cached_methods             = ["GET", "HEAD"]
    cache_policy_id            = local.cache_policy_ids["Managed-CachingDisabled"]
    origin_request_policy_id   = local.request_policy_ids[var.api_request_policy]
    response_headers_policy_id = aws_cloudfront_response_headers_policy.security.id

    function_association {
      event_type   = "viewer-request"
      function_arn = aws_cloudfront_function.api_viewer.arn
    }
  }

  # エラーの応答の差し替え（custom_error_response）は書かない：API の 404 が画面の 200 に化ける（D5）
  # アクセスの記録（logging_config）は書かない：記録が S3 に溜まり、消し残しになる（G1）

  restrictions {
    geo_restriction {
      restriction_type = "none" # 国での制限はしない（IP の制限は関数で行う）
    }
  }

  viewer_certificate {
    cloudfront_default_certificate = true # *.cloudfront.net の証明書（独自ドメインを買わない）
  }
}
