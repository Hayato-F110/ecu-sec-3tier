# 入口（SC3-22 の L6・L7）。API Gateway の HTTP API（REST API より安く、Lambda への受け渡しが簡単）。
# 今日（Day 16）は API Gateway の URL を直に使い、作業の間だけ置いて destroy する。
# IP の絞り込みは Day 17（SC3-23）で、CloudFront の関数で行う。

resource "aws_apigatewayv2_api" "api" {
  name          = "ecu-sec-api"
  protocol_type = "HTTP"
}

# Lambda へ渡す。形式 2.0（Mangum が読む形。backend/tests/test_lambda_handler.py）
resource "aws_apigatewayv2_integration" "api" {
  api_id                 = aws_apigatewayv2_api.api.id
  integration_type       = "AWS_PROXY"
  integration_uri        = aws_lambda_function.api.invoke_arn
  payload_format_version = "2.0"
}

# どの道（パス・メソッド）も同じ Lambda に渡す（道の振り分けは FastAPI が行う）
resource "aws_apigatewayv2_route" "default" {
  api_id    = aws_apigatewayv2_api.api.id
  route_key = "$default"
  target    = "integrations/${aws_apigatewayv2_integration.api.id}"
}

resource "aws_apigatewayv2_stage" "default" {
  api_id      = aws_apigatewayv2_api.api.id
  name        = "$default"
  auto_deploy = true # 道を変えたら、すぐに使えるようにする

  # 流量の上限。URL が知られても、呼ばれた分だけ Lambda・DynamoDB が動き続けないようにする。
  # 上限はおおよその目安で、超えた分が必ず断られるとは限らない（資料の「best-effort」）
  # 出典：https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-throttling.html
  default_route_settings {
    throttling_rate_limit  = 10 # 1秒あたり
    throttling_burst_limit = 20 # 瞬間
  }
}

# API Gateway が、この API からだけ Lambda を呼べるようにする
resource "aws_lambda_permission" "api" {
  statement_id  = "AllowHttpApi"
  action        = "lambda:InvokeFunction"
  function_name = aws_lambda_function.api.function_name
  principal     = "apigateway.amazonaws.com"
  source_arn    = "${aws_apigatewayv2_api.api.execution_arn}/*/*"
}
