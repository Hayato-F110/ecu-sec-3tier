# 変えられる値（SC3-18）。秘密の値はここに置かない（パスワードは rds.tf でその場で作る）。

variable "region" {
  description = "使うリージョン（東京）"
  type        = string
  default     = "ap-northeast-1"

  validation {
    condition     = var.region == "ap-northeast-1"
    error_message = "東京（ap-northeast-1）だけを使う（ほかのリージョンに作ると、消し残しに気づきにくい）"
  }
}

variable "vpc_cidr" {
  description = "VPC の IP の範囲。/16 だけ（サブネットを /24 で切るため。network.tf の cidrsubnet）"
  type        = string
  default     = "10.20.0.0/16"

  validation {
    condition     = can(cidrhost(var.vpc_cidr, 0)) && endswith(var.vpc_cidr, "/16")
    error_message = "VPC の範囲は /16 で書く（例 10.20.0.0/16）。ほかの大きさでは、サブネットの大きさが変わる"
  }
}

variable "db_instance_class" {
  description = "RDS の大きさ。無料プランの対象は db.t4g.micro と db.t3.micro（https://aws.amazon.com/rds/free/）"
  type        = string
  default     = "db.t4g.micro"

  validation {
    condition     = contains(["db.t4g.micro", "db.t3.micro"], var.db_instance_class)
    error_message = "無料プランの対象（db.t4g.micro・db.t3.micro）だけを使う（費用ゼロのガードレール）"
  }
}

variable "db_engine_version" {
  description = "PostgreSQL の主の版。ローカル（compose の postgres:18）と同じ（2026-12-03 にオーナーが決めた）。小さい版は AWS が自動で上げるので、ここでは決めない（決めると、上がったあとの plan が元に戻そうとして失敗する。レビュー1回目）"
  type        = string
  default     = "18"

  validation {
    condition     = can(regex("^[0-9]+$", var.db_engine_version))
    error_message = "主の版だけを書く（例 18）。小さい版まで書くと、自動の更新のあとに plan が失敗する"
  }
}

variable "db_password_version" {
  description = "DB の管理者のパスワードを作り直したいときに1つ上げる（書き込みだけの値は、この番号が変わったときだけ送られる）"
  type        = number
  default     = 1
}
