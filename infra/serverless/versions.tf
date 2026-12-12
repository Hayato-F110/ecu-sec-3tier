# 道具とプロバイダの版を固定する（SC3-22。従来型の infra/classic と同じ版）。
# 実際に選ばれた版は .terraform.lock.hcl に記録し、コミットする。
terraform {
  # 書き込みだけの値（value_wo）は 1.11 から。今入れているのは 1.17
  required_version = ">= 1.17.0, < 2.0.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.74" # 6.74 以上・7 未満（従来型と同じ）
    }
    random = {
      source  = "hashicorp/random"
      version = "~> 3.7" # その場だけの JWT の鍵（ephemeral）を作る
    }
    archive = {
      source  = "hashicorp/archive"
      version = "~> 2.8" # Lambda に送る zip を作る（2026-09-11 公開の 2.8.1 が最新）
    }
  }
}
