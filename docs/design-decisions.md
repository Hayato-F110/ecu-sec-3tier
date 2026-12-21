# 設計判断と、採らなかった場合に起きること

主な設計判断を、テーマごとのファイルに分けて書く。判断ごとに、次の形で書く。

- **判断**：何を選んだか
- **実際のコード**：その判断が表れているファイルと、要の数行
- **採らなかったら何が起きるか**：具体的な攻撃・事故の手順
- **外すと落ちるテスト**：判断を外したときに気づく仕組み。なければ「なし」と理由
- **守れていないこと・残るリスク**：あれば書く
- **車載ソフト開発に例えると**・**ISO/SAE 21434・TARA との対応**

足すときは、合うテーマのファイルに節を足し、下の表にも1行足す。判断を変えたときは、節を今の判断に書き直す（前の判断は Git の履歴に残る）。課題の番号・日付・決めた人は書かない。

| テーマ | 判断 |
| --- | --- |
| [会社ごとのデータ分離](design/data-isolation.md) | [全 API で、ログインユーザーの会社でデータを絞り込む](design/data-isolation.md#全-api-でログインユーザーの会社でデータを絞り込む) |
|  | [他社のデータには 403 ではなく 404 を返す](design/data-isolation.md#他社のデータには-403-ではなく-404-を返す) |
|  | [コメントも会社で絞り込む](design/data-isolation.md#コメントも会社で絞り込む) |
|  | [役割に加えて、会社の種類も確かめる](design/data-isolation.md#役割に加えて会社の種類も確かめる) |
|  | [サプライヤ管理者は自社の利用者だけを扱える](design/data-isolation.md#サプライヤ管理者は自社の利用者だけを扱える) |
|  | [DynamoDB は、読み方を全部書き出してからキーを決め、会社の番号をキーに入れる](design/data-isolation.md#dynamodb-は読み方を全部書き出してからキーを決め会社の番号をキーに入れる) |
|  | [コメントなどの番号が全社で通しなことは、受け入れる](design/data-isolation.md#コメントなどの番号が全社で通しなことは受け入れる) |
| [状態の変更・版・監査ログ](design/state-and-audit.md) | [承認済みの版は上書きせず、新しい版を作る](design/state-and-audit.md#承認済みの版は上書きせず新しい版を作る) |
|  | [状態の変更を API 側で検証する](design/state-and-audit.md#状態の変更を-api-側で検証する) |
|  | [申請者本人は承認できない（職務分離）](design/state-and-audit.md#申請者本人は承認できない職務分離) |
|  | [職務分離などの決まりを、API だけでなく DB の制約でも守る](design/state-and-audit.md#職務分離などの決まりをapi-だけでなく-db-の制約でも守る) |
|  | [承認・差し戻し・確認は、ECU の行をロックして1つずつ通す](design/state-and-audit.md#承認差し戻し確認はecu-の行をロックして1つずつ通す) |
|  | [承認・差し戻しは、承認者が見ていた中身と比べてから通す](design/state-and-audit.md#承認差し戻しは承認者が見ていた中身と比べてから通す) |
|  | [同時の書き換えは「読んだ時の書き換えの回数」を条件にして、ぶつかったら 409 にする](design/state-and-audit.md#同時の書き換えは読んだ時の書き換えの回数を条件にしてぶつかったら-409-にする) |
|  | [確認・質問は「見ていた版の番号」を一緒に送らせる](design/state-and-audit.md#確認質問は見ていた版の番号を一緒に送らせる) |
|  | [既読は「画面で見た番号まで」にする](design/state-and-audit.md#既読は画面で見た番号までにする) |
|  | [本文の知らない欄は断る](design/state-and-audit.md#本文の知らない欄は断る) |
|  | [監査ログはシステム管理者だけが読め、書き換えの API を作らない](design/state-and-audit.md#監査ログはシステム管理者だけが読め書き換えの-api-を作らない) |
|  | [監査ログは別の表に置き、Lambda には「足す」と「読む」だけを許す](design/state-and-audit.md#監査ログは別の表に置きlambda-には足すと読むだけを許す) |
| [ログインと認証情報](design/login.md) | [パスワードは bcrypt のハッシュだけを DB に置く](design/login.md#パスワードは-bcrypt-のハッシュだけを-db-に置く) |
|  | [ログインの失敗は、理由によらず同じ 401 で、照合も必ず1回](design/login.md#ログインの失敗は理由によらず同じ-401-で照合も必ず1回) |
|  | [ログインの失敗は利用者ごとに数え、続けて10回で10分止める。照合の前に数える](design/login.md#ログインの失敗は利用者ごとに数え続けて10回で10分止める照合の前に数える) |
|  | [トークン（JWT）はメモリーにだけ置く](design/login.md#トークンjwtはメモリーにだけ置く) |
|  | [期限切れの前の入力は、メモリーにだけ、同じ人・同じ ECU・同じ版のときだけ戻す](design/login.md#期限切れの前の入力はメモリーにだけ同じ人同じ-ecu同じ版のときだけ戻す) |
|  | [書きかけのコメントは、人ごとの置き場にメモリーだけで預かり、同じ欄のときだけ戻す](design/login.md#書きかけのコメントは人ごとの置き場にメモリーだけで預かり同じ欄のときだけ戻す) |
|  | [試験用の本人確認は、無効にして残さず、消す](design/login.md#試験用の本人確認は無効にして残さず消す) |
|  | [AWS の CLI は、長く使うアクセスキーではなく aws login で使う](design/login.md#aws-の-cli-は長く使うアクセスキーではなく-aws-login-で使う) |
| [データの保存先](design/data-store.md) | [DB は PostgreSQL にする](design/data-store.md#db-は-postgresql-にする) |
|  | [テーブルの変更を Alembic で管理する](design/data-store.md#テーブルの変更を-alembic-で管理する) |
|  | [API と保存先の間に「読み書きの層」を切り出し、PostgreSQL と DynamoDB を設定で選ぶ](design/data-store.md#api-と保存先の間に読み書きの層を切り出しpostgresql-と-dynamodb-を設定で選ぶ) |
| [ネットワークと AWS の構成](design/network-and-aws.md) | [nginx が /api/ を中継し、画面と API を同じオリジンにする](design/network-and-aws.md#nginx-が-api-を中継し画面と-api-を同じオリジンにする) |
|  | [中継のヘッダー（X-Forwarded-For）は nginx から来たときだけ信じる](design/network-and-aws.md#中継のヘッダーx-forwarded-forは-nginx-から来たときだけ信じる) |
|  | [nginx は決めた Host 名（127.0.0.1・localhost）だけに応答する](design/network-and-aws.md#nginx-は決めた-host-名127001localhostだけに応答する) |
|  | [API（8000番）は PC に公開せず、入口は画面の 8080 番だけにする](design/network-and-aws.md#api8000番は-pc-に公開せず入口は画面の-8080-番だけにする) |
|  | [RDS をプライベートサブネットに置き、決めた SG からだけ接続を許す](design/network-and-aws.md#rds-をプライベートサブネットに置き決めた-sg-からだけ接続を許す) |
|  | [DB のパスワードを Terraform の記録（state）に残さない](design/network-and-aws.md#db-のパスワードを-terraform-の記録stateに残さない) |
|  | [EC2 への接続に SSH ではなく Systems Manager（Session Manager）を使う](design/network-and-aws.md#ec2-への接続に-ssh-ではなく-systems-managersession-managerを使う) |
|  | [構成を Terraform で作り、その日のうちに destroy する](design/network-and-aws.md#構成を-terraform-で作りその日のうちに-destroy-する) |
|  | [EC2 は決めたコミット（40 文字の SHA）を取り出して API を作る](design/network-and-aws.md#ec2-は決めたコミット40-文字の-shaを取り出して-api-を作る) |
|  | [画面は非公開の S3 から CloudFront だけで配り、API の応答は2重に「覚えさせない」](design/network-and-aws.md#画面は非公開の-s3-から-cloudfront-だけで配りapi-の応答は2重に覚えさせない) |
|  | [ALB は CloudFront の出口からだけ受け、さらに秘密のヘッダーがなければ断る](design/network-and-aws.md#alb-は-cloudfront-の出口からだけ受けさらに秘密のヘッダーがなければ断る) |
|  | [API Gateway を直に呼んだ要求は、API が 403 にする](design/network-and-aws.md#api-gateway-を直に呼んだ要求はapi-が-403-にする) |
|  | [秘密の印は、1つの番号で3か所を一緒に作り直す](design/network-and-aws.md#秘密の印は1つの番号で3か所を一緒に作り直す) |
|  | [画面と API の入口を、従来型とサーバーレスの共通の部品にする](design/network-and-aws.md#画面と-api-の入口を従来型とサーバーレスの共通の部品にする) |
|  | [Lambda は VPC に入れず、鍵は環境変数に置かずに SSM から読む](design/network-and-aws.md#lambda-は-vpc-に入れず鍵は環境変数に置かずに-ssm-から読む) |
|  | [IAM の方針の「対象」は、決まった参照の形だけを許す（Terraform のファイルの検査）](design/network-and-aws.md#iam-の方針の対象は決まった参照の形だけを許すterraform-のファイルの検査) |
| [テスト・CI・開発の道具](design/development.md) | [GitHub Actions でテストを自動で流し、CI には最小の権限だけを渡す](design/development.md#github-actions-でテストを自動で流しci-には最小の権限だけを渡す) |
|  | [依存とイメージの脆弱性の検査は、別の CI にし、赤でも前からあるものはマージを止めない](design/development.md#依存とイメージの脆弱性の検査は別の-ci-にし赤でも前からあるものはマージを止めない) |
|  | [土台のイメージに古いまま入っている OS の部品は、Dockerfile で直った版へ上げるだけにする](design/development.md#土台のイメージに古いまま入っている-os-の部品はdockerfile-で直った版へ上げるだけにする) |
|  | [画面のテストの見本は、API の実際の応答から作る](design/development.md#画面のテストの見本はapi-の実際の応答から作る) |
|  | [同じ API のテストを、PostgreSQL と DynamoDB の両方で流す](design/development.md#同じ-api-のテストをpostgresql-と-dynamodb-の両方で流す) |
|  | [Hook のレビューの時刻は、呼び出しではなく結果の時刻で git と比べる](design/development.md#hook-のレビューの時刻は呼び出しではなく結果の時刻で-git-と比べる) |
|  | [1つの関数の分かれ道は10までにし、静的解析で戻らないようにする](design/development.md#1つの関数の分かれ道は10までにし静的解析で戻らないようにする) |
|  | [直した版がない部品の脆弱性は、公式のイメージの更新を待つ](design/development.md#直した版がない部品の脆弱性は公式のイメージの更新を待つ) |
