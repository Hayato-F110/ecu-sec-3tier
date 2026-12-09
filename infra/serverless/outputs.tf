# 作ったあとに見る値（SC3-22）。鍵は出さない（SSM の画面で見る）。

output "api_url" {
  description = "API Gateway の URL（M1〜M5 の確かめで使う）"
  value       = aws_apigatewayv2_stage.default.invoke_url
}

output "table_names" {
  description = "ダミーデータを写す先の表（backend/app/dynamo_copy.py）"
  value       = { main = aws_dynamodb_table.main.name, audit = aws_dynamodb_table.audit.name }
}
