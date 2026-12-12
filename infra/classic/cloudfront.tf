# 画面を S3 ＋ CloudFront で配る（SC3-20。docs/test-plans/SC3-20.md の D1〜D9）。
# SC3-23 で中身を共通の部品（infra/modules/web_front）に移した。サーバーレス（infra/serverless/web.tf）も同じ部品を使う。
#
# オーナーのブラウザ ──HTTPS──▶ CloudFront ─┬─ /api/*  ──HTTP＋秘密のヘッダー──▶ ALB ──▶ EC2
#                                            └─ それ以外 ──OAC（署名つき）──▶ S3（非公開）
#
# テスト：infra/modules/web_front/tests（M1〜M9）、infra/classic/tests/cloudfront.tftest.hcl（T4・T5・T7・W1）

module "web_front" {
  source = "../modules/web_front"

  name_prefix        = "ecu-sec"               # SC3-20 の名前のまま（変えると作り直しになる）
  comment            = "ecu-sec-3tier classic" # SC3-20 の説明の文のまま（変えると書き換えと配り直しになる）
  allowed_cidr       = var.allowed_cidr
  api_domain         = aws_lb.main.dns_name
  api_protocol       = "http-only"         # ALB に証明書がない（D7）
  api_request_policy = "Managed-AllViewer" # ALB には Host も渡してよい
}

# 前の名前（SC3-20 では根に置いていた）から部品の中へ移す。書かないと、次の apply で消して作り直しになる
# 出典：https://developer.hashicorp.com/terraform/language/modules/develop/refactoring
moved {
  from = aws_s3_bucket.web
  to   = module.web_front.aws_s3_bucket.web
}
moved {
  from = aws_s3_bucket_public_access_block.web
  to   = module.web_front.aws_s3_bucket_public_access_block.web
}
moved {
  from = aws_s3_bucket_policy.web
  to   = module.web_front.aws_s3_bucket_policy.web
}
moved {
  from = aws_cloudfront_origin_access_control.web
  to   = module.web_front.aws_cloudfront_origin_access_control.web
}
moved {
  from = aws_cloudfront_function.api_viewer
  to   = module.web_front.aws_cloudfront_function.api_viewer
}
moved {
  from = aws_cloudfront_function.web_viewer
  to   = module.web_front.aws_cloudfront_function.web_viewer
}
moved {
  from = aws_cloudfront_response_headers_policy.security
  to   = module.web_front.aws_cloudfront_response_headers_policy.security
}
moved {
  from = random_password.origin_secret
  to   = module.web_front.random_password.origin_secret
}
moved {
  from = aws_cloudfront_distribution.main
  to   = module.web_front.aws_cloudfront_distribution.main
}
