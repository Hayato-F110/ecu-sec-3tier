# 作ったあとに見る値（SC3-18）。パスワードは出さない（SSM の画面で見る）。

output "db_address" {
  description = "RDS の接続先（VPC の中だけで引ける名前）"
  value       = aws_db_instance.main.address
}

output "db_port" {
  value = aws_db_instance.main.port
}

output "db_password_parameter" {
  description = "パスワードを置いた SSM のパラメータの名前"
  value       = aws_ssm_parameter.db_password.name
}

output "private_subnet_ids" {
  description = "CloudShell の VPC 環境を置くサブネット"
  value       = { for k, s in aws_subnet.private : k => s.id }
}

output "admin_shell_security_group_id" {
  description = "CloudShell の VPC 環境に付ける SG"
  value       = aws_security_group.admin_shell.id
}

output "vpc_id" {
  value = aws_vpc.main.id
}

# ---- SC3-19 ----

output "alb_dns_name" {
  description = "ALB の名前。SC3-20 から、ALB は CloudFront からだけ届く（PC から直接は開けない）。死活確認は https://<cloudfront_domain_name>/api/health で見る"
  value       = aws_lb.main.dns_name
}

output "app_instance_id" {
  description = "API の EC2。Session Manager で入るときに使う（aws ssm start-session --target <この値>）"
  value       = aws_instance.app.id
}

output "jwt_secret_parameter" {
  description = "JWT の鍵を置いた SSM のパラメータの名前"
  value       = aws_ssm_parameter.jwt_secret.name
}

# ---- SC3-20 ----

output "cloudfront_domain_name" {
  description = "画面を開く住所（https://<この値>/）"
  value       = aws_cloudfront_distribution.main.domain_name
}

output "web_bucket" {
  description = "画面のファイル（frontend/dist）を置く S3 のバケット（aws s3 sync の行き先）"
  value       = aws_s3_bucket.web.bucket
}

output "seed_password_parameter" {
  description = "画面のログインのパスワードを置いた SSM のパラメータの名前（値は SSM の画面で見る）"
  value       = aws_ssm_parameter.seed_password.name
}
