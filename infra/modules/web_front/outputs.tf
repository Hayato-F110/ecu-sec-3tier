# 部品の出力（SC3-23）

output "distribution_arn" {
  description = "ディストリビューションの ARN"
  value       = aws_cloudfront_distribution.main.arn
}

output "domain_name" {
  description = "画面を開く住所（https://<この値>/）"
  value       = aws_cloudfront_distribution.main.domain_name
}

output "bucket" {
  description = "画面のファイル（frontend/dist）を置く S3 のバケット（aws s3 sync の行き先）"
  value       = aws_s3_bucket.web.bucket
}

output "origin_secret" {
  description = "CloudFront が API に付ける秘密のヘッダー（X-Origin-Verify）の値。従来型は ALB、サーバーレスは API が確かめる"
  value       = random_password.origin_secret.result
  sensitive   = true
}

output "api_origin" {
  description = "ディストリビューションに実際に書いた API の行き先（呼ぶ側のテストで、つなぎを確かめる）"
  # origin の一覧は秘密のヘッダーの値を含むので、全体が秘密の印つきになる。取り出すのは名前・方式・設定の名前だけで
  # 秘密の値を含まないため、印を外す（ヘッダーの値は出力 origin_secret だけで、sensitive のまま渡す）
  value = nonsensitive(one([
    for o in aws_cloudfront_distribution.main.origin : {
      domain_name    = o.domain_name
      protocol       = one(o.custom_origin_config).origin_protocol_policy
      request_policy = data.aws_cloudfront_origin_request_policy.api.name
    } if o.origin_id == "api"
  ]))
}
