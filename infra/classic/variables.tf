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

variable "app_db_password_version" {
  description = "API 用の DB ユーザーのパスワードを作り直したいときに1つ上げる（SC3-27 の A1。上げると EC2 が作り直され、起動の手順が新しいパスワードでユーザーを作り直す）"
  type        = number
  default     = 1
}

# ---- SC3-19（ALB・EC2） ----

variable "allowed_cidr" {
  description = "画面と API を使ってよい IP。オーナーの PC の IP の /32 だけ。SC3-20 から、CloudFront の関数（infra/modules/web_front/functions/*.js。SC3-23 で部品へ移した）がこの IP と完全に一致するかを見る（ALB は CloudFront からだけ受け付ける）。値はファイルに書かず、plan のときに -var で渡す"
  type        = string

  validation {
    condition     = can(regex("^([0-9]{1,3}[.]){3}[0-9]{1,3}/32$", var.allowed_cidr)) && can(cidrhost(var.allowed_cidr, 0))
    error_message = "IPv4 の /32（1台だけ）で書く。0.0.0.0/0 や広い範囲は、パスワードが平文で流れる ALB をだれにでも開けてしまう"
  }
}

variable "instance_type" {
  description = "EC2 の大きさ。micro・small だけ（費用ゼロのガードレール）。手元と同じ x86 にそろえる"
  type        = string
  default     = "t3.micro"

  validation {
    condition     = contains(["t3.micro", "t3.small"], var.instance_type)
    error_message = "t3.micro か t3.small だけを使う（大きいインスタンスは費用ゼロのガードレールで使わない）"
  }
}

variable "app_git_ref" {
  description = "EC2 が取り出して API のコンテナを作るコミット。小文字の 40 文字の SHA だけ（ブランチ名だと、どの版が動いたか分からない。D2）。/api/health・POSTGRES_SSLMODE・API_DOCS_ENABLED の入った main のコミット（SC3-19 PR 1 のマージより後）を渡す。古いコミットでは死活確認が 404 になり、設定も効かない"
  type        = string

  validation {
    condition     = can(regex("^[0-9a-f]{40}$", var.app_git_ref))
    error_message = "コミットの SHA（小文字の 40 文字）で書く。ブランチ名・短い SHA は使わない"
  }
}

variable "app_repository" {
  description = "取り出す公開リポジトリ（https の URL）。人の名前を含みうるので既定を置かず、plan のときに -var で渡す（レビュー2回目（PR 2））"
  type        = string

  validation {
    condition     = startswith(var.app_repository, "https://github.com/")
    error_message = "GitHub の https の URL で書く"
  }
}

variable "jwt_secret_version" {
  description = "JWT の鍵を作り直したいときに1つ上げる（書き込みだけの値は、この番号が変わったときだけ送られる）"
  type        = number
  default     = 1
}

# ---- SC3-20（S3・CloudFront） ----

variable "seed_password_version" {
  description = "画面のログインのパスワードを作り直したいときに1つ上げる（書き込みだけの値は、この番号が変わったときだけ送られる。上げたら M1 の手順でパスワードを入れ直す）"
  type        = number
  default     = 1
}
