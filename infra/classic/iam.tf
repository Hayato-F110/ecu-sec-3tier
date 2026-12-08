# EC2 の役割（SC3-19）。EC2 の中で動く手順が、鍵をファイルに置かずに AWS を呼ぶための身分。
# 車載に例えると：ECU に焼き込む鍵ではなく、起動のたびに配られる短い期限の証明書。

resource "aws_iam_role" "app" {
  name = "ecu-sec-classic-app"

  # この役割を使えるのは EC2 だけ
  assume_role_policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect    = "Allow"
      Action    = "sts:AssumeRole"
      Principal = { Service = "ec2.amazonaws.com" }
    }]
  })
}

# Session Manager（SSH の代わりに、AWS を通して EC2 に入る仕組み）に要る管理ポリシー
# 出典：https://docs.aws.amazon.com/systems-manager/latest/userguide/session-manager-getting-started-instance-profile.html
resource "aws_iam_role_policy_attachment" "ssm_core" {
  role       = aws_iam_role.app.name
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}

# 起動の手順が読む3つのパラメータ（DB の持ち主のパスワード・API 用のパスワード（SC3-27 の A2）・JWT の鍵）と、
# Run Command で画面のパスワードを入れるときに読む1つ（SC3-20 の M1）の、4つだけを読める。
# 復号（kms:Decrypt）は書かない：AWS が管理する鍵（aws/ssm）は、同じアカウントの全員に復号を許している
# 出典：https://docs.aws.amazon.com/systems-manager/latest/userguide/sysman-paramstore-access.html
resource "aws_iam_role_policy" "read_parameters" {
  name = "read-app-parameters"
  role = aws_iam_role.app.id

  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["ssm:GetParameter"]
      Resource = [aws_ssm_parameter.db_password.arn, aws_ssm_parameter.app_db_password.arn, aws_ssm_parameter.jwt_secret.arn, aws_ssm_parameter.seed_password.arn]
    }]
  })
}

# EC2 に役割を渡す入れ物
resource "aws_iam_instance_profile" "app" {
  name = "ecu-sec-classic-app"
  role = aws_iam_role.app.name
}
