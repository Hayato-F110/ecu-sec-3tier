---
name: aws-session
description: AWS を使う練習の始めと終わりの手順（計画書 第5章「練習のたびにやること」）。残りクレジットの確認、terraform plan の費用の確認、終わったら terraform destroy と残りのリソース・使用量の確認。Day 12〜17 で AWS に触る前と後に、毎回使う
disable-model-invocation: true
argument-hint: "開始 | 終了 | 月次"
---

AWS の練習の手順です。区分：$ARGUMENTS

クレジットや請求の画面は、Claude からは見ない（`aws account`・`aws freetier` などは deny）。画面での確認はオーナーにお願いし、結果の数字だけを教えてもらう。手順の画面の名前は、実行の前に AWS の公式ドキュメントで確かめて、出典を添える。

## 開始

1. オーナーにお願いする：「請求とコスト管理」で**残りのクレジット**と、無料プランの**残り日数**を見て、数字を教えてもらう。devlog に書く
2. `aws sts get-caller-identity` が、練習用の IAM ユーザーで成功することを確かめる（ルートユーザーなら止める）。リージョンが東京（ap-northeast-1）か確かめる
3. 今日作るリソースを、`terraform -chdir=infra/<構成> plan -out=tmp/plan-<日時>.bin`（裏で動かす。毎回新しい名前）で一覧にし、次の表をオーナーに出す
   - **オーナーの PC の IP（`allowed_cidr`）は Claude が取る。オーナーに聞かない・表示しない**（2026-12-07 にオーナーが求めた）：`tmp/` に書いたスクリプトで `curl -fsS https://checkip.amazonaws.com` の結果を取り、IPv4 の形だけを確かめて `TF_VAR_allowed_cidr="<IP>/32"` で plan に渡す。IP を echo しない。plan のログ（CloudFront の関数に IP が入る）は `tmp/` のファイルにだけ書き、種類と数（`terraform show -json` から）と `Plan:` の行だけを読む
   - `app_repository` は https の形で渡す（`git remote get-url origin` が SSH の形なら https に直す。変数の決まりで断られる。2026-12-07）
   - リソースの種類・数・大きさ（インスタンスの種類）
   - **動いている時間だけ課金されるもの**（ALB、RDS、EC2、パブリック IPv4 アドレス）と、1時間あたりの見込み（公式の料金ページで確かめ、出典を添える。推測なら推測と書く）
   - 費用ゼロのガードレール（CLAUDE.md）に反するものがないこと。サブエージェント `aws-cost-reviewer` にも見てもらう
4. オーナーの承認をもらってから `terraform apply tmp/plan-<日時>.bin`（確認の画面が出る。裏で動かす）。作り始めた時刻を devlog に書く
   - **承認は、オーナーの返事の文で受け取る**。表を出した返答では apply を呼ばず、聞いて終える。terraform を置き場所の全体（`/c/…/terraform.exe`）で呼ぶ・ほかのコマンドとつなぐと、確認の画面の決まり（`.claude/settings.json` の ask）に当たらない（2026-12-07、SC3-20 で承認なしに apply した）。Hook `guard-aws-cost` が、置き場所の全体・つないだ形・変数・スクリプトのファイルの中の apply・destroy でも確認の画面を出す（SC3-79）。**確認の画面が出なかったら、Hook の穴なので、流さずに止めてオーナーに知らせる**（`bash -c` の中の文字列以外の、別名やほかの言語からの呼び出しは Hook で見抜けない）

## 終了（その日の作業が終わったら、必ず）

0. CloudShell の VPC 環境を使ったなら、destroy の前にオーナーに消してもらう（CloudShell の画面）。環境がサブネットに作るネットワークの差し込み口（ENI）が SG とサブネットを使ったままだと、destroy が止まる（2026-12-03、SC3-18 の aws-cost-reviewer の指摘）
1. destroy の前に、VPC の番号を `terraform -chdir=infra/<構成> output` で読んで devlog に控える（2 の ENI の確かめに使う。destroy のあとは読めない。SC3-18 のレビュー2回目）。`terraform -chdir=infra/<構成> destroy`（確認の画面が出る。裏で動かす）。**既定のない変数（`allowed_cidr`・`app_repository`・`app_git_ref` など）は、plan と同じく `-var` で渡す**（apply は plan のファイルに値が入っているが、destroy は入っていない。渡さないと変数の未設定で止まり、何も消えない。2026-12-05、SC3-19）。`allowed_cidr` は destroy では使われないので、オーナーの IP ではなく説明用の予約アドレス `192.0.2.1/32` を渡す（IP を記録に残さない）。終わったら `terraform -chdir=infra/<構成> state list` が空であることを確かめる
2. Terraform の外に残りやすいものを確かめる（読むだけのコマンド）：EC2 のインスタンス、Elastic IP、ロードバランサー、RDS のインスタンスとスナップショット、NAT Gateway、CloudWatch Logs のロググループ（Lambda が自動で作る）、S3 のバケット、CloudFront のディストリビューション・OAC・関数・応答ヘッダーの設定（`aws cloudfront list-distributions`・`list-origin-access-controls`・`list-functions`・`list-response-headers-policies --type custom`。SC3-20）、SSM のパラメータ、札 `Project=ecu-sec-3tier` の VPC・サブネット・SG。ENI は札が付かない（RDS・CloudShell が作るもの）ので、destroy の前に控えた VPC の番号で探す（`aws ec2 describe-network-interfaces --filters Name=vpc-id,Values=<VPC の番号>`。2026-12-03、SC3-18 のレビュー1回目）
3. オーナーにお願いする：「請求とコスト管理」で**その日の使用量**を見て、数字を教えてもらう。devlog の「AWS」の節に、作った時刻・消した時刻・使用量・残りのクレジットを書く
4. RDS のパスワードと SSM の値がずれたとき（apply が RDS を作ったあとに SSM の作成で失敗し、次の apply で SSM だけ新しい値になった、など。接続で認証に失敗する）：`variables.tf` の `db_password_version` を1つ上げて plan・apply する。RDS と SSM の両方に、同じ実行の新しいパスワードが入る（SC3-18 のレビュー2回目）
5. 消し残しがあれば、オーナーに場所を伝え、承認をもらってから消す
6. その日の plan のファイル（`tmp/plan-<日時>.bin`）を、destroy のあとに名前を指定して消す（`rm` の確認の画面が出る）。plan のファイルには、パスワードなどの値が平文で入る（https://developer.hashicorp.com/terraform/cli/commands/plan 。2026-12-01 にオーナーが決めた）

## 月次（月に1回）

- オーナーにお願いする：Tag Editor で**全リージョン**の残りのリソースを見てもらう（東京以外に作っていないか）
- Budgets のアラートが有効か、無料プランのままか（有料プランに切り替えていないか）を確かめてもらう
