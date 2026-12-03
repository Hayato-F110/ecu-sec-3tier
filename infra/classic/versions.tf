# 道具とプロバイダ（AWS などとやりとりする部品）の版を固定する（SC3-18）。
# 実際に選ばれた版は .terraform.lock.hcl に記録し、コミットする。
terraform {
  # 書き込みだけの値（password_wo・value_wo）は 1.11 から。今入れているのは 1.17
  required_version = ">= 1.17.0, < 2.0.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.74" # 6.74 以上・7 未満（2026-11-23 公開の 6.74.0 が最新）
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.7" # その場だけのパスワード（ephemeral）を作る
    }
  }
}
