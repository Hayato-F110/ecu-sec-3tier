# AWS とのやりとりの設定（SC3-22）。
# 認証は手元の aws login（練習用の IAM ユーザー・MFA）を使う。鍵はファイルに書かない。

locals {
  # 全部のリソースに付ける札。消し残しを「請求とコスト管理」や Tag Editor で探すときに使う
  default_tags = {
    Project   = "ecu-sec-3tier"
    Phase     = "serverless"
    ManagedBy = "terraform"
  }
}

provider "aws" {
  region = var.region # 東京

  default_tags {
    tags = local.default_tags
  }
}
