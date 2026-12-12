# 部品が使うプロバイダ（SC3-23）。版の幅は infra/classic/versions.tf と同じ。
# プロバイダの設定（地域など）は呼ぶ側が渡す。部品の中には provider を書かない
terraform {
  required_version = ">= 1.17.0, < 2.0.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.74"
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.7"
    }
  }
}
