# 変えられる値（SC3-22）。秘密の値はここに置かない（JWT の鍵は ssm.tf でその場で作る）。

variable "region" {
  description = "使うリージョン（東京）"
  type        = string
  default     = "ap-northeast-1"

  validation {
    condition     = var.region == "ap-northeast-1"
    error_message = "東京（ap-northeast-1）だけを使う（ほかのリージョンに作ると、消し残しに気づきにくい）"
  }
}

variable "lambda_build_dir" {
  description = "Lambda に送るファイルを置いたフォルダ（infra/serverless/build.py が作る。コミットごとに別の名前のフォルダ）。plan のときに -var で渡す"
  type        = string
}

variable "jwt_secret_version" {
  description = "JWT の鍵を作り直したいときに1つ上げる（書き込みだけの値は、この番号が変わったときだけ送られる。Lambda の環境変数にも入れ、新しい鍵を読み直させる）"
  type        = number
  default     = 1
}

variable "origin_verify_version" {
  description = "CloudFront を通った印の値を作り直したいときに1つ上げる。CloudFront が付ける値・SSM の値・Lambda の設定が一緒に変わる（乱数だけを -replace で作り直さない：SSM と Lambda が古いままで全部 403 になる）"
  type        = number
  default     = 1
}

variable "allowed_cidr" {
  description = "画面と API を使ってよい IP。オーナーの PC の IP の /32 だけ（形は部品の variables.tf で確かめる）。plan のときに渡し、ファイルに書かない"
  type        = string
}
