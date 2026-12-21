# ネットワークと AWS の構成

[設計判断の目次](../design-decisions.md)に戻る。

## nginx が /api/ を中継し、画面と API を同じオリジンにする

- **判断**：ブラウザが話す相手は nginx（8080番）だけ。`/api/` の下は nginx が API へ中継する。API には CORS（別のオリジンからの呼び出しを許す設定）を入れない
- **実際のコード**：`frontend/nginx.conf`

  ```nginx
  location /api/ {
      set $api_upstream http://api:8000;
      proxy_pass $api_upstream;
  ```

  API の側には CORS の設定を書かない
- **採らなかったら何が起きるか**：画面（8080）と API（8000）が別のオリジンになり、API に CORS の設定が要る。手早く `allow_origins=["*"]` のように緩めると、ほかのサイトの画面からも API を呼べて、応答を読まれる
- **外すと落ちるテスト**：`tests/web/nginx.test.mjs`「/api/ の下は、パスを変えずに API へ中継する」「/api/matrix をヘッダーなしで呼ぶと 401（nginx が API へ中継している）」。API に CORS を足すと `backend/tests/test_cors.py` の `test_api_does_not_allow_other_sites` が落ちる
- **車載ソフト開発に例えると**：外の診断機は、ゲートウェイ ECU とだけ話し、中の ECU には直接つながせない
- **ISO/SAE 21434・TARA**：攻撃の入口（攻撃面）を1つに絞る

## 中継のヘッダー（X-Forwarded-For）は nginx から来たときだけ信じる

- **判断**：nginx のアドレスを 172.30.0.10 に固定し、API（uvicorn）が X-Forwarded-For を信じる相手をそのアドレスだけにする
- **実際のコード**：`docker-compose.yml` の api の `FORWARDED_ALLOW_IPS: 172.30.0.10` と、web の `ipv4_address: 172.30.0.10`
- **採らなかったら何が起きるか**：
  - 何もしないと、監査ログの接続元がすべて nginx のアドレスになり、誰がどこから操作したかが分からない
  - 逆に「すべて信じる（`*`）」にすると、要求に `X-Forwarded-For: 203.0.113.9` と書くだけで、監査ログの接続元を好きな値に偽れる
- **外すと落ちるテスト**：`tests/web/nginx.test.mjs`「nginx 経由：X-Forwarded-For の嘘のアドレスも、nginx のアドレスも監査ログに残らない」「nginx 経由で保存：監査ログの ip は嘘のアドレスでも nginx のアドレスでもなく、nginx に届いた接続元」「nginx を通さずに API を呼んだとき（コンテナの中から）：X-Forwarded-For を信じない」
- **限界**：Docker Desktop では、接続元はネットワークの入口（172.30.0.1）に見える。CI では3層が動かないので見張れない
- **車載ソフト開発に例えると**：ゲートウェイ ECU が付けた送り元の情報だけを信じ、外の ECU が名乗る送り元は信じない
- **ISO/SAE 21434・TARA**：否認（Repudiation）への管理策。監査ログが信用できること

## nginx は決めた Host 名（127.0.0.1・localhost）だけに応答する

- **判断**：どの名前にも当たらない Host の要求は、既定の受け口で応答を返さずに接続を切る（444）
- **実際のコード**：`frontend/nginx.conf`

  ```nginx
  server {
      listen 80 default_server;
      server_name _;
      return 444;
  }
  ```

- **採らなかったら何が起きるか**：悪いサイト（evil.example）を開くと、そのサイトが自分の名前の行き先を 127.0.0.1 に付け替える。ブラウザは同じサイトだと思ったまま手元の 8080 番を呼び、応答を悪いサイトの画面が読める（DNS リバインディング）
- **外すと落ちるテスト**：`tests/web/nginx.test.mjs`の、Host が evil.example の要求には応答しないことの確かめ
- **限界**：API 自身は Host を確かめない。API の 8000 番は PC に公開しない（次の判断）ので、PC からの入口は、この守りのある nginx だけ
- **車載ソフト開発に例えると**：診断の要求を、決めた送り先アドレスのものだけ受け付け、ほかは応答せずに捨てる
- **ISO/SAE 21434・TARA**：なりすまし（Spoofing）への管理策

## API（8000番）は PC に公開せず、入口は画面の 8080 番だけにする

- **判断**：compose では API に `ports` を書かない。画面のコンテナ（nginx）からは同じネットワークの中で `api:8000` につながる
- **実際のコード**：`docker-compose.yml`

  ```yaml
  # 入口は画面の http://127.0.0.1:8080 だけ。API（8000番）は PC に公開しない。
  ```

- **採らなかったら何が起きるか**：ブラウザで悪いページを開くと、そのページが DNS の付け替え（名前の行き先を途中で 127.0.0.1 に変える攻撃）で PC の 8000 番の API を呼べる。画面の入口（nginx）が確かめる Host 名の決まりを通らずに API に届く
- **外すと落ちるテスト**：`tests/compose/compose.test.mjs` の「PC に公開するポート」（API を公開する、空いた番号で公開する、などの書き換えで落ちる）
- **残るリスク**：API だけを PC で直に動かすとき（開発の手順）は 8000 番が開く
- **車載ソフト開発に例えると**：診断の口を外に出さず、ゲートウェイの ECU だけを外とつなぐ
- **ISO/SAE 21434・TARA**：攻撃の入口（アタックサーフェス）を減らす

## RDS をプライベートサブネットに置き、決めた SG からだけ接続を許す

- **判断**：RDS に公開の IP を付けない。インターネットへの道（IGW・NAT）のないサブネットにだけ置く。5432 番は、API の EC2 の SG と、接続の確かめ用の SG からだけ受ける（IP の範囲では許さない）
- **実際のコード**：`infra/classic/rds.tf`、`infra/classic/security.tf`

  ```hcl
  publicly_accessible    = false # 外から見えない（公開の IP を付けない）
  ...
  referenced_security_group_id = aws_security_group.app.id
  from_port                    = 5432
  ```

- **採らなかったら何が起きるか**：DB がインターネットから接続を受け、世界中からパスワードの総当たりを受ける。PostgreSQL の弱点が見つかれば、ログインせずに攻撃される。IP の範囲で許すと、同じ VPC の別の機械からも入れる
- **外すと落ちるテスト**：`infra/classic/tests/network_db.tftest.hcl` の `rds_in_private_subnets_only`・`security_groups`。`tests/infra/guardrails.test.mjs`（`publicly_accessible = true` や 0.0.0.0/0 を書くと見つかる。Hook `guard-aws-cost` も書く時点で止める）
- **車載ソフト開発に例えると**：鍵を持つ HSM を外部の CAN につながず、決まったゲートウェイの ECU からだけ話せるようにする
- **ISO/SAE 21434・TARA**：攻撃の経路（attack path）を減らす。攻撃の実現可能性の評価で「ネットワークから届く」を「隣の機械から」に下げる

## DB のパスワードを Terraform の記録（state）に残さない

- **判断**：パスワードは apply のたびにその場で作る乱数（ephemeral）にし、RDS と SSM Parameter Store には書き込み専用の値（`password_wo`・`value_wo`）で渡す。SSM は RDS のあとに作り、RDS が作り直されたら SSM も作り直す
- **実際のコード**：`infra/classic/rds.tf`

  ```hcl
  ephemeral "random_password" "db" {
  ...
  password_wo         = ephemeral.random_password.db.result
  ...
  value_wo         = ephemeral.random_password.db.result
  ...
    replace_triggered_by = [aws_db_instance.main.id]
  ```

- **採らなかったら何が起きるか**：普通の `password` で渡すと、state のファイルに平文で残る。state を共有の場所やバックアップに置いた時点で、DB のパスワードが漏れる。順番を決めないと、RDS の作成が失敗しても SSM だけ新しいパスワードになり、API が接続できなくなる
- **外すと落ちるテスト**：`infra/classic/tests/network_db.tftest.hcl` の `password_not_in_state`、`tests/infra/guardrails.test.mjs`（`password =`・`value =` を書くと見つかる。SSM の順番の指定がなければ見つかる）
- **守れていないこと**：state にパスワードがないことを、実際の state を開いて確かめてはいない（state は秘密情報として開かない決まりのため。書き方で止める）。ずれたときの戻し方は `/aws-session` の終了の 4
- **車載ソフト開発に例えると**：鍵を書き込むツールが、書き込んだ鍵の値をログに残さない
- **ISO/SAE 21434・TARA**：資産「DB の認証情報」の機密性。漏えいの経路（開発の記録）を断つ

## EC2 への接続に SSH ではなく Systems Manager（Session Manager）を使う

- **判断**：EC2 の 22 番は開けない。中に入るときは Session Manager（AWS の画面・CLI から、IAM の権限で入る）。EC2 の受け付けは、ALB からの 8000 番だけ
- **実際のコード**：`infra/classic/iam.tf`、`infra/classic/ec2.tf`

  ```hcl
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
  ...
  # 受け付けは SG で ALB からの 8000 番だけ。22 番は開けず、入るのは Session Manager。
  ...
      http_tokens                 = "required" # IMDSv2（トークンが要る形）だけ
  ```

- **採らなかったら何が起きるか**：22 番を開けると、公開の IP に世界中からパスワード・鍵の総当たりが来る。鍵のファイルを PC に置き、なくしたり漏れたりしたときの入れ替えも要る。だれがいつ入ったかも、Session Manager の記録のようには残らない
- **外すと落ちるテスト**：`infra/classic/tests/app_alb.tftest.hcl` の `app_and_alb_rules`（EC2 の受け付けが ALB からの 8000 番だけ）・`ec2`（IMDSv2）・`iam`。`tests/infra/guardrails.test.mjs`（22 番・0.0.0.0/0 の受け付けを書くと見つかる）
- **車載ソフト開発に例えると**：量産の ECU の JTAG を閉じ、診断は認証つきの診断のセッション（UDS の 0x27・0x29）だけで入れるようにする
- **ISO/SAE 21434・TARA**：攻撃の経路（遠隔の保守の口）を減らす。入った記録を残す

## 構成を Terraform で作り、その日のうちに destroy する

- **判断**：AWS のものは全部 Terraform で作る。AWS を使う日は `/aws-session` の手順で、作る前に plan の一覧と費用を人が確かめ、終わったら destroy して、Terraform の外に残りやすいもの（ENI・CloudFront・S3・SSM など）が 0 であることを確かめる
- **実際のコード**：`.claude/skills/aws-session/SKILL.md`（終了の手順の 1・2）、`infra/modules/web_front/main.tf`

  ```hcl
  force_destroy = true # 画面のファイルが入ったままでも destroy で消す（消し残しを防ぐ）
  ```

- **採らなかったら何が起きるか**：画面で作ったものは消し忘れやすく、ALB・RDS・公開の IPv4 は動いている時間だけ課金されるので、クレジットが減り続ける（完了条件6「請求 0円」が守れない）。同じ構成を作り直せず、AWS 従来型とサーバーレスの比べもできない
- **外すと落ちるテスト**：`infra/modules/web_front/tests/web_front.tftest.hcl` の `s3_bucket`（`force_destroy`）。消し残しの確かめは `/aws-session` の手順で、テストではない
- **費用の実績**：作ってから消すまで約34分で、クレジットの減りは $0.05
- **車載ソフト開発に例えると**：HIL の試験台の配線と設定を手順書とスクリプトで組み、試験が終わったら元に戻す。だれがやっても同じ台になる
- **ISO/SAE 21434・TARA**：構成管理（第5・6章の、作ったものの記録と再現）

## EC2 は決めたコミット（40 文字の SHA）を取り出して API を作る

- **判断**：EC2 の起動の手順は、ブランチ名ではなく、変数で渡したコミットの SHA（小文字の 40 文字）を取り出してコンテナを作る。形が違えば plan の時点で止める
- **実際のコード**：`infra/classic/variables.tf`

  ```hcl
  variable "app_git_ref" {
  ...
      condition     = can(regex("^[0-9a-f]{40}$", var.app_git_ref))
  ```

- **採らなかったら何が起きるか**：ブランチ名で取り出すと、同じ apply でも、いつ起動したかで違う版が動く。どの版を AWS で確かめたのか、記録から分からない。CI が緑でない版が動くこともある
- **外すと落ちるテスト**：`infra/classic/tests/app_alb.tftest.hcl` の `git_ref_rejects_39`・`git_ref_rejects_41`・`git_ref_rejects_upper`・`git_ref_rejects_branch`
- **車載ソフト開発に例えると**：ECU に書き込むソフトを、ビルドの番号とハッシュで決める（「最新のもの」では書き込まない）
- **ISO/SAE 21434・TARA**：構成の識別（どの版で検証したか）。検証の証拠と、動いた版を結びつける

## 画面は非公開の S3 から CloudFront だけで配り、API の応答は2重に「覚えさせない」

- **判断**：S3 は公開しない（公開を止める4つの設定、CloudFront の OAC からだけ読める）。CloudFront の `/api/*` はキャッシュしない設定（CachingDisabled）にし、API の側でも全部の応答に `Cache-Control: no-store` を付ける。エラーの応答の差し替え（404 を画面のファイルにする設定）は使わない
- **実際のコード**：`infra/modules/web_front/main.tf`、`backend/app/cache_control.py`

  ```hcl
  block_public_acls       = true
  block_public_policy     = true
  ...
  cache_policy_id = local.cache_policy_ids["Managed-CachingDisabled"] # 公式の番号
  ...
  # エラーの応答の差し替え（custom_error_response）は書かない：API の 404 が画面の 200 に化ける（D5）
  ```

- **採らなかったら何が起きるか**：S3 を公開すると、CloudFront の IP の制限を通らずに画面のファイルを読まれる。`/api/*` をキャッシュすると、メーカーの `/api/matrix`（全社の承認済みの内容）が覚えられ、同じ住所を呼んだサプライヤに返る。CloudFront の設定は1か所の誤りで崩れるので、API の側でも言っておく。404 を差し替えると、他社のデータの 404 が「200 と画面」に化け、テストの前提（他社は 404）が崩れる
- **外すと落ちるテスト**：`infra/modules/web_front/tests/web_front.tftest.hcl` の `s3_bucket`・`s3_bucket_policy`・`distribution`（CachingDisabled・差し替えなし）。`backend/tests/test_cache_control.py` の C1・C2・C4・C5（middleware を外すと 11 件、入口の前の住所の処理を外すと 2 件が落ちた）
- **車載ソフト開発に例えると**：ゲートウェイ ECU が中継する診断の応答を、ゲートウェイの中に保存しない。保存の禁止を、ゲートウェイの設定と応答する ECU の両方で言う
- **ISO/SAE 21434・TARA**：情報の漏えい（機密性）の脅威シナリオへの管理策を、独立した2つに分ける（1つの設定の誤りで守りが消えない）

## ALB は CloudFront の出口からだけ受け、さらに秘密のヘッダーがなければ断る

- **判断**：ALB の SG は、AWS が持つ「CloudFront の出口の一覧」（prefix list）からの 80 番だけを受ける。そのうえで、CloudFront が付ける秘密のヘッダー（`X-Origin-Verify`）が合うときだけ API に渡し、合わなければ 403
- **実際のコード**：`infra/classic/security.tf`、`infra/classic/alb.tf`

  ```hcl
  prefix_list_id    = data.aws_ec2_managed_prefix_list.cloudfront.id
  ...
  condition {
    http_header {
      http_header_name = "X-Origin-Verify"
      values           = [module.web_front.origin_secret] # 値は部品（infra/modules/web_front/main.tf の random_password.origin_secret）で作る
    }
  }
  ```

- **採らなかったら何が起きるか**：ALB の住所を直接呼ばれると、CloudFront の IP の制限と守りのヘッダーを通らずに API に届く。CloudFront の出口の一覧だけだと、ほかの人が自分の CloudFront を作って同じ ALB を指せば届くので、秘密のヘッダーで自分の CloudFront からだけにする
- **外すと落ちるテスト**：`infra/classic/tests/cloudfront.tftest.hcl` の `alb_only_from_cloudfront`・`alb_secret_header`、`infra/classic/tests/app_alb.tftest.hcl` の `alb_ingress`（IPv6 の範囲に変えると落ちることも確かめた）
- **守れていないこと**：秘密のヘッダーの値は state に残る（CloudFront と ALB の両方に同じ値が要るため）。監査ログの接続元の IP が、使う人の IP ではなく CloudFront の拠点の IP になる（受け入れた残るリスク）
- **車載ソフト開発に例えると**：中央ゲートウェイの後ろの ECU は、ゲートウェイからのフレームだけを受け、さらに SecOC の MAC が合うフレームだけを処理する
- **ISO/SAE 21434・TARA**：なりすまし（Spoofing）への管理策を、経路（ネットワーク）と内容（ヘッダー）の2段にする

## API Gateway を直に呼んだ要求は、API が 403 にする

- **判断**：CloudFront が要求に秘密の値（`X-Origin-Verify`）を付け、API がそれを確かめる。ない・違う・2つある要求は、死活確認も含めてどの道でも 403。Lambda は、値の置き場所の設定がなければ起動しない
- **実際のコード**：`backend/app/origin_verify.py`、値の置き場所は `infra/serverless/ssm.tf`

  ```python
  values = [value for name, value in scope["headers"] if name == HEADER]
  if len(values) == 1 and hmac.compare_digest(values[0], self._expected):
      await self.app(scope, receive, send)
      return
  ```

- **採らなかったら何が起きるか**：API Gateway の住所はインターネットのだれからでも届く（従来型の ALB のように、受け付ける相手をセキュリティグループで絞れない）。住所を知った人は、CloudFront の関数の IP の絞り込みを通らずに、ログインの API へパスワードの総当たりを送れる
- **従来型との違い**：従来型は ALB の規則が断るので、違う要求は API に届かない。サーバーレスは、断るためにも Lambda が1回動く
- **外すと落ちるテスト**：`backend/tests/test_origin_verify.py`（確かめの部品を外すと14件、値を比べないと7件が落ちた）
- **AWS での結果**：API Gateway を直に呼ぶと、死活確認・ログイン・`/docs`・`/` のすべてが 403。CloudFront の住所からは通しの確かめ18項目がすべて OK
- **車載ソフト開発に例えると**：ゲートウェイ ECU を通った通信だけに付く認証の値を、受ける側の ECU でも確かめる（SecOC に近い考え方。ただし、値は要求ごとに変わらない固定の値なので、漏れたら使い回される）
- **ISO/SAE 21434・TARA**：攻撃の経路（CloudFront を通らない道）を塞ぐ管理策。だれが呼んだかは示さないので、認証（JWT）の代わりにはならない

## 秘密の印は、1つの番号で3か所を一緒に作り直す

- **判断**：印の値は CloudFront・SSM・動いている Lambda の3か所にある。`origin_verify_version` を1つ上げれば、3か所が一緒に新しくなる。JWT の鍵も、番号を上げると Lambda が読み直す
- **実際のコード**：`infra/modules/web_front/main.tf`（`keepers`）、`infra/serverless/web.tf`・`ssm.tf`・`lambda.tf`

  ```hcl
  keepers = { version = var.origin_secret_version }                      # CloudFront が付ける値
  value_wo_version = var.origin_verify_version                           # SSM の値
  ORIGIN_VERIFY_VERSION = aws_ssm_parameter.origin_verify.value_wo_version # Lambda に読み直させる
  ```

- **採らなかったら何が起きるか**：値が漏れて作り直したとき、どれか1つが古いまま残る。CloudFront だけ新しいと、正しい利用者まで全部 403 になる。JWT の鍵だけ新しくしても、動いている Lambda は古い鍵を持ち続け、漏れた鍵で作ったトークンが通り続ける
- **外すと落ちるテスト**：`terraform test` の `origin_verify_version`・`jwt_secret_version`（サーバーレス）、`origin_secret_version`（部品）
- **残るリスク**：作り直した直後は、CloudFront の全部の拠点に新しい値が届くまで 403 になる要求がある見込み（確かめていない）
- **車載ソフト開発に例えると**：鍵の更新で、送る側と受ける側の ECU の鍵の版を同時に切り替える。片方だけ変えると、正しい通信も認証に失敗する
- **ISO/SAE 21434・TARA**：鍵の管理（漏れたときに作り直せること）と、可用性（作り直しで自分を締め出さないこと）

## 画面と API の入口を、従来型とサーバーレスの共通の部品にする

- **判断**：S3 ＋ CloudFront の Terraform を `infra/modules/web_front` に移し、2つの構成から呼ぶ。渡す値は違いだけ（名前の前置き・API の行き先・HTTP か HTTPS か・渡すヘッダーの設定・IP）
- **採らなかったら何が起きるか**：同じ設定を2か所に書き写す。片方だけ直すと、もう片方の S3 が公開のままになる、API の応答を覚えてしまう（他社のデータが別の人に見える）などの差に気づきにくい
- **気をつけたこと**：従来型の資源の名前が変わるので、`moved`（前の名前と新しい名前の対応）を書いた。書かないと、動いている構成では消して作り直しになる
- **外すと落ちるテスト**：部品の `infra/modules/web_front/tests/web_front.tftest.hcl`（14件）、つなぎの `infra/classic/tests/cloudfront.tftest.hcl`、`tests/infra/web-front-module.test.mjs`（`moved` がない・従来型に資源が残ると落ちる）
- **残るリスク**：管理された設定は公式の番号で指す（取り違えるとテストが落ちる）。番号がどのアカウントでも同じとは、公式の資料に書いていない
- **車載ソフト開発に例えると**：車種ごとにソフトを写さず、共通の部品にして、違いはパラメータで渡す
- **ISO/SAE 21434・TARA**：同じ管理策を1か所に置き、片方だけ弱くなることを防ぐ

## Lambda は VPC に入れず、鍵は環境変数に置かずに SSM から読む

- **判断**：Lambda は VPC（AWS の中の閉じたネットワーク）に入れない。DynamoDB・SSM・ログには AWS の公開の入口で届く。JWT の鍵は SSM に暗号化して置き、Lambda の環境変数には「置き場所の名前」だけを渡して、起動のときに1回読む
- **実際のコード**：`backend/app/lambda_handler.py`（CloudFront を通った印も同じ読み方）、`infra/serverless/lambda.tf`（`JWT_SECRET_KEY_PARAMETER`）

  ```python
  for env, field in FROM_SSM.items():
      name = os.environ.get(env)
      if name:
          ssm = ssm or boto3.client("ssm")
          res = ssm.get_parameter(Name=name, WithDecryption=True)
          values[field] = res["Parameter"]["Value"]
  ```

- **採らなかったら何が起きるか**：VPC に入れると、DynamoDB・SSM に届くために NAT Gateway（時間で課金。費用ゼロのガードレールで禁止）か、有料の入口が要る。鍵を環境変数に値で置くと、Lambda の画面や Terraform の状態のファイルに見え、見た人がだれのトークン（ログインの印）でも作れる
- **外すと落ちるテスト**：`backend/tests/test_lambda_handler.py` の `test_jwt_key_is_read_from_ssm`（実装の前に落ちることを確かめた）。`infra/serverless/tests/serverless.tftest.hcl` の `lambda_settings`（VPC に入れない・環境変数に `JWT_SECRET_KEY` がない）
- **車載ソフト開発に例えると**：鍵をソフトの中に書かず、HSM（鍵を守る専用の回路）に置き、起動のときに鍵の番号で使う
- **ISO/SAE 21434・TARA**：鍵の機密性（鍵の管理）。費用の面では、常に動いているもの（NAT Gateway）を作らない

## IAM の方針の「対象」は、決まった参照の形だけを許す（Terraform のファイルの検査）

- **判断**：Terraform のファイルの検査（`tests/infra/guardrails.test.mjs`）で、IAM の方針の `Resource`（権限を使ってよい相手）は、決まった参照の形だけを許す。サーバーレスは DynamoDB の2つの表・その索引・SSM のパラメータ・ログの置き場所、従来型は SSM のパラメータだけ。変数・関数・名前の文字列・`local` で渡す書き方は違反にする。方針の文字列に `\`（`\u002a` などの別の書き方）があれば、それだけで違反にする。heredoc（文書をそのまま埋める書き方）の終わりの印は、Terraform の名前の決まり（`-` や日本語も使える）で読む
- **実際のコード**：`tests/infra/guardrails.test.mjs`

  ```js
  const SERVERLESS_RESOURCE =
    /^(aws_dynamodb_table\.(main|audit)\.arn|"\$\{aws_dynamodb_table\.main\.arn\}\/index\/GSI\d+"|aws_ssm_parameter\.\w+\.arn|"LOG_STREAMS")$/;
  const CLASSIC_RESOURCE = /^aws_ssm_parameter\.\w+\.arn$/;
  ```

- **採らなかったら何が起きるか**：
  - 「`*` を書いていないか」だけを見ると、`locals { all = "*" }` と書いて `Resource = [local.all]` で渡すと通る。EC2 の役割が、全部のパラメータ（DB の持ち主のパスワードも）を読めるようになる
  - 監査ログの表を `"${aws_dynamodb_table.main.arn}-audit"` のように名前の文字列で指すと、「監査ログの表に書き換えの権限を渡さない」確かめを通り抜け、Lambda から監査ログを書き換えられる
  - `"\u002a"` は Terraform では `*` と同じ意味になるが、文字としては `*` がないので見逃す
  - 終わりの印に `-` を含む heredoc（`<<END-POLICY`）を読めないと、そのあとのブロックが全部、検査から消える
- **外すと落ちるテスト**：`tests/infra/guardrails.test.mjs` の「別の書き方で通り抜けない（残りの4つ）」の R1〜R8（対象の形）・E1〜E5（`\` の書き方）・P1〜P8（管理ポリシーの名前）・H1〜H5（heredoc の印）。守りを1つずつ外して、それぞれ落ちることを確かめた
- **守れていないこと・残るリスク**：文字で読む検査なので、Terraform が実際に作る値（plan の結果）までは見ない。`terraform test` の偽のプロバイダの検査と2重にしている
- **車載ソフト開発に例えると**：MISRA C の検査で「禁止の関数名を探す」だけでなく、マクロや関数ポインタで呼ぶ別の書き方も止める。許す書き方を表で決めておき、表にないものは全部違反にする
- **ISO/SAE 21434・TARA**：最小の権限（権限の昇格の脅威への対策）。検査の抜けを、攻撃者の書き方で1つずつ確かめるのは、侵入テストの考え方と同じ
