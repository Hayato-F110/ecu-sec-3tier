# ALB・EC2・IAM・パブリックサブネットの決まりのテスト（SC3-19。docs/test-plans/SC3-19.md の T1〜T8）。
# AWS にはつながない：偽のプロバイダ（mock_provider）で plan・apply を作り、その中身を確かめる。
# 番号（SG・サブネット・ARN）は作るまで決まらないので、相手を比べるテストは apply で流す（C3）。
# 流し方：terraform -chdir=infra/classic test
# 書き方：https://developer.hashicorp.com/terraform/language/tests

# 偽のプロバイダが作る番号は、ARN の形の確かめ（ALB・ターゲットグループ）を通らないので、見本の ARN を与える
mock_provider "aws" {
  mock_resource "aws_lb" {
    defaults = {
      arn = "arn:aws:elasticloadbalancing:ap-northeast-1:123456789012:loadbalancer/app/ecu-sec-classic/0123456789abcdef"
    }
  }
  mock_resource "aws_lb_target_group" {
    defaults = {
      arn = "arn:aws:elasticloadbalancing:ap-northeast-1:123456789012:targetgroup/ecu-sec-classic-app/0123456789abcdef"
    }
  }
  mock_resource "aws_lb_listener" {
    defaults = {
      arn = "arn:aws:elasticloadbalancing:ap-northeast-1:123456789012:listener/app/ecu-sec-classic/0123456789abcdef/0123456789abcdef"
    }
  }
  mock_resource "aws_cloudfront_function" {
    defaults = {
      arn = "arn:aws:cloudfront::123456789012:function/ecu-sec-viewer"
    }
  }
}
mock_provider "random" {}

variables {
  # テストの中だけの値（文書用の IP の範囲 203.0.113.0/24。RFC 5737）
  allowed_cidr   = "203.0.113.10/32"
  app_git_ref    = "0123456789abcdef0123456789abcdef01234567"
  app_repository = "https://github.com/example/ecu-sec-3tier.git"
}

# T1 ALB：インターネット向け、パブリックの2つのサブネットだけ、80 番、死活確認
run "alb" {
  command = apply

  assert {
    condition     = aws_lb.main.internal == false && aws_lb.main.load_balancer_type == "application"
    error_message = "ALB はインターネット向けの application"
  }
  assert {
    condition     = toset(aws_lb.main.subnets) == toset([for s in aws_subnet.public : s.id])
    error_message = "ALB のサブネットはパブリックの2つだけ（プライベートを含まない）"
  }
  assert {
    condition     = length(aws_subnet.public) == 2 && length(distinct([for s in aws_subnet.public : s.availability_zone])) == 2
    error_message = "パブリックサブネットは別々の AZ に2つ（ALB は2か所の AZ が要る）"
  }
  assert {
    condition     = aws_lb.main.security_groups == toset([aws_security_group.alb.id])
    error_message = "ALB に付ける SG は alb の1つだけ"
  }
  assert {
    condition     = aws_lb.main.drop_invalid_header_fields == true
    error_message = "正しくないヘッダーは ALB で捨てる（既定は false）"
  }
  assert {
    condition     = aws_lb_listener.http.port == 80 && aws_lb_listener.http.protocol == "HTTP" && aws_lb_listener.http.load_balancer_arn == aws_lb.main.arn
    error_message = "リスナーは ALB の 80 番（独自ドメインがないので HTTP。D3）"
  }
  assert {
    # SC3-20：既定は 403 に変えた。API のターゲットグループへ送るのは、秘密のヘッダーの規則に当たった要求だけ
    # （cloudfront.tftest.hcl の T5）
    condition     = aws_lb_listener.http.default_action[0].type == "fixed-response" && one(aws_lb_listener_rule.from_cloudfront.action).target_group_arn == aws_lb_target_group.app.arn
    error_message = "リスナーの既定は 403 で、規則に当たった要求だけを API のターゲットグループへ送る"
  }
  assert {
    condition     = aws_lb_target_group.app.port == 8000 && aws_lb_target_group.app.protocol == "HTTP" && aws_lb_target_group.app.vpc_id == aws_vpc.main.id
    error_message = "ターゲットは VPC の中の 8000 番（API のコンテナ）"
  }
  assert {
    condition     = aws_lb_target_group.app.health_check[0].path == "/api/health" && aws_lb_target_group.app.health_check[0].matcher == "200"
    error_message = "死活確認は /api/health が 200（DB に触らない API。PR 1）"
  }
  assert {
    condition     = aws_lb_target_group_attachment.app.target_id == aws_instance.app.id && aws_lb_target_group_attachment.app.target_group_arn == aws_lb_target_group.app.arn
    error_message = "ターゲットグループに EC2 を登録する"
  }
}

# T2 alb の SG：SC3-20 で「オーナーの IP からだけ」から「CloudFront の出口の一覧からだけ」に変えた。
# 受け付けの規則は cloudfront.tftest.hcl の T4、オーナーの IP の確かめは CloudFront の関数（F1・T8）で見る。
# ここでは、ALB の SG の受け付けの規則が、CloudFront の一覧の1つだけであることを確かめる
run "alb_ingress" {
  command = apply

  assert {
    condition     = aws_vpc_security_group_ingress_rule.alb_from_cloudfront.security_group_id == aws_security_group.alb.id
    error_message = "受け付けの規則は alb の SG に付ける"
  }
  assert {
    condition     = aws_vpc_security_group_ingress_rule.alb_from_cloudfront.cidr_ipv4 == null && aws_vpc_security_group_ingress_rule.alb_from_cloudfront.cidr_ipv6 == null && aws_vpc_security_group_ingress_rule.alb_from_cloudfront.referenced_security_group_id == null
    error_message = "ALB の受け付けに IP の範囲（オーナーの IP・0.0.0.0/0）を書かない"
  }
}

run "allowed_cidr_rejects_anyone" {
  command = plan
  variables {
    allowed_cidr = "0.0.0.0/0"
  }
  expect_failures = [var.allowed_cidr]
}

run "allowed_cidr_rejects_31" {
  command = plan
  variables {
    allowed_cidr = "203.0.113.10/31"
  }
  expect_failures = [var.allowed_cidr]
}

run "allowed_cidr_rejects_24" {
  command = plan
  variables {
    allowed_cidr = "203.0.113.0/24"
  }
  expect_failures = [var.allowed_cidr]
}

run "allowed_cidr_rejects_ipv6" {
  command = plan
  variables {
    allowed_cidr = "2001:db8::/32"
  }
  expect_failures = [var.allowed_cidr]
}

run "allowed_cidr_rejects_empty" {
  command = plan
  variables {
    allowed_cidr = ""
  }
  expect_failures = [var.allowed_cidr]
}

run "allowed_cidr_rejects_33" {
  command = plan
  variables {
    allowed_cidr = "1.2.3.4/33"
  }
  expect_failures = [var.allowed_cidr]
}

# T3 SG の相手と番号（C3：相手の SG まで比べる）。22 番がないこと・規則の数はファイルの検査（tests/infra）
run "app_and_alb_rules" {
  command = apply

  assert {
    condition     = aws_vpc_security_group_ingress_rule.app_from_alb.security_group_id == aws_security_group.app.id && aws_vpc_security_group_ingress_rule.app_from_alb.referenced_security_group_id == aws_security_group.alb.id
    error_message = "app の受け付けの相手は alb の SG だけ"
  }
  assert {
    condition     = aws_vpc_security_group_ingress_rule.app_from_alb.from_port == 8000 && aws_vpc_security_group_ingress_rule.app_from_alb.to_port == 8000 && aws_vpc_security_group_ingress_rule.app_from_alb.cidr_ipv4 == null
    error_message = "app の受け付けは 8000 番だけ（IP の範囲ではなく SG で決める）"
  }
  assert {
    condition     = aws_vpc_security_group_egress_rule.alb_to_app.security_group_id == aws_security_group.alb.id && aws_vpc_security_group_egress_rule.alb_to_app.referenced_security_group_id == aws_security_group.app.id && aws_vpc_security_group_egress_rule.alb_to_app.from_port == 8000 && aws_vpc_security_group_egress_rule.alb_to_app.to_port == 8000
    error_message = "alb の出口は app の SG の 8000 番だけ"
  }
  assert {
    condition     = aws_vpc_security_group_egress_rule.app_to_db.security_group_id == aws_security_group.app.id && aws_vpc_security_group_egress_rule.app_to_db.referenced_security_group_id == aws_security_group.db.id
    error_message = "app から RDS への出口の相手は db の SG"
  }
  assert {
    condition     = aws_vpc_security_group_egress_rule.app_https.security_group_id == aws_security_group.app.id && aws_vpc_security_group_egress_rule.app_https.from_port == 443 && aws_vpc_security_group_egress_rule.app_https.to_port == 443 && aws_vpc_security_group_egress_rule.app_https.ip_protocol == "tcp"
    error_message = "app の外への出口は 443 番の TCP だけ（Session Manager・Docker・GitHub。D1）"
  }
  assert {
    condition     = aws_vpc_security_group_ingress_rule.db_from_app.referenced_security_group_id == aws_security_group.app.id && aws_vpc_security_group_ingress_rule.db_from_admin_shell.referenced_security_group_id == aws_security_group.admin_shell.id
    error_message = "RDS の受け付けの相手は app と admin_shell の SG（C3）"
  }
}

# T4 EC2：鍵の組なし、IMDSv2 だけ、ディスクの暗号化、パブリックサブネット、SG
run "ec2" {
  command = apply

  # 鍵の組（key_name）を書かないことは tests/infra で確かめる（AWS が返す値の欄なので、偽のプロバイダでは作り物が入る）
  assert {
    condition     = aws_instance.app.metadata_options[0].http_tokens == "required"
    error_message = "IMDSv2（トークンが要る形）だけにする"
  }
  assert {
    condition     = aws_instance.app.root_block_device[0].encrypted == true
    error_message = "ディスクを暗号化する（既定は false）"
  }
  assert {
    condition     = contains([for s in aws_subnet.public : s.id], aws_instance.app.subnet_id)
    error_message = "EC2 はパブリックサブネットのどちらか（D1）"
  }
  assert {
    condition     = aws_instance.app.vpc_security_group_ids == toset([aws_security_group.app.id])
    error_message = "EC2 に付ける SG は app の1つだけ"
  }
  assert {
    condition     = aws_instance.app.associate_public_ip_address == true
    error_message = "外への 443 番のために公開の IPv4 を付ける（D1。受け付けは SG で ALB からだけ）"
  }
  assert {
    condition     = aws_instance.app.credit_specification[0].cpu_credits == "standard"
    error_message = "CPU クレジットは standard（t3 の既定 unlimited は、使い切ると超過分が課金される。費用の確認担当の指摘）"
  }
  assert {
    condition     = aws_instance.app.instance_type == "t3.micro"
    error_message = "既定の大きさは t3.micro"
  }
  assert {
    condition     = aws_instance.app.iam_instance_profile == aws_iam_instance_profile.app.name
    error_message = "EC2 の役割（instance profile）を付ける"
  }
  assert {
    condition     = aws_instance.app.user_data_replace_on_change == true
    error_message = "起動の手順を変えたら EC2 を作り直す（起動の手順は最初の起動でだけ動くため）"
  }
}

run "instance_type_rejects_large" {
  command = plan
  variables {
    instance_type = "t3.large"
  }
  expect_failures = [var.instance_type]
}

run "instance_type_accepts_small" {
  command = plan
  variables {
    instance_type = "t3.small"
  }
  assert {
    condition     = aws_instance.app.instance_type == "t3.small"
    error_message = "small は許す"
  }
}

run "git_ref_rejects_39" {
  command = plan
  variables {
    app_git_ref = "0123456789abcdef0123456789abcdef0123456"
  }
  expect_failures = [var.app_git_ref]
}

run "git_ref_rejects_41" {
  command = plan
  variables {
    app_git_ref = "0123456789abcdef0123456789abcdef012345678"
  }
  expect_failures = [var.app_git_ref]
}

run "git_ref_rejects_upper" {
  command = plan
  variables {
    app_git_ref = "0123456789ABCDEF0123456789abcdef01234567"
  }
  expect_failures = [var.app_git_ref]
}

run "git_ref_rejects_branch" {
  command = plan
  variables {
    app_git_ref = "main"
  }
  expect_failures = [var.app_git_ref]
}

# T5 IAM：Session Manager の管理ポリシーと、2つのパラメータを読むだけ
run "iam" {
  command = apply

  assert {
    condition     = aws_iam_role_policy_attachment.ssm_core.policy_arn == "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore" && aws_iam_role_policy_attachment.ssm_core.role == aws_iam_role.app.name
    error_message = "管理ポリシーは AmazonSSMManagedInstanceCore（Session Manager に要る）"
  }
  assert {
    condition     = jsondecode(aws_iam_role.app.assume_role_policy).Statement[0].Principal.Service == "ec2.amazonaws.com"
    error_message = "役割を使えるのは EC2 だけ"
  }
  assert {
    condition = alltrue([
      for s in jsondecode(aws_iam_role_policy.read_parameters.policy).Statement :
      s.Effect == "Allow" && toset(s.Action) == toset(["ssm:GetParameter"])
    ])
    error_message = "自分で書く方針の action は ssm:GetParameter だけ（* ・ssm:* ・kms:* を使わない）"
  }
  assert {
    condition = toset(flatten([
      for s in jsondecode(aws_iam_role_policy.read_parameters.policy).Statement : s.Resource
    ])) == toset([aws_ssm_parameter.db_password.arn, aws_ssm_parameter.app_db_password.arn, aws_ssm_parameter.jwt_secret.arn, aws_ssm_parameter.seed_password.arn])
    error_message = "読めるのは DB の持ち主のパスワード・API 用のパスワード（SC3-27 の A2）・JWT の鍵・画面のパスワード（SC3-20）の4つのパラメータだけ"
  }
  assert {
    condition     = aws_iam_instance_profile.app.role == aws_iam_role.app.name
    error_message = "instance profile に役割を入れる"
  }
}

# T6 JWT の鍵：書き込みだけの値で SSM の標準に置く
run "jwt_secret" {
  command = plan

  assert {
    condition     = aws_ssm_parameter.jwt_secret.type == "SecureString" && aws_ssm_parameter.jwt_secret.tier == "Standard" && aws_ssm_parameter.jwt_secret.value_wo_version == 1
    error_message = "JWT の鍵は SSM の標準（無料）の SecureString に、書き込みだけの value_wo で置く"
  }
}

# T7 起動の手順：秘密の値を書かず、AWS 用の設定を入れる
run "user_data" {
  command = plan

  assert {
    condition     = strcontains(local.user_data, "API_DOCS_ENABLED=false")
    error_message = "AWS では API の説明の画面を出さない（SC3-37）"
  }
  assert {
    condition     = strcontains(local.user_data, "POSTGRES_SSLMODE=verify-full") && strcontains(local.user_data, "POSTGRES_SSLROOTCERT=")
    error_message = "EC2 → RDS は verify-full（D6）"
  }
  assert {
    condition     = strcontains(local.user_data, "FORWARDED_ALLOW_IPS=${join(",", [for s in aws_subnet.public : s.cidr_block])}")
    error_message = "中継のヘッダーを信じる相手は、パブリックサブネットの2つの範囲（ALB の置き場所。D7）"
  }
  assert {
    condition     = !strcontains(local.user_data, "FORWARDED_ALLOW_IPS=*") && !strcontains(local.user_data, "FORWARDED_ALLOW_IPS=\"*\"")
    error_message = "中継のヘッダーを、だれからでも信じない"
  }
  assert {
    condition     = strcontains(local.user_data, "0123456789abcdef0123456789abcdef01234567")
    error_message = "取り出すコミットは app_git_ref"
  }
  assert {
    condition     = strcontains(local.user_data, aws_ssm_parameter.db_password.name) && strcontains(local.user_data, aws_ssm_parameter.jwt_secret.name)
    error_message = "秘密の値は、起動のときに SSM から読む"
  }
  assert {
    condition     = aws_instance.app.user_data == local.user_data
    error_message = "EC2 に渡す起動の手順は local.user_data"
  }
}

# T9 API 用の DB ユーザー（SC3-27 の A1〜A4。docs/test-plans/SC3-27.md「AWS（infra/classic）の追記」）
# A1：API 用のパスワードは、持ち主のパスワードと同じ形（記録に残らない乱数 → SSM の標準の SecureString に書き込みだけ）
run "app_db_password" {
  command = plan

  assert {
    condition     = aws_ssm_parameter.app_db_password.type == "SecureString" && aws_ssm_parameter.app_db_password.tier == "Standard"
    error_message = "API 用のパスワードは SSM の標準（無料）の SecureString に置く（A1）"
  }
  assert {
    # value・random_password（記録に残る）を書いていないことは tests/infra/guardrails.test.mjs がファイルで
    # 確かめる（value は秘密扱いで、ここでは比べられない。network_db.tftest.hcl の password_not_in_state と同じ分け方）
    condition     = aws_ssm_parameter.app_db_password.value_wo_version == var.app_db_password_version
    error_message = "API 用のパスワードは書き込みだけの値で置き、番号の変数（app_db_password_version）で作り直す（A1）"
  }
  assert {
    condition     = aws_ssm_parameter.app_db_password.name != aws_ssm_parameter.db_password.name
    error_message = "API 用のパスワードは、持ち主のパスワードと別の SSM の値（A1）"
  }
}

# A4：API 用の名前は ecu_sec_api で固定し、持ち主と違う名前にする（同じだと app.db_roles が止める）
run "app_db_user_name" {
  command = plan

  assert {
    condition     = local.app_db_user == "ecu_sec_api" && local.app_db_user != aws_db_instance.main.username
    error_message = "API 用の DB ユーザーは ecu_sec_api（持ち主の名前と違う。A4）"
  }
}

# A3：起動の手順は、1回だけ動く表の準備のコンテナ（持ち主と API 用のパスワード）で
# alembic → app.db_roles → app.seed を流し、API のコンテナには API 用のユーザーとパスワードだけを渡す
run "user_data_splits_db_users" {
  command = plan

  assert {
    condition     = length(split("docker run -d --name api", local.user_data)) == 2
    error_message = "API のコンテナを起動する行は1つ（このテストはその行のあとを API の部分として見る）"
  }
  assert {
    condition     = length(split("docker run --rm --name migrate", local.user_data)) == 2 && length(split("docker run --rm --name migrate", split("docker run -d --name api", local.user_data)[0])) == 2
    error_message = "表の準備のコンテナ（migrate）を、API のコンテナより前に1回だけ動かす（A3）"
  }
  assert {
    condition     = strcontains(split("docker run -d --name api", local.user_data)[0], "python -m app.db_roles")
    error_message = "表の準備で app.db_roles を流す（API 用のユーザーと権限を付ける。A3）"
  }
  assert {
    condition = alltrue([
      for s in ["alembic upgrade head", "python -m app.db_roles", "python -m app.seed", "POSTGRES_APP_USER", "POSTGRES_APP_PASSWORD", "-e POSTGRES_PASSWORD"] :
      strcontains(split("docker run --rm --name migrate", split("docker run -d --name api", local.user_data)[0])[1], s)
    ])
    error_message = "表の準備のコンテナは、持ち主のパスワードと API 用のユーザー・パスワードを持ち、alembic → db_roles → seed を流す（A3）"
  }
  assert {
    condition     = !strcontains(split("docker run -d --name api", local.user_data)[1], "POSTGRES_PASSWORD") && !strcontains(split("docker run -d --name api", local.user_data)[1], "POSTGRES_USER=")
    error_message = "API のコンテナに、持ち主のユーザーとパスワードを渡さない（守りの決まり5を DB で守る。A3）"
  }
  assert {
    condition     = strcontains(split("docker run -d --name api", local.user_data)[1], "-e POSTGRES_APP_USER=\"ecu_sec_api\"") && strcontains(split("docker run -d --name api", local.user_data)[1], "-e POSTGRES_APP_PASSWORD")
    error_message = "API のコンテナには、API 用のユーザー（ecu_sec_api）とパスワードを渡す（A3・A4）"
  }
  assert {
    condition     = !strcontains(split("docker run -d --name api", local.user_data)[1], "alembic") && !strcontains(split("docker run -d --name api", local.user_data)[1], "app.seed")
    error_message = "API のコンテナは表の準備をしない（API 用のユーザーには表を変える権限がない。A3）"
  }
  assert {
    condition     = strcontains(local.user_data, aws_ssm_parameter.app_db_password.name)
    error_message = "API 用のパスワードは、起動のときに SSM から読む（A2）"
  }
}

# T8 経路：パブリックは IGW へ、プライベートは外へ出ない
run "routes" {
  command = apply

  assert {
    condition     = aws_route.public_internet.route_table_id == aws_route_table.public.id && aws_route.public_internet.gateway_id == aws_internet_gateway.main.id && aws_route.public_internet.destination_cidr_block == "0.0.0.0/0"
    error_message = "パブリックの経路表の 0.0.0.0/0 の行き先は IGW"
  }
  assert {
    condition     = alltrue([for a in aws_route_table_association.public : a.route_table_id == aws_route_table.public.id]) && toset([for a in aws_route_table_association.public : a.subnet_id]) == toset([for s in aws_subnet.public : s.id])
    error_message = "パブリックサブネットの2つを、パブリックの経路表につなぐ"
  }
  assert {
    condition     = alltrue([for a in aws_route_table_association.private : a.route_table_id == aws_route_table.private.id]) && toset([for a in aws_route_table_association.private : a.subnet_id]) == toset([for s in aws_subnet.private : s.id])
    error_message = "プライベートサブネットの2つは、外への経路のない経路表につなぐ（RDS が外に出ない）"
  }
  assert {
    condition     = aws_internet_gateway.main.vpc_id == aws_vpc.main.id
    error_message = "IGW は この VPC に1つ"
  }
}
