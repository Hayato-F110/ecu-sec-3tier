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
  description = "VPC の IP の範囲"
  type        = string
  default     = "10.20.0.0/16"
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
  description = "PostgreSQL の版。ローカル（compose の postgres:18）と同じ主の版（2026-12-03 にオーナーが決めた）"
  type        = string
  default     = "18.7"
}

variable "db_password_version" {
  description = "DB の管理者のパスワードを作り直したいときに1つ上げる（書き込みだけの値は、この番号が変わったときだけ送られる）"
  type        = number
  default     = 1
}
