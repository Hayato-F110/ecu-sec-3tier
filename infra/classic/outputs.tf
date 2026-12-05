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
  description = "ALB の名前。オーナーの PC から http://<この名前>/api/health を開く"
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
