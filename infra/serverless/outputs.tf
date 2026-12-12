# 作ったあとに見る値（SC3-22）。鍵は出さない（SSM の画面で見る）。

output "api_url" {
  description = "API Gateway の URL。直に呼ぶと 403 になる（CloudFront を通った印がないため。SC3-23）"
  value       = aws_apigatewayv2_stage.default.invoke_url
}

output "table_names" {
  description = "ダミーデータを写す先の表（backend/app/dynamo_copy.py）"
  value       = { main = aws_dynamodb_table.main.name, audit = aws_dynamodb_table.audit.name }
}

output "web_url" {
  description = "画面を開く住所（CloudFront）"
  value       = "https://${module.web_front.domain_name}"
}

output "web_bucket" {
  description = "画面のファイル（frontend/dist）を置く S3 のバケット（aws s3 sync の行き先）"
  value       = module.web_front.bucket
}
