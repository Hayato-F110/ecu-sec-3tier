# ALB（入口で要求を受け、後ろの EC2 に振り分ける装置）（SC3-19）。
# 独自ドメインを買わないので証明書を付けられず、今日は HTTP の 80 番。届くのはオーナーの PC だけ（D3）。
# Day 14 で CloudFront（HTTPS）の後ろにする。

resource "aws_lb" "main" {
  name               = "ecu-sec-classic"
  internal           = false # インターネット向け
  load_balancer_type = "application"
  subnets            = [for s in aws_subnet.public : s.id] # 2か所の AZ のパブリックサブネット
  security_groups    = [aws_security_group.alb.id]

  drop_invalid_header_fields = true  # 正しくない形のヘッダーは後ろに送らない（既定は false）
  enable_deletion_protection = false # terraform destroy で消せるようにする
}

# 振り分け先の組：EC2 の 8000 番（API のコンテナ）
resource "aws_lb_target_group" "app" {
  name     = "ecu-sec-classic-app"
  port     = 8000
  protocol = "HTTP"
  vpc_id   = aws_vpc.main.id

  # 死活確認：DB に触らない /api/health が 200 なら生きている（PR 1）
  health_check {
    path                = "/api/health"
    matcher             = "200"
    interval            = 30
    healthy_threshold   = 2
    unhealthy_threshold = 3
  }
}

resource "aws_lb_target_group_attachment" "app" {
  target_group_arn = aws_lb_target_group.app.arn
  target_id        = aws_instance.app.id
  port             = 8000
}

# 80 番で受けて、API の組に送る
resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.main.arn
  port              = 80
  protocol          = "HTTP"

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.app.arn
  }
}
