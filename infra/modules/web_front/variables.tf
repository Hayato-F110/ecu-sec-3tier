# 部品への入力（SC3-23）。従来型とサーバーレスの違いだけを入力にする

variable "name_prefix" {
  description = "資源の名前の前置き。従来型は ecu-sec（SC3-20 の名前のまま）、サーバーレスは ecu-sec-sls（同じアカウントでぶつからないように）"
  type        = string

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,30}[a-z0-9]$", var.name_prefix))
    error_message = "小文字の英数字とハイフンで書く（S3 のバケットの名前に使えない文字を避ける）"
  }
}

variable "comment" {
  description = "ディストリビューションの説明の文。従来型は SC3-20 の ecu-sec-3tier classic のまま（変えると apply で書き換えと配り直しが起きる）"
  type        = string
}

variable "allowed_cidr" {
  description = "画面と API を使ってよい IP。オーナーの PC の IP の /32 だけ。CloudFront の関数（functions/*.js）がこの IP と完全に一致するかを見る"
  type        = string

  validation {
    condition     = can(regex("^([0-9]{1,3}[.]){3}[0-9]{1,3}/32$", var.allowed_cidr)) && can(cidrhost(var.allowed_cidr, 0))
    error_message = "IPv4 の /32（1台だけ）で書く。0.0.0.0/0 や広い範囲は、だれにでも開けてしまう"
  }
}

variable "api_domain" {
  description = "API の行き先の名前。従来型は ALB の DNS 名、サーバーレスは API Gateway の <id>.execute-api.<地域>.amazonaws.com"
  type        = string

  validation {
    condition     = length(var.api_domain) > 0 && !can(regex("[/:]", var.api_domain))
    error_message = "https:// やパスを付けず、名前だけを書く"
  }
}

variable "api_protocol" {
  description = "CloudFront から API への通信。従来型は http-only（ALB に証明書がない。D7）、サーバーレスは https-only"
  type        = string

  validation {
    condition     = contains(["http-only", "https-only"], var.api_protocol)
    error_message = "http-only か https-only のどちらか（match-viewer は使わない：見る側しだいで変わると確かめられない）"
  }
}

variable "api_request_policy" {
  description = "API に渡すヘッダーの管理された設定の名前。従来型は Managed-AllViewer、サーバーレスは Managed-AllViewerExceptHostHeader（Host を渡すと API Gateway が断る）"
  type        = string

  validation {
    condition     = contains(["Managed-AllViewer", "Managed-AllViewerExceptHostHeader"], var.api_request_policy)
    error_message = "Managed-AllViewer か Managed-AllViewerExceptHostHeader のどちらか（Authorization を渡さない設定ではログインできない）"
  }
}

variable "origin_secret_version" {
  description = "秘密のヘッダー（X-Origin-Verify）の値の番号。上げると値を作り直す"
  type        = number
  default     = 1
}
