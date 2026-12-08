# API のコンテナを動かす EC2（SC3-19）。
# パブリックサブネットに置き、公開の IPv4 を付ける（外への 443 番のため。D1）。
# 受け付けは SG で ALB からの 8000 番だけ。22 番は開けず、入るのは Session Manager。

# Amazon Linux 2023 の最新の AMI（OS の型紙）の番号。AWS が公開しているパラメータから読む
# 出典：https://docs.aws.amazon.com/linux/al2023/ug/ec2.html
data "aws_ssm_parameter" "al2023" {
  name = "/aws/service/ami-amazon-linux-latest/al2023-ami-kernel-default-x86_64"
}

locals {
  # API 用の DB ユーザーの名前（SC3-27 の A4）。変数にしない：持ち主（rds.tf の username）と同じ名前に
  # されると app.db_roles が止まるので、違う名前で固定する（tests の T9 で確かめる）
  app_db_user = "ecu_sec_api"

  # 起動の手順（tests の T7 でも、この値を確かめる）
  user_data = templatefile("${path.module}/user_data.sh.tftpl", {
    region                    = var.region
    repository                = var.app_repository
    git_ref                   = var.app_git_ref
    db_password_parameter     = aws_ssm_parameter.db_password.name
    app_db_password_parameter = aws_ssm_parameter.app_db_password.name
    jwt_parameter             = aws_ssm_parameter.jwt_secret.name
    db_host                   = aws_db_instance.main.address
    db_name                   = aws_db_instance.main.db_name
    db_user                   = aws_db_instance.main.username # 持ち主（表の準備のコンテナだけが使う。SC3-27）
    app_db_user               = local.app_db_user             # API 用（API のコンテナが使う。SC3-27 の A4）
    # 中継のヘッダーを信じる相手：ALB の置き場所（パブリックサブネットの2つの範囲。D7）
    forwarded_allow_ips = join(",", [for s in aws_subnet.public : s.cidr_block])
  })
}

resource "aws_instance" "app" {
  # AMI の番号は秘密ではないので、記録に平文で残る insecure_value を使う（value は sensitive 扱い）
  ami           = data.aws_ssm_parameter.al2023.insecure_value
  instance_type = var.instance_type # micro・small だけ（variables.tf で確かめる）

  subnet_id                   = aws_subnet.public["a"].id
  associate_public_ip_address = true # 外への 443 番（Session Manager・Docker・GitHub）のため
  vpc_security_group_ids      = [aws_security_group.app.id]
  iam_instance_profile        = aws_iam_instance_profile.app.name
  # key_name（SSH の鍵の組）は書かない

  metadata_options {
    http_tokens                 = "required" # IMDSv2（トークンが要る形）だけ
    http_endpoint               = "enabled"
    http_put_response_hop_limit = 1 # コンテナの中からは EC2 の身分を取れない
  }

  # CPU を使い切ったら遅くする（t3 の既定 unlimited は、超過分が課金される。費用の確認担当の指摘）
  credit_specification {
    cpu_credits = "standard"
  }

  root_block_device {
    encrypted   = true # 既定は false
    volume_type = "gp3"
    volume_size = 30 # GB。AMI の既定より大きく、コンテナを作る余裕を持たせる
  }

  user_data                   = local.user_data
  user_data_replace_on_change = true # 起動の手順は最初の起動でだけ動くので、変えたら作り直す

  tags = { Name = "ecu-sec-classic-app" }

  # RDS と3つの鍵（持ち主・API 用のパスワード、JWT の鍵）ができてから起動する（起動の手順で接続先を使い、鍵を SSM から読む）
  depends_on = [aws_db_instance.main, aws_ssm_parameter.db_password, aws_ssm_parameter.app_db_password, aws_ssm_parameter.jwt_secret]

  lifecycle {
    # 秘密の値は最初の起動でだけ読むので、鍵か RDS が変わったら作り直す（レビュー1回目（PR 2））
    # 画面のパスワード（SC3-20）も、EC2 が読める値なので条件に入れる（tests/infra の決まり）。
    # 作り直しても起動の手順はパスワードを入れ直さないので、値が変わったら Run Command（M1）を流し直す
    replace_triggered_by = [aws_db_instance.main.id, aws_ssm_parameter.db_password, aws_ssm_parameter.app_db_password, aws_ssm_parameter.jwt_secret, aws_ssm_parameter.seed_password]
    # AWS が新しい AMI を出すたびに作り直さない（作ったときの AMI のまま。レビュー1回目（PR 2））
    ignore_changes = [ami]
  }
}
