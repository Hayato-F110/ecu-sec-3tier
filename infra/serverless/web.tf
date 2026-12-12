# 画面と API の入口（SC3-23）：S3（非公開）＋ CloudFront。中身は従来型と共通の部品（infra/modules/web_front）。
# 違いは、API の行き先（API Gateway。HTTPS）と、Host を渡さないことだけ。
#
# API Gateway の住所は、だれからでも届く（ALB のように SG で絞れない）。直に呼ばれると CloudFront の関数の IP の絞り込みを
# 通らないので、CloudFront が付ける印（X-Origin-Verify）を API が確かめ、なければ 403 にする（backend/app/origin_verify.py）。

module "web_front" {
  source = "../modules/web_front"

  name_prefix           = "ecu-sec-sls" # 従来型（ecu-sec）と同じアカウントでぶつからない名前
  comment               = "ecu-sec-3tier serverless"
  allowed_cidr          = var.allowed_cidr
  api_domain            = trimprefix(aws_apigatewayv2_api.api.api_endpoint, "https://") # 名前だけを渡す
  api_protocol          = "https-only"                                                  # API Gateway は HTTPS だけを受け付ける
  origin_secret_version = var.origin_verify_version                                     # 1つの番号で、CloudFront・SSM・Lambda の3つを一緒に変える
  api_request_policy    = "Managed-AllViewerExceptHostHeader"                           # Host を渡すと API Gateway が断る
}
