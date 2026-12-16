# 設計判断と、採らなかった場合に起きること

計画書 第6章・第8章。各スプリントの最後に、Claude が `/design-decisions` の手順で、そのスプリントの判断を**実際のコードを例に**説明し直し、下の「スプリントごとの説明」に足す。途中で変えた判断も追加する（元の行は消さず「変更：日付・理由」を足す）。

## 予定している判断（計画書 第8章）

| スプリント | 設計判断 | 採らなかったら起きること |
| --- | --- | --- |
| 1 | テーブルの変更を Alembic で管理する | 手作業の ALTER だと、ローカルと AWS でテーブルの形がずれ、移行時に API が起動しない。どの変更がいつ入ったかも追えない |
| 1 | 承認済みの版は上書きせず、新しい版を作る | メーカーが確認した内容が後から黙って変わり、「いつ、何を確認したのか」を説明できない |
| 2 | nginx が /api を中継し、画面と API を同じオリジンにする | CORS の設定が必要になる。緩く設定すると、別のサイトからログイン中のユーザーとして API を呼ばれる可能性がある |
| 2 | パスワードを bcrypt でハッシュ化する | DB が漏れたとき、全員のパスワードがそのまま読める。他のサービスでの使い回しも破られる |
| 3 | 全 API で、ログインユーザーの会社でデータを絞り込む | URL の ECU の ID を書き換えるだけで、他社の対策状況が読める（IDOR）。サプライヤ間で機密が漏れる |
| 3 | 他社のデータには 403 ではなく 404 を返す | 403 だと「その ID の ECU は存在する」と分かり、ID を順に試すだけで他社の ECU の数が推測できる |
| 3 | 状態の変更を API 側で検証する | 画面のボタンを隠すだけだと、API を直接呼べば承認を飛ばしたり、承認済みの版を書き換えたりできる |
| 3 | 申請者本人は承認できない（職務分離） | 1人で入力と承認ができ、承認が形だけになる。誤りや不正を社内で止められない |
| 3 | コメントも会社で絞り込む | 対策状況を守っても、コメント API から他社の質問や回答（弱点の説明など）が漏れる |
| 4 | GitHub Actions でテストを自動実行する | 他社データが見えるような変更が入っても、AWS に載せるまで気づかない |
| 4 | RDS をプライベートサブネットに置き、EC2 からだけ接続を許す | DB がインターネットから直接接続を受け、パスワードの総当たりを受ける |
| 5 | EC2 への接続に SSH ではなく Systems Manager を使う | 22番ポートを開けると世界中から総当たりを受ける。鍵ファイルの管理も必要になる |
| 5 | 構成を Terraform で作り、終わったら destroy する | 画面で作ったリソースの消し忘れでクレジットが減り続ける。同じ構成を作り直せない |
| 5・6 | DynamoDB は画面の読み方から先にキーを決める | RDB と同じ感覚でテーブルを作ると、一覧表示のたびに全件読み出し（Scan）になり、遅く、無料枠も早く消費する |

## スプリントごとの説明

### スプリント1（2026-11-22〜11-24。SC3-2・8・9）

2026-11-25 にオーナーが承認した。

#### 1. テーブルの変更を Alembic で管理する

- **判断**：テーブルの形は、手で ALTER せず、Alembic の変更履歴（`backend/alembic/versions/`）だけで変える
- **実際のコード**：`backend/alembic/versions/2026_11_22_1946-3abdc64d9531_create_tables.py`（9つのテーブルと制約を作る1つ目の変更履歴）。モデル（`backend/app/models.py`）と変更履歴がずれていないかを、テストで毎回比べる
- **採らなかったら何が起きるか**：手元で `ALTER TABLE` を打って直すと、AWS の RDS（Day 12）には同じ変更が入らない。API は起動するが、その列を読むところで落ちる。どの変更がいつ入ったかも追えない
- **外すと落ちるテスト**：`tests/test_migrations.py::test_models_match_migrations`（モデルだけを変えて変更履歴を作り忘れると落ちる）、`test_downgrade_base_then_upgrade_again`
- **車載ソフト開発に例えると**：ECU の不揮発メモリのレイアウト変更を、変換の手順（マイグレーション）つきで版管理するのと同じ
- **ISO/SAE 21434**：構成管理（変更を追える状態にしておく）

#### 2. 承認済みの版は上書きせず、新しい版を作る

- **判断**：承認済みの版に保存すると、その版は変えずに「版＋1」の下書きを作り、承認済みの入力を写す
- **実際のコード**：`backend/app/api/ecus.py:227` の `new_version`

  ```python
  last = db.scalar(select(func.max(Assessment.version)).where(Assessment.ecu_id == ecu_id))
  draft = Assessment(ecu_id=ecu_id, version=(last or 0) + 1, status="draft")
  ```

  DB でも、作業中の版は1つの ECU に1つまで（`backend/app/models.py:181` の `uq_assessments_one_open_per_ecu`）
- **採らなかったら何が起きるか**：サプライヤが承認済みの版を書き換えると、メーカーが確認した内容が、黙って変わる。監査で「11/1 に何を確認したか」を問われても、もう答えられない
- **外すと落ちるテスト**：`tests/test_api_ecus.py::test_save_on_approved_creates_new_version_and_keeps_approved`、`tests/test_constraints.py::test_only_one_open_version_per_ecu`
- **車載ソフト開発に例えると**：リリースしたソフトの版は書き換えず、直しは新しい版番号で出す
- **ISO/SAE 21434**：サイバーセキュリティの証拠（作業成果物）を、変えられない形で残す

#### 3. 他社の ECU には 403 ではなく 404 を返す

- **判断**：自社の ECU かを、ECU を探す条件に入れる。他社の ECU も、存在しない番号も、同じ 404 にする
- **実際のコード**：`backend/app/deps.py:66` の `own_ecu`

  ```python
  select(Ecu).where(Ecu.id == ecu_id, Ecu.supplier_id == user.company_id)
  ...
  raise HTTPException(status.HTTP_404_NOT_FOUND, detail="見つかりません")
  ```

- **採らなかったら何が起きるか**：まず ECU を番号だけで探すと、URL の番号を1つずつ変えて GET するだけで、他社の対策状況が読める（IDOR：番号を書き換えて他人のデータを読む攻撃）。探してから 403 を返すと、読めはしないが「その番号の ECU はある」と分かる。番号を順に試せば、他社の ECU の数を数えられる
- **外すと落ちるテスト**：`tests/test_api_ecus.py::test_get_other_company_ecu_is_404_same_as_missing`、`test_other_company_any_role_any_state_is_404`
- **車載ソフト開発に例えると**：診断で、セキュリティアクセスの前は「その DID は存在しない」と同じ否定応答を返し、何が入っているかを明かさない
- **ISO/SAE 21434・TARA**：脅威「他社の機密の漏えい（情報の開示）」に対する管理策

#### 4. 職務分離などの決まりを、API だけでなく DB の制約でも守る

- **判断**：「申請者本人は承認できない」「差し戻しには理由が必須」を、DB の CHECK 制約にも書く
- **実際のコード**：`backend/app/models.py:163`

  ```python
  CheckConstraint("approved_by <> submitted_by", name="separation_of_duties"),
  ```

- **採らなかったら何が起きるか**：API の確かめだけだと、あとで足す API（Day 8 の承認）で確かめを書き忘れたとき、1人で入力して承認できてしまう。DB の制約があれば、書き忘れても保存の時点で止まる
- **外すと落ちるテスト**：`tests/test_constraints.py::test_submitter_cannot_approve_own_version`、`test_submitter_cannot_approve_own_version_by_update`、`test_reject_requires_reason`
- **車載ソフト開発に例えると**：ソフトの確かめに加えて、ハードの保護（書き込み禁止の領域）でも守る多重の防御
- **ISO/SAE 21434**：多層防御（1つの管理策が抜けても、次で止める）

#### 5. 仮の本人確認は、既定で無効にする（新しく決めた判断。SC3-9）

- **判断**：ログイン（Day 6）の前に画面と API を試すための仮の本人確認（ヘッダー `X-Dev-User-Id`）は、設定 `DEV_AUTH_ENABLED` を明示的に true にしたときだけ使える。有効なら起動時に警告を出す
- **実際のコード**：`backend/app/config.py:31` の `dev_auth_enabled: bool = False`、`backend/app/deps.py:44`

  ```python
  if not settings.dev_auth_enabled or x_dev_user_id is None:
      raise unauthorized
  ```

- **採らなかったら何が起きるか**：既定で有効だと、AWS に載せたときに設定し忘れれば、ヘッダーに番号を書くだけで、誰でもどの会社の人にもなりすませる
- **外すと落ちるテスト**：`tests/test_auth_dev.py::test_dev_auth_is_disabled_by_default`、`test_disabled_dev_auth_rejects_valid_header`
- **車載ソフト開発に例えると**：開発用のデバッグポートを、量産では既定で閉じておく
- **ISO/SAE 21434**：開発用の機能を、製品の状態で無効にする（量産前の無効化の確認）
- **変更：2026-11-25・SC3-12**：本物のログイン（JWT）ができたので、仮の本人確認は**設定ごと消した**（無効にして残すより、消したほうが「誤って有効にする」余地がない）。消し残しは `tests/test_auth.py::test_dev_auth_setting_is_gone`・`test_no_dev_auth_left_in_repository` が見張る

#### 6. AWS の CLI は、長く使うアクセスキーではなく `aws login` で使う（新しく決めた判断）

- **判断**：計画は「練習用の IAM ユーザー（MFA あり）＋アクセスキー」だった。2026-11-24 にオーナーが、CLI の認証を `aws login`（コンソールのサインインから、一時的な認証情報をもらう方法）にすると決めた。IAM ユーザー SC3_01 と MFA は計画のまま
- **実際のコード**：なし（手元の設定 `%UserProfile%\.aws` だけ。リポジトリには入れない）。確かめ：`aws sts get-caller-identity` の Arn が `user/SC3_01`（SC3-2 のコメント）
- **採らなかったら何が起きるか**：期限のないアクセスキーが手元のファイルに平文で残る。漏れると、気づいて無効にするまで、誰でも練習用のアカウントでリソースを作れる（費用ゼロの決まりも破られる）
- **外すと落ちるテスト**：テストなし（手元の認証の設定のため）。Terraform がこの認証で動くかは、Day 12 の前に公式の資料で確かめる
- **車載ソフト開発に例えると**：固定の鍵を焼き込むのではなく、セッションごとに鍵を配る
- **ISO/SAE 21434**：鍵の管理（鍵の寿命を短くし、漏えいの影響を小さくする）

### スプリント2（2026-11-25〜11-27。SC3-10・11・12・26・29・31）

#### 1. nginx が /api/ を中継し、画面と API を同じオリジンにする

- **判断**：ブラウザが話す相手は nginx（8080番）だけ。`/api/` の下は nginx が API へ中継する。API には CORS（別のオリジンからの呼び出しを許す設定）を入れない
- **実際のコード**：`frontend/nginx.conf:42`

  ```nginx
  location /api/ {
      set $api_upstream http://api:8000;
      proxy_pass $api_upstream;
  ```

  backend には CORS の設定がない（`backend/app` に CORSMiddleware がないことを 2026-11-26 に確かめた）
- **採らなかったら何が起きるか**：画面（8080）と API（8000）が別のオリジンになり、API に CORS の設定が要る。手早く `allow_origins=["*"]` のように緩めると、ほかのサイトの画面からも API を呼べて、応答を読まれる
- **外すと落ちるテスト**：`tests/web/nginx.test.mjs`「/api/ の下は、パスを変えずに API へ中継する」「/api/matrix をヘッダーなしで呼ぶと 401（nginx が API へ中継している）」。CORS を足したら落ちるテストは**なし**（2026-11-26 にオーナーが足すと決め、SC3-42 にした）
- **車載ソフト開発に例えると**：外の診断機は、ゲートウェイ ECU とだけ話し、中の ECU には直接つながせない
- **ISO/SAE 21434・TARA**：攻撃の入口（攻撃面）を1つに絞る

#### 2. パスワードは bcrypt のハッシュだけを DB に置く

- **判断**：パスワードは pwdlib の bcrypt でハッシュにしてから保存する。平文はどこにも残さない
- **実際のコード**：`backend/app/security.py:23`

  ```python
  _hasher = PasswordHash((BcryptHasher(),))
  ```

- **採らなかったら何が起きるか**：DB の中身（バックアップを含む）が漏れると、全員のパスワードがそのまま読める。同じパスワードをほかのサービスで使っていれば、そちらも破られる。bcrypt は1回の計算をわざと遅くしてあるので、漏れても総当たりに時間がかかる
- **外すと落ちるテスト**：`tests/test_api_auth.py::test_seed_with_password_sets_bcrypt_hash_for_everyone`
- **車載ソフト開発に例えると**：セキュリティアクセスの鍵そのものを ECU に置かず、照合用の値だけを置く
- **ISO/SAE 21434・TARA**：認証情報の漏えい（情報の開示）への管理策

#### 3. ログインの失敗は、理由によらず同じ 401 で、照合も必ず1回（新しく決めた判断。SC3-12）

- **判断**：メールアドレスがない・パスワード違い・無効な利用者・長すぎるパスワードのどれでも、同じ 401 と同じ文を返す。利用者がいなくても、ダミーのハッシュと照合してから断る
- **実際のコード**：`backend/app/security.py:52` の `verify_password`

  ```python
  target = password_hash if (usable and fits) else _dummy_hash()
  ```

- **採らなかったら何が起きるか**：「利用者がいない」ときに照合を飛ばすと、応答が速くなる。メールアドレスを次々に送って応答の速さを比べれば、どのアドレスが登録されているかが分かり、総当たりの的を絞られる
- **外すと落ちるテスト**：`tests/test_api_auth.py::test_failures_are_all_the_same_401`（7通りの失敗で、応答と照合の回数が同じことを確かめる）、`test_dummy_hash_is_ready_when_app_starts`
- **車載ソフト開発に例えると**：C 言語で、`memcmp` のように途中で抜ける比較だと、比較の時間から一致した長さが漏れる。だから時間が一定の比較を使う
- **ISO/SAE 21434・TARA**：サイドチャネル（応答の時間）からの情報の開示への管理策

#### 4. トークン（JWT）はメモリーにだけ置く（新しく決めた判断。SC3-12）

- **判断**：ログインで受け取ったトークンは、画面の部品の状態（メモリー）にだけ置く。sessionStorage・localStorage・Cookie・URL には書かない。再読み込みでログインし直しになるのは受け入れる
- **実際のコード**：`frontend/src/App.tsx:38`（「トークンはこの部品の状態（メモリー）だけに置く」）
- **採らなかったら何が起きるか**：
  - localStorage に置くと、画面に悪いスクリプトが1つ入っただけで（XSS）、トークンを読まれて持ち出される
  - Cookie に置くと、ブラウザが自動で付けて送るので、DNS の付け替えの攻撃やほかのサイトからの要求に、本人確認が付いてしまう（下の判断6の害が大きくなる）
- **外すと落ちるテスト**：`frontend/src/App.test.tsx`「トークンをブラウザの保存場所・Cookie・URL・履歴に書かない」
- **車載ソフト開発に例えると**：セッションの鍵を RAM にだけ置き、電源を切れば消える（不揮発メモリには書かない）
- **ISO/SAE 21434・TARA**：認証情報の持ち出し（なりすまし）への管理策

#### 5. 中継のヘッダー（X-Forwarded-For）は nginx から来たときだけ信じる（新しく決めた判断。SC3-26）

- **判断**：nginx のアドレスを 172.30.0.10 に固定し、API（uvicorn）が X-Forwarded-For を信じる相手をそのアドレスだけにする
- **実際のコード**：`docker-compose.yml` の api の `FORWARDED_ALLOW_IPS: 172.30.0.10` と、web の `ipv4_address: 172.30.0.10`
- **採らなかったら何が起きるか**：
  - 何もしないと、監査ログの接続元がすべて nginx のアドレス（172.19.0.2）になり、誰がどこから操作したかが分からない
  - 逆に「すべて信じる（`*`）」にすると、要求に `X-Forwarded-For: 203.0.113.9` と書くだけで、監査ログの接続元を好きな値に偽れる
- **外すと落ちるテスト**：`tests/web/nginx.test.mjs`「nginx 経由：X-Forwarded-For の嘘のアドレスも、nginx のアドレスも監査ログに残らない」「nginx 経由で保存：…」「nginx を通さずに API を呼んだとき（コンテナの中から）：X-Forwarded-For を信じない」
- **限界**：Docker Desktop では、接続元はネットワークの入口（172.30.0.1）に見える。CI では3層が動かないので見張れない（SC3-40）
- **車載ソフト開発に例えると**：ゲートウェイ ECU が付けた送り元の情報だけを信じ、外の ECU が名乗る送り元は信じない
- **ISO/SAE 21434・TARA**：否認（Repudiation）への管理策。監査ログが信用できること

#### 6. nginx は決めた Host 名（127.0.0.1・localhost）だけに応答する（新しく決めた判断。SC3-29）

- **判断**：どの名前にも当たらない Host の要求は、既定の受け口で応答を返さずに接続を切る（444）
- **実際のコード**：`frontend/nginx.conf:11`

  ```nginx
  server {
      listen 80 default_server;
      server_name _;
      return 444;
  }
  ```

- **採らなかったら何が起きるか**：悪いサイト（evil.example）を開くと、そのサイトが自分の名前の行き先を 127.0.0.1 に付け替える。ブラウザは同じサイトだと思ったまま手元の 8080 番を呼び、応答を悪いサイトの画面が読める（DNS リバインディング）
- **外すと落ちるテスト**：`tests/web/nginx.test.mjs`「Host: evil.example の GET / には応答しない（接続を切る）」ほか2件
- **限界**：API 自身は Host を確かめない。2026-12-13 に API の 8000 番を PC に公開しないようにした（SC3-41。オーナーが決めた）ので、PC からの入口は、この守りのある nginx だけになった
- **車載ソフト開発に例えると**：診断の要求を、決めた送り先アドレスのものだけ受け付け、ほかは応答せずに捨てる
- **ISO/SAE 21434・TARA**：なりすまし（Spoofing）への管理策

#### 7. DB は PostgreSQL にする（計画書の判断。2026-11-26 にオーナーの質問で理由を確かめた）

- **判断**：ローカルは PostgreSQL（Docker）、AWS は RDS for PostgreSQL。PC に MySQL が入っていても使わない
- **実際のコード**：`docker-compose.yml` の `image: postgres:18-alpine`
- **採らなかったら（MySQL にしていたら）何が起きるか**：MySQL では、テーブルを作る・変える命令（DDL）を流すと、その時点で自動的に確定する。Alembic の変更履歴を流している途中で失敗すると、途中までの変更が残り、手で直すことになる。PostgreSQL は複数の DDL をまとめて取り消せるので、変更前に戻る
  - 出典：https://dev.mysql.com/doc/refman/8.4/en/implicit-commit.html ・ https://dev.mysql.com/doc/refman/8.4/en/atomic-ddl.html
- **外すと落ちるテスト**：`tests/test_migrations.py::test_downgrade_base_then_upgrade_again`（変更履歴の往復）。「途中で失敗したら元に戻る」こと自体のテストは**なし**（PostgreSQL そのものの性質で、私たちのコードではないため、足さないとオーナーが 2026-11-26 に決めた）
- **車載ソフト開発に例えると**：A/B の2面を持つ ECU の書き換え。途中で失敗しても元の面に戻れる
- **ISO/SAE 21434**：構成管理（変更の途中の壊れた状態を残さない）

### スプリント3（2026-11-26〜11-30。SC3-13・14・15・25・30・34・38）

「外すと落ちるテスト」は、2026-11-30 に判断を1つずつ外して流し、実際に落ちたものだけを書いた（外した版は `7071d09`。件数は関係するテストだけを流した結果。15通りのうち、落ちなかったのは判断3のロックの1通り）。判断12は、以前の PR で外したときの結果を使った。

#### 1. 全 API で、ログインユーザーの会社でデータを絞り込む

- **判断**：URL に ECU の番号を持つサプライヤ用の API は、番号と会社の両方が合う行だけを DB から読む。読んでから比べるのではなく、問い合わせの条件に会社を入れる
- **実際のコード**：`backend/app/deps.py:148`（`own_ecu`）

  ```python
  select(Ecu).where(Ecu.id == ecu_id, Ecu.supplier_id == user.company_id)
  ```

- **採らなかったら何が起きるか**：A 社の人が `/api/ecus/12/assessment` の 12 を1つずつ変えて呼ぶだけで、B 社の未対応の項目と根拠が読める（IDOR：番号を書き換えて他人のデータを読む攻撃）。画面でリンクを隠しても、API を直接呼べば読める
- **外すと落ちるテスト**：`backend/tests/test_permissions.py` の `test_other_company_data_is_404_on_every_route_with_ids`・`test_other_company_looks_the_same_as_missing`（計10件）。一覧の絞り込みを外すと `test_list_is_exactly_own_company_ecus`・`test_query_parameters_do_not_widen_scope`（計7件）
- **車載ソフト開発に例えると**：診断で、読み出せる DID（データの番号）を、認証した相手ごとに絞る。番号を知っているだけでは読めない
- **ISO/SAE 21434・TARA**：情報漏えい（Information disclosure）への管理策。資産はサプライヤごとの弱点の情報

#### 2. 他社のデータには 403 ではなく 404 を返す

- **判断**：他社の ECU も、存在しない番号も、状態・本文・Content-Type まで同じ 404
- **実際のコード**：`backend/app/deps.py:153`（`if ecu is None:` の1か所だけ。他社か、存在しないかを分ける処理がない）
- **採らなかったら何が起きるか**：403 なら「その番号の ECU はある」、404 なら「ない」と分かる。番号を順に試すだけで、他社を含む ECU の数と、いつ増えたかが推測できる
- **外すと落ちるテスト**：403 に変えると、判断1と同じ2つのテスト（計10件）
- **途中で決めた例外**（2026-11-28 にオーナーが決めた）：メーカー用の確認の API は、サプライヤを ECU を探す前に 403 にする。ECU を探さないので、他社の番号でも存在しない番号でも同じ 403 になり、存在は漏れない
- **車載ソフト開発に例えると**：知らない DID にも、許可のない DID にも、同じ否定応答を返す
- **ISO/SAE 21434・TARA**：攻撃の前の調べ（列挙）を難しくする

#### 3. 状態の変更を API 側で検証する

- **判断**：申請できるのは下書き、承認・差し戻しできるのは承認待ちの版だけ。ECU の行をロックしてから状態を確かめる
- **実際のコード**：`backend/app/api/ecus.py:314`（`locked_open_version`）

  ```python
  db.execute(select(Ecu.id).where(Ecu.id == ecu.id).with_for_update())
  current = open_version(db, ecu.id, lock=True)
  if current is None or current.status != expected:
  ```

- **採らなかったら何が起きるか**：画面のボタンを隠すだけだと、`POST /approve` を直接呼んで、申請していない下書きを承認済みにできる。承認待ちの版の中身を、承認者が見たあとに書き換えることもできる
- **外すと落ちるテスト**：`backend/tests/test_api_workflow.py` の `test_submit_other_than_draft_is_409`・`test_approve_or_reject_other_than_pending_is_409`（計4件）。承認待ちの編集を許すと `backend/tests/test_api_ecus.py::test_save_on_pending_is_409_and_changes_nothing`
- **守れていないこと**：版の行のロックだけを外しても、落ちるテストはない（ECU の行のロックが守るため）。ECU のロックと、両方を外したときは `backend/tests/test_concurrent_approval.py` が落ちる（2026-12-14、SC3-55。それまでは、ロックを全部外してもテストが通っていた）
- **車載ソフト開発に例えると**：診断セッションの状態遷移を、テスタの画面ではなく ECU 側で確かめる（テスタは何でも送れる）
- **ISO/SAE 21434・TARA**：改ざん（Tampering）・権限の昇格への管理策

#### 4. 申請者本人は承認できない（職務分離）

- **判断**：役割が承認者でも、その版を申請した本人なら 403。差し戻しのあとの再申請では、申請者を必ず今の人に書き直す（SC3-25）
- **実際のコード**：`backend/app/api/ecus.py:343`（`if assessment.submitted_by == user.id:`）と、`submit` の `current.submitted_by = user.id`
- **採らなかったら何が起きるか**：
  - 役割が入力者から承認者に変わった人が、自分の申請を自分で承認できる
  - 申請者を書き直さないと、前の申請者の番号が残る。再申請した本人が「申請者ではない」とみなされ、自分の申請を承認できる
- **外すと落ちるテスト**：`backend/tests/test_api_workflow.py` の `test_submitter_cannot_review_own_submission`・`test_self_review_is_403_even_when_incomplete`・`test_resubmit_rewrites_submitter`（計4件）。再申請で書き直さないと `test_resubmit_rewrites_submitter`
- **車載ソフト開発に例えると**：設計者とレビューアの分離。改訂のたびに、その改訂の作成者を記録し直す
- **ISO/SAE 21434・TARA**：否認（だれが認めたか）への管理策。独立した確認の証拠

#### 5. コメントも会社で絞り込む

- **判断**：コメントの API は、サプライヤとメーカーの両方が呼ぶ。「全社が見える」のは、メーカーの役割だと分かったときだけ。分からなければ自社に絞る
- **実際のコード**：`backend/app/deps.py:129`

  ```python
  if user.role not in OEM_ROLES:
      query = query.where(Ecu.supplier_id == user.company_id)
  ```

- **採らなかったら何が起きるか**：対策状況を 404 で守っていても、`/api/ecus/12/comments` から「なぜ未対応か」というやり取り（弱点の説明そのもの）が他社に読める。回答の親の番号に他社のコメントの番号を入れて、応答の違いから存在を調べることもできる
- **外すと落ちるテスト**：`backend/tests/test_permissions.py` の `test_other_company_data_is_404_on_every_route_with_ids` と `backend/tests/test_api_comments.py` の `test_other_company_cannot_reach_comments`・`test_bad_body_from_other_company_is_404_not_422` など（計19件）。回答の親を版で絞らないと `test_foreign_parent_looks_the_same_as_missing` など（計4件）
- **車載ソフト開発に例えると**：故障コードの読み出しを守っても、凍結フレーム（付随するデータ）の読み出しが素通しなら同じこと
- **ISO/SAE 21434・TARA**：同じ資産への別の経路をふさぐ（攻撃経路の分析）

#### 6. 役割に加えて、会社の種類も確かめる（新しく決めた判断。SC3-34）

- **判断**：サプライヤ用・メーカー用の API は、役割（入力者など）と会社の種類（supplier・oem）の両方が合う人だけを通す
- **実際のコード**：`backend/app/deps.py:81`
- **採らなかったら何が起きるか**：役割と会社の組み合わせは DB の制約で守っていない。登録の誤りで、サプライヤの会社に「確認者」ができると、その人に全社のマトリクスが見える
- **外すと落ちるテスト**：`backend/tests/test_permissions.py` の `test_role_and_company_type_must_match`（18件）
- **車載ソフト開発に例えると**：権限のレベルだけでなく、証明書の発行元（どの会社の道具か）も確かめる

#### 7. 確認・質問は「見ていた版の番号」を一緒に送らせる（新しく決めた判断。SC3-15）

- **判断**：メーカーの確認完了・修正依頼・質問に版の番号を必須にし、最新の承認済みの版と違えば 409
- **実際のコード**：`backend/app/api/matrix.py:131`（`if body.version < current.version:`）、`backend/app/api/comments.py:111`
- **採らなかったら何が起きるか**：確認者が版1を読んでいる間に版2が承認されると、押した「確認完了」が、一度も見ていない版2に付く。メーカーは見ていない内容を認めたことになる
- **外すと落ちるテスト**：`backend/tests/test_api_review.py::test_review_of_older_version_than_latest_approved_is_409`（2件）、`backend/tests/test_api_comments.py` の `test_question_about_version_not_seen_is_409`
- **車載ソフト開発に例えると**：書き換えの指示に、対象のソフトの版番号を入れさせ、今の版と違えば断る

#### 8. 既読は「画面で見た番号まで」にする（新しく決めた判断。SC3-15）

- **判断**：「全部既読」ではなく、画面に出した一番大きい番号を送り、そこまでを自分だけ既読にする
- **実際のコード**：`backend/app/api/comments.py:193`（`Comment.id <= body.up_to_id`）
- **採らなかったら何が起きるか**：画面を開いた直後に届いた質問が、見ないうちに既読になり、回答されないまま残る
- **外すと落ちるテスト**：`backend/tests/test_api_comments.py` の `test_comment_after_seen_one_stays_unread`
- **車載ソフト開発に例えると**：受信した連番までだけを確認応答する

#### 9. コメントなどの番号が全社で通しなことは、受け入れる（新しく決めた判断。SC3-15）

- **判断**：コメント・版・ECU の番号は、会社ごとではなく全体で1つの連番のままにする。security-reviewer の指摘（2026-11-29）に対して、オーナーが PR の仕分けで受け入れた
- **実際のコード**：`backend/app/models.py:260`（`id: Mapped[int] = mapped_column(BigInteger, primary_key=True)`）
- **受け入れると何が起きるか**：A 社の人が、自社のコメントの番号の飛び（例：501 の次が 540）を見ると、その間に全体で 40 件ほど投稿があったと推測できる。**分かるのはおおよその件数だけ**で、どの会社か・中身・宛先は分からない
- **受け入れる理由**：番号を知っていても、他社のものは判断1・2・5で 404 か 422 になり、読めない。番号を隠すには、推測できない番号（UUID など）にテーブルと URL を作り替える必要がある。件数の推測で失うものに対して大きい
- **外すと落ちるテスト**：なし（受け入れた性質なので、守る対象ではない）
- **見直すとき**：会社の外に公開する、または件数そのものが秘密になったとき
- **ISO/SAE 21434・TARA**：リスクの保有（受容）。影響が小さく、実現しても次の攻撃に使えないため

#### 10. 本文の知らない欄は断る（新しく決めた判断。SC3-13）

- **判断**：API が知らない欄（`company_id`・`submitted_by` など）が本文にあれば 422
- **実際のコード**：`backend/app/schemas.py` の `ConfigDict(extra="forbid")`
- **採らなかったら何が起きるか**：今は余計な欄を使う処理がないので、すぐには破られない。ただし、あとで欄を足したときに、本文から会社や申請者を書き換えられる穴（一括代入）に気づけない
- **外すと落ちるテスト**：`backend/tests/test_permissions.py` の `test_extra_fields_in_draft_body_are_422_and_change_nothing`・`test_extra_fields_in_other_write_bodies_are_422`（全部の本文で許すと7件）
- **車載ソフト開発に例えると**：長さや項目の合わない診断要求は、読める部分だけ処理せず、要求ごと断る

#### 11. 画面のテストの見本は、API の実際の応答から作る（新しく決めた判断。SC3-30）

- **判断**：API のテストが実際の応答を `frontend/src/fixtures/` に書き出し、画面のテストはそれを見本に使う。見本と応答が違えば API のテストが落ち、書き直すと画面のテストか型の検査が落ちる
- **実際のコード**：`backend/tests/test_fixtures_export.py` の `check` と、`frontend/src/like.ts`（実際の応答にない欄を重ねようとしたら落とす）
- **採らなかったら何が起きるか**：実際に起きた（SC3-10）。見本は「版がなくても全項目が返る」形、API は空の一覧を返していて、最初の下書きを画面から作れない不具合を、テストが見逃した
- **外すと落ちるテスト**：`backend/tests/test_fixtures_export.py::test_fixture_is_the_real_response`、`frontend/src/fixtures.test.tsx`「実際の応答にない欄を重ねようとしたら落とす」など（[PR #59](https://github.com/Hayato-F110/ecu-sec-3tier/pull/59) の表。画面16通り・API 8通り）
- **守れていないこと**：ログインと書き込みの応答の見本は手書きのまま
- **車載ソフト開発に例えると**：手で作った模擬信号ではなく、実車の通信ログを試験の入力にする
- **ISO/SAE 21434**：検証の証拠の確からしさ（試験環境が実物と合っていること）

#### 12. 期限切れの前の入力は、メモリーにだけ、同じ人・同じ ECU・同じ版のときだけ戻す（新しく決めた判断。SC3-38）

- **判断**：ログインの期限が切れたとき、自分が変えた行だけを画面の部品の状態に預かり、戻すのは1回だけ
- **実際のコード**：`frontend/src/AssessmentForm.tsx:61`（サーバーの行に、預かった入力を重ねる）
- **採らなかったら何が起きるか**：預からなければ、入力した内容が期限切れのたびに消える。逆に、ブラウザの保存場所に置いたり、人を確かめずに戻したりすると、共用の PC で次の人（他社かもしれない）に前の人の入力が見える
- **外すと落ちるテスト**：`frontend/src/App.test.tsx`「別の人でログインすると、前の人の入力は画面にも保存の要求にも出ない（その後に前の人が戻っても）」「トークンをブラウザの保存場所・Cookie・URL・履歴に書かない」（外す確かめは [PR #42](https://github.com/Hayato-F110/ecu-sec-3tier/pull/42) のとき）
- **車載ソフト開発に例えると**：セッションが切れたら、途中の書き込みのデータを不揮発メモリに残さず、同じテスタが再認証したときだけ続ける

### スプリント4（2026-11-30〜12-03。SC3-16・17・18・53・58）

「外すと落ちるテスト」は、各 PR の守りを外す確かめ（PR の説明の「テスト自体の妥当性」）で実際に落ちたものを書いた。この日に外し直してはいない。SC3-17 B（版の差分）はまだマージしていないので、次のスプリントの節に書く。

#### 1. GitHub Actions でテストを自動で流し、CI には最小の権限だけを渡す

- **判断**：PR と main への push で全部のテストを流す。CI の権限は「リポジトリを読むだけ」。テストの件数の下限と、他社 404 のテストの件数を決めておき、減ったら落とす
- **実際のコード**：`.github/workflows/ci.yml:11-12`・`:34`・`:137-138`

  ```yaml
  permissions:
    contents: read # リポジトリを読むだけ。ほかの権限は全部なし
  ...
          persist-credentials: false # 取り出しに使った認証の情報を、あとの手順に残さない
  ...
          --require test_other_company_data_is_404_on_every_route_with_ids=10
  ```

- **採らなかったら何が起きるか**：他社のデータが見える変更が入っても、手元で流し忘れれば気づかずにマージされ、AWS に載る。CI に書き込みの権限があると、依存の部品が乗っ取られたときに、CI からリポジトリに書き込まれる。件数を見ないと、テストを消す・飛ばすだけで CI が緑になる
- **外すと落ちるテスト**：`tests/ci/test_workflow.py` の `test_workflow_follows_the_rules`・`test_loosening_is_found`（権限を広げる・認証の情報を残す・件数を下げる、などの書き換えを見つける）・`test_whole_workflow_is_the_expected_one`
- **車載ソフト開発に例えると**：リリースのたびに、全部の試験をビルドサーバーで流す。ビルドサーバーには署名の鍵を置かない
- **ISO/SAE 21434・TARA**：開発環境（供給の連鎖）への攻撃への管理策。検証の証拠を毎回残す（第10章の検証）

#### 2. RDS をプライベートサブネットに置き、決めた SG からだけ接続を許す

- **判断**：RDS に公開の IP を付けない。インターネットへの道（IGW・NAT）のないサブネットにだけ置く。5432 番は、API の EC2 の SG と、接続の確かめ用の SG からだけ受ける（IP の範囲では許さない）
- **実際のコード**：`infra/classic/rds.tf:30-32`、`infra/classic/security.tf:29-31`

  ```hcl
  publicly_accessible    = false # 外から見えない（公開の IP を付けない）
  ...
  referenced_security_group_id = aws_security_group.app.id
  from_port                    = 5432
  ```

- **採らなかったら何が起きるか**：DB がインターネットから接続を受け、世界中からパスワードの総当たりを受ける。PostgreSQL の弱点が見つかれば、ログインせずに攻撃される。IP の範囲で許すと、同じ VPC の別の機械からも入れる
- **外すと落ちるテスト**：`infra/classic/tests/network_db.tftest.hcl` の `rds_in_private_subnets_only`・`security_groups`。`tests/infra/guardrails.test.mjs`（`publicly_accessible = true` や 0.0.0.0/0 を書くと見つかる。Hook `guard-aws-cost` も書く時点で止める）
- **守れていないこと**：mock のテストは SG の相手やサブネットの番号まで比べていない（SC3-71 で強める）。CI でまだ流れない（SC3-71）
- **車載ソフト開発に例えると**：鍵を持つ HSM を外部の CAN につながず、決まったゲートウェイの ECU からだけ話せるようにする
- **ISO/SAE 21434・TARA**：攻撃の経路（attack path）を減らす。攻撃の実現可能性の評価で「ネットワークから届く」を「隣の機械から」に下げる

#### 3. DB のパスワードを Terraform の記録（state）に残さない（新しく決めた判断。SC3-18）

- **判断**：パスワードは apply のたびにその場で作る乱数（ephemeral）にし、RDS と SSM Parameter Store には書き込み専用の値（`password_wo`・`value_wo`）で渡す。SSM は RDS のあとに作り、RDS が作り直されたら SSM も作り直す
- **実際のコード**：`infra/classic/rds.tf:7`・`:27`・`:51`・`:58`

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

#### 4. サプライヤ管理者は自社の利用者だけを扱える（新しく決めた判断。SC3-16）

- **判断**：利用者の一覧・作成・変更で、サプライヤ管理者は自社の利用者だけ。システム管理者だと分かったときだけ全社。他社の利用者も、ない番号も同じ 404
- **実際のコード**：`backend/app/deps.py:168-171`（`managed_user`）

  ```python
  query = select(User).where(User.id == user_id)
  # 全社を見せるのは、システム管理者だと分かったときだけ（分からなければ自社に絞る）
  if admin.role != "sys_admin":
      query = query.where(User.company_id == admin.company_id)
  ```

- **採らなかったら何が起きるか**：A 社の管理者が `/api/users/5` の 5 を変えて呼ぶだけで、B 社の人の役割を承認者に変えたり、無効にしたりできる。B 社の承認を A 社が止められる
- **外すと落ちるテスト**：`backend/tests/test_api_users.py` の `test_list_is_exactly_own_company`・`test_other_company_is_404_even_with_bad_body`・`test_created_user_belongs_to_own_company_and_can_log_in`、権限の表の他社 404（[PR #81](https://github.com/Hayato-F110/ecu-sec-3tier/pull/81)）
- **車載ソフト開発に例えると**：診断の権限を発行できるのは、自社の工場の端末の分だけ
- **ISO/SAE 21434・TARA**：権限の昇格（Elevation of privilege）への管理策

#### 5. 監査ログはシステム管理者だけが読め、書き換えの API を作らない（新しく決めた判断。SC3-16）

- **判断**：監査ログを読む API はシステム管理者だけ。番号の大きい順に100件ずつ。書き換え・削除の API は作らない
- **実際のコード**：`backend/app/api/audit.py:29`・`:37`

  ```python
      _admin: SysAdminUser,
  ...
          .order_by(AuditLog.id.desc())
  ```

- **採らなかったら何が起きるか**：サプライヤの人が読めると、他社の操作の記録（だれがいつ承認したか）が漏れる。書き換えの API があれば、不正な承認のあとに記録を消せ、監査ログの意味がなくなる
- **外すと落ちるテスト**：権限の表（`backend/tests/test_permissions.py`。システム管理者以外は 403）、`backend/tests/test_api_audit.py` の `test_each_operation_appears_newest_first`・`test_following_pages_cover_everything_once`（[PR #84](https://github.com/Hayato-F110/ecu-sec-3tier/pull/84)）
- **車載ソフト開発に例えると**：セキュリティのイベントログは、専用の権限でだけ読み出せ、ECU の外からは消せない
- **ISO/SAE 21434・TARA**：否認（Repudiation）への管理策。インシデントの調べの証拠

### スプリント5（2026-12-04〜12-06。SC3-19・20・21・33・71・72）

「外すと落ちるテスト」は、各 PR の守りを外す確かめ（PR の説明の「テスト自体の妥当性」）で実際に落ちたものを書いた。この日に外し直してはいない。SC3-33（API の no-store）は 12/6 に [PR #108](https://github.com/Hayato-F110/ecu-sec-3tier/pull/108) でマージした。

#### 1. EC2 への接続に SSH ではなく Systems Manager（Session Manager）を使う

- **判断**：EC2 の 22 番は開けない。中に入るときは Session Manager（AWS の画面・CLI から、IAM の権限で入る）。EC2 の受け付けは、ALB からの 8000 番だけ
- **実際のコード**：`infra/classic/iam.tf:22`、`infra/classic/ec2.tf:3`・`:39`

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

#### 2. 構成を Terraform で作り、その日のうちに destroy する

- **判断**：AWS のものは全部 Terraform で作る。AWS を使う日は `/aws-session` の手順で、作る前に plan の一覧と費用をオーナーに見せ、終わったら destroy して、Terraform の外に残りやすいもの（ENI・CloudFront・S3・SSM など）が 0 であることを確かめる
- **実際のコード**：`.claude/skills/aws-session/SKILL.md`（終了の手順の 1・2）、`infra/modules/web_front/main.tf:21`（SC3-23 で `infra/classic/cloudfront.tf` から共通の部品へ移した）

  ```hcl
  force_destroy = true # 画面のファイルが入ったままでも destroy で消す（消し残しを防ぐ）
  ```

- **採らなかったら何が起きるか**：画面で作ったものは消し忘れやすく、ALB・RDS・公開の IPv4 は動いている時間だけ課金されるので、クレジットが減り続ける（完了条件6「請求 0円」が守れない）。同じ構成を作り直せず、AWS 従来型とサーバーレスの比べもできない
- **外すと落ちるテスト**：`infra/modules/web_front/tests/web_front.tftest.hcl` の `s3_bucket`（`force_destroy`。SC3-23 で従来型のテストから移した）。消し残しの確かめは手順（12/5 に 13 種類すべて 0 を確かめた）で、テストではない
- **結果**：12/5 は作ってから消すまで約 34 分。12/6 のクレジットの差は $0.05（$157.62 → $157.57）
- **車載ソフト開発に例えると**：HIL の試験台の配線と設定を手順書とスクリプトで組み、試験が終わったら元に戻す。だれがやっても同じ台になる
- **ISO/SAE 21434・TARA**：構成管理（第5・6章の、作ったものの記録と再現）

#### 3. DynamoDB は、画面と API の読み方を全部書き出してからキーを決める（SC3-21）

- **判断**：今の API の読み書きを全部書き出し、それぞれが1回か数回の Query・GetItem で済むキーにする。Scan は使わない。サプライヤのデータは、キー（PK）に会社の番号を入れる
- **実際のコード**：まだコードはない（Day 16 で作る）。設計は [docs/dynamodb-design.md](dynamodb-design.md) の K1〜K9 と「アクセスパターン」の表。要の行：

  ```text
  K2 サプライヤのデータの PK に会社の番号を入れる（CO#<会社>#ECU#<ECU>）。
     サプライヤの API は、ログインした人の会社の番号でしかキーを組み立てない
  ```

- **採らなかったら何が起きるか**：PostgreSQL と同じ感覚で表を作ると、一覧のたびに表を全部読む Scan になり、遅く、無料の枠も早く減る。会社の番号をキーに入れないと、今と同じく「読んでから会社を比べる」になり、比べ忘れた API が1つあれば他社のデータが読める
- **外すと落ちるテスト**：テストなし（設計だけ）。Day 16 で、他社の ECU の番号で呼ぶと 404 になるテスト（今の API のテストをサーバーレスでも流す）で確かめる
- **車載ソフト開発に例えると**：if 文で区画を分けるのではなく、MPU（メモリー保護）で区画を分ける。読み方を先に決めてからメモリーの配置を決める
- **ISO/SAE 21434・TARA**：会社ごとのデータの機密性。管理策を「アプリの比べ」から「データの置き方」に移し、比べ忘れという弱点をなくす

#### 4. 画面は非公開の S3 から CloudFront だけで配り、API の応答は2重に「覚えさせない」（新しく決めた判断。SC3-20・33）

- **判断**：S3 は公開しない（公開を止める4つの設定、CloudFront の OAC からだけ読める）。CloudFront の `/api/*` はキャッシュしない設定（CachingDisabled）にし、API の側でも全部の応答に `Cache-Control: no-store` を付ける。エラーの応答の差し替え（404 を画面のファイルにする設定）は使わない
- **実際のコード**：`infra/modules/web_front/main.tf:27-28`・`:54`・`:185`・`:195`（SC3-23 で `infra/classic/cloudfront.tf` から共通の部品へ移した）、`backend/app/cache_control.py`（SC3-33）

  ```hcl
  block_public_acls       = true
  block_public_policy     = true
  ...
  cache_policy_id = local.cache_policy_ids["Managed-CachingDisabled"] # 公式の番号（SC3-86）
  ...
  # エラーの応答の差し替え（custom_error_response）は書かない：API の 404 が画面の 200 に化ける（D5）
  ```

- **採らなかったら何が起きるか**：S3 を公開すると、CloudFront の IP の制限を通らずに画面のファイルを読まれる。`/api/*` をキャッシュすると、メーカーの `/api/matrix`（全社の承認済みの内容）が覚えられ、同じ住所を呼んだサプライヤに返る。CloudFront の設定は1か所の誤りで崩れるので、API の側でも言っておく。404 を差し替えると、他社のデータの 404 が「200 と画面」に化け、テストの前提（他社は 404）が崩れる
- **外すと落ちるテスト**：`infra/modules/web_front/tests/web_front.tftest.hcl` の `s3_bucket`・`s3_bucket_policy`・`distribution`（CachingDisabled・差し替えなし。SC3-23 で従来型のテストから移した）。`backend/tests/test_cache_control.py` の C1・C2・C4・C5（middleware を外すと 11 件、入口の前の住所の処理を外すと 2 件が落ちた）
- **車載ソフト開発に例えると**：ゲートウェイ ECU が中継する診断の応答を、ゲートウェイの中に保存しない。保存の禁止を、ゲートウェイの設定と応答する ECU の両方で言う
- **ISO/SAE 21434・TARA**：情報の漏えい（機密性）の脅威シナリオへの管理策を、独立した2つに分ける（1つの設定の誤りで守りが消えない）

#### 5. ALB は CloudFront の出口からだけ受け、さらに秘密のヘッダーがなければ断る（新しく決めた判断。SC3-20）

- **判断**：ALB の SG は、AWS が持つ「CloudFront の出口の一覧」（prefix list）からの 80 番だけを受ける。そのうえで、CloudFront が付ける秘密のヘッダー（`X-Origin-Verify`）が合うときだけ API に渡し、合わなければ 403
- **実際のコード**：`infra/classic/security.tf:75-88`、`infra/classic/alb.tf:60-76`

  ```hcl
  prefix_list_id    = data.aws_ec2_managed_prefix_list.cloudfront.id
  ...
  condition {
    http_header {
      http_header_name = "X-Origin-Verify"
      values           = [module.web_front.origin_secret] # 値は部品（infra/modules/web_front/main.tf の random_password.origin_secret）で作る。SC3-23 で移した
    }
  }
  ```

- **採らなかったら何が起きるか**：ALB の住所を直接呼ばれると、CloudFront の IP の制限と守りのヘッダーを通らずに API に届く。CloudFront の出口の一覧だけだと、ほかの人が自分の CloudFront を作って同じ ALB を指せば届くので、秘密のヘッダーで自分の CloudFront からだけにする
- **外すと落ちるテスト**：`infra/classic/tests/cloudfront.tftest.hcl` の `alb_only_from_cloudfront`・`alb_secret_header`、`infra/classic/tests/app_alb.tftest.hcl` の `alb_ingress`（IPv6 の範囲に変えると落ちることも確かめた）
- **守れていないこと**：秘密のヘッダーの値は state に残る（CloudFront と ALB の両方に同じ値が要るため）。監査ログの接続元の IP が、オーナーの IP ではなく CloudFront の拠点の IP になる（SC3-20 の D9。受け入れた残るリスク）
- **車載ソフト開発に例えると**：中央ゲートウェイの後ろの ECU は、ゲートウェイからのフレームだけを受け、さらに SecOC の MAC が合うフレームだけを処理する
- **ISO/SAE 21434・TARA**：なりすまし（Spoofing）への管理策を、経路（ネットワーク）と内容（ヘッダー）の2段にする

#### 6. EC2 は決めたコミット（40 文字の SHA）を取り出して API を作る（新しく決めた判断。SC3-19）

- **判断**：EC2 の起動の手順は、ブランチ名ではなく、変数で渡したコミットの SHA（小文字の 40 文字）を取り出してコンテナを作る。形が違えば plan の時点で止める
- **実際のコード**：`infra/classic/variables.tf:76-82`

  ```hcl
  variable "app_git_ref" {
  ...
      condition     = can(regex("^[0-9a-f]{40}$", var.app_git_ref))
  ```

- **採らなかったら何が起きるか**：ブランチ名で取り出すと、同じ apply でも、いつ起動したかで違う版が動く。どの版を AWS で確かめたのか、記録から分からない。CI が緑でない版が動くこともある
- **外すと落ちるテスト**：`infra/classic/tests/app_alb.tftest.hcl` の `git_ref_rejects_39`・`git_ref_rejects_41`・`git_ref_rejects_upper`・`git_ref_rejects_branch`
- **車載ソフト開発に例えると**：ECU に書き込むソフトを、ビルドの番号とハッシュで決める（「最新のもの」では書き込まない）
- **ISO/SAE 21434・TARA**：構成の識別（どの版で検証したか）。検証の証拠と、動いた版を結びつける

### スプリント6（2026-12-07〜12-09。SC3-22・23・24）

このスプリントの判断は、すべて SC3-22（サーバーレス）のコードに表れている。SC3-22 は 12/9 の時点でまだマージしていない（ブランチ `feature/SC3-22-repository`、コミット `862a39d`）。下の `ファイル:行` は、そのコミットの行。「外すと落ちるテスト」で、実際に外して確かめたものは「確かめた」と書いた。DynamoDB での全部の API のテストは 12/9 に流している途中で、守りを外す確かめもまだのものがある（SC3-22 の PR で書く）。

#### 1. API と保存先の間に「読み書きの層」を切り出し、PostgreSQL と DynamoDB を設定で選ぶ（SC3-22 の L1）

- **判断**：API の処理は「ECU を読む」「版を条件つきで書く」などの関数（`Repository`）だけを呼ぶ。PostgreSQL 用（`SqlRepository`）と DynamoDB 用（`DynamoRepository`）の2つを作り、設定 `DB_BACKEND` で選ぶ
- **実際のコード**：`backend/app/repository.py:57`・`:281`、`backend/app/deps.py:50-58`

  ```python
  def get_repo(request: Request, db: Db) -> Repository:
      ...
      if db is None:
          client, names = request.app.state.dynamo
          return DynamoRepository(client, names)
      return SqlRepository(db)
  ```

- **採らなかったら何が起きるか**：API の中に「DynamoDB なら〜」の if を足すと、7つの API のファイルのすべての処理が2通りになる。会社ごとの絞り込みを片方だけ書き忘れても気づきにくく、その API だけ他社のデータが読める
- **外すと落ちるテスト**：切り出しで動きが変わっていないことは、今の API のテスト 1388 件が PostgreSQL で全部通ったことで確かめた（12/9、コミット `87da10f`）。設定の選び方は `backend/tests/test_config_backend.py`（実装の前に 8 件が落ちることを確かめた）
- **車載ソフト開発に例えると**：アプリから直にレジスタを触っている所を、ドライバの層（AUTOSAR の MCAL のような層）に切り出し、マイコンごとのドライバを差し替える
- **ISO/SAE 21434・TARA**：管理策（会社ごとの絞り込み）を1か所の層に集め、実装の抜けという弱点を減らす

#### 2. DynamoDB では、会社の番号からキーを組み立てる（スプリント5の判断3を実装した。K2）

- **判断**：サプライヤの ECU の項目のキーは `CO#<会社>#ECU#<ECU>`。API はログインした人の会社の番号でキーを組み立てるので、他社の ECU の番号を送っても、キーが存在せず 404 になる
- **実際のコード**：`backend/app/dynamo_repository.py:131-132`・`:588-595`

  ```python
  def ecu_pk(company_id: int, ecu_id: int) -> str:
      return f"CO#{company_id}#ECU#{ecu_id}"
  ...
          # 会社の番号からキーを組み立てるので、他社の ECU には届かない（キーが存在しない＝404）
          item = self._get(ecu_key(company_id, ecu_id))
  ```

- **採らなかったら何が起きるか**：ECU の番号だけをキーにすると、読んでから会社を比べる形になる。比べ忘れた API が1つあれば、URL の番号を書き換えるだけで他社の対策状況が読める（IDOR。権限のない相手のデータを番号の書き換えで読む攻撃）
- **外すと落ちるテスト**：他社の ECU で呼ぶと 404 になる全部の API のテスト（`test_other_company_data_is_404_on_every_route_with_ids` など）を、DynamoDB でも流している途中。外して落ちるかは、まだ確かめていない
- **車載ソフト開発に例えると**：if 文で区画を分けるのではなく、MPU（メモリー保護）で区画を分ける
- **ISO/SAE 21434・TARA**：会社ごとのデータの機密性。管理策を「アプリの比べ」から「データの置き方」に移す

#### 3. 監査ログは別の表に置き、Lambda には「足す」と「読む」だけを許す（SC3-22 の L4）

- **判断**：監査ログは本体とは別の DynamoDB の表（`ecu-sec-audit`）にする。Lambda の役割（IAM。AWS の中の身分と権限）には、その表への PutItem（足す）と Query（読む）だけを許し、書き換え・消す権限を付けない
- **実際のコード**：`infra/serverless/lambda.tf:56-59`

  ```hcl
  Sid      = "AuditAppendOnly"
  Effect   = "Allow"
  Action   = ["dynamodb:PutItem", "dynamodb:Query"]
  Resource = [aws_dynamodb_table.audit.arn]
  ```

- **採らなかったら何が起きるか**：1つの表の中に監査ログを置くと、本体の書き換えの権限で監査ログも書き換え・消せる。API に弱点があって乗っ取られたとき、攻撃の跡を消せる。12/5 の案（1つの表で、監査ログの項目だけ拒否する）は、公式の資料で確かめられなかったのでやめた
- **外すと落ちるテスト**：`infra/serverless/tests/serverless.tftest.hcl` の `lambda_role_least_privilege`（監査ログの表に UpdateItem を足すと落ちることを確かめた）。`tests/infra/guardrails.test.mjs`（消す・全件読む・「*」の権限を見つける）
- **車載ソフト開発に例えると**：故障の記録（DTC・イベントのログ）を、追記だけできる領域に置き、アプリからは消せないようにする
- **ISO/SAE 21434・TARA**：否認（Repudiation）と記録の改ざんへの管理策

#### 4. 同時の書き換えは「読んだ時の書き換えの回数」を条件にして、ぶつかったら 409 にする（新しく決めた判断。SC3-22）

- **判断**：DynamoDB の各項目に、書き換えた回数（`rev`）を持たせる。書くときは「読んだ時の回数のままなら書く」という条件つきの取引（TransactWriteItems。全部が通るか、全部が断られるかのまとめた書き込み）にし、断られたら PostgreSQL の一意の違反と同じ「ぶつかり」（409）を返す
- **実際のコード**：`backend/app/dynamo_repository.py:337-338`・`:362-365`

  ```python
  put["ConditionExpression"] = "rev = :rev"
  ...
  if exc.response["Error"]["Code"] == "TransactionCanceledException":
      raise Conflict(...)
  ```

- **採らなかったら何が起きるか**：2人が同じ版を同時に承認・差し戻しすると、あとから書いた方が先の結果を黙って上書きする。承認済みの版が書き換わったり、監査ログと版の状態が食い違ったりする（守りの決まり4・5）
- **外すと落ちるテスト**：`backend/tests/test_dynamo_repository.py`（読んだあとに別の書き込みがあると断られる）。DynamoDB Local では本物の取引のぶつかりが起きないので、本物での確かめは AWS の手順 M5 で1回行う（まだ）
- **車載ソフト開発に例えると**：共有のデータを書く前に、読んだ時のシーケンス番号が変わっていないかを見る（ロックを取らない排他。CAS 命令）
- **ISO/SAE 21434・TARA**：完全性（承認済みの内容が黙って変わらない）

#### 5. Lambda は VPC に入れず、鍵は環境変数に置かずに SSM から読む（SC3-22 の L8）

- **判断**：Lambda は VPC（AWS の中の閉じたネットワーク）に入れない。DynamoDB・SSM・ログには AWS の公開の入口で届く。JWT の鍵は SSM に暗号化して置き、Lambda の環境変数には「置き場所の名前」だけを渡して、起動のときに1回読む
- **実際のコード**：`backend/app/lambda_handler.py:25-34`（SC3-23 で、CloudFront を通った印も同じ読み方で足した）、`infra/serverless/lambda.tf`（`JWT_SECRET_KEY_PARAMETER`）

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

#### 6. 同じ API のテストを、PostgreSQL と DynamoDB の両方で流す（SC3-22 の L2。12/9 に方式を変えた）

- **判断**：DynamoDB 用に別のテストを書かず、今の API のテスト（約1400件）を `--db-backend dynamodb` でも流す。テストのデータの準備は PostgreSQL に直に書く所が約500か所あるので、書き換えずに、API を呼ぶごとに「PostgreSQL → DynamoDB へ写す → API を DynamoDB で動かす → 結果を PostgreSQL へ戻す → DynamoDB の中身の形を確かめる」
- **変更**：2026-12-09。12/7 の案（テストのデータの準備を読み書きの層の関数に置き換える）は、直書きが見積もりの約120か所より多い約500か所あったため、写し合う方式に変えた。テストの中身は変えず、形の確かめが1つ増える（オーナーの「品質が変わらずに効率化できるなら OK」による）
- **実際のコード**：`backend/tests/dynamo_sync.py`（`Mirror.push`・`pull_and_check`）、`backend/tests/api_helpers.py`（`SyncedClient`）
- **採らなかったら何が起きるか**：DynamoDB 用に別のテストを書くと、守りのテスト（他社は 404・職務分離・承認済みは上書きしない）を書き写し忘れる。「同じテストが両方で通る」ことが、動かす場所だけを変えた証拠になる
- **外すと落ちるテスト**：12/9 に流している途中（1回目は約25件が落ちている。直すのは次のスプリントの見込み）。写しで隠れないように、API を呼ぶたびに DynamoDB の中身を PostgreSQL から作り直した形と比べる
- **残るリスク**：写すのに時間がかかる（手元で全部に2〜3時間）。CI に入れるかは、所要時間を見て決める
- **車載ソフト開発に例えると**：同じ試験仕様を、実機（HILS）と模擬（SILS）の両方で流し、結果が同じことを確かめる
- **ISO/SAE 21434・TARA**：検証（第10章の、要件に対する試験）。環境を変えても管理策が効いていることの証拠

### スプリント7（2026-12-10〜12-12。SC3-22・23・24・59）

#### 1. API Gateway を直に呼んだ要求は、API が 403 にする（SC3-23。12/10 のオーナーの決定 Q1＝A）

- **判断**：CloudFront が要求に秘密の値（`X-Origin-Verify`）を付け、API がそれを確かめる。ない・違う・2つある要求は、死活確認も含めてどの道でも 403。Lambda は、値の置き場所の設定がなければ起動しない
- **実際のコード**：`backend/app/origin_verify.py:37-41`、値の置き場所は `infra/serverless/ssm.tf`

  ```python
  values = [value for name, value in scope["headers"] if name == HEADER]
  if len(values) == 1 and hmac.compare_digest(values[0], self._expected):
      await self.app(scope, receive, send)
      return
  ```

- **採らなかったら何が起きるか**：API Gateway の住所はインターネットのだれからでも届く（従来型の ALB のように、受け付ける相手をセキュリティグループで絞れない）。住所を知った人は、CloudFront の関数の IP の絞り込みを通らずに、ログインの API へパスワードの総当たりを送れる
- **従来型との違い**：従来型は ALB の規則が断るので、違う要求は API に届かない。サーバーレスは、断るためにも Lambda が1回動く
- **外すと落ちるテスト**：`backend/tests/test_origin_verify.py`（確かめの部品を外すと14件、値を比べないと7件が落ちた）
- **AWS での結果**（2026-12-12）：API Gateway を直に呼ぶと、死活確認・ログイン・`/docs`・`/` のすべてが 403。CloudFront の住所からは通しの確かめ18項目がすべて OK
- **車載ソフト開発に例えると**：ゲートウェイ ECU を通った通信だけに付く認証の値を、受ける側の ECU でも確かめる（SecOC に近い考え方。ただし、値は要求ごとに変わらない固定の値なので、漏れたら使い回される）
- **ISO/SAE 21434・TARA**：攻撃の経路（CloudFront を通らない道）を塞ぐ管理策。だれが呼んだかは示さないので、認証（JWT）の代わりにはならない

#### 2. 画面と API の入口を、従来型とサーバーレスの共通の部品にする（SC3-23。12/10 のオーナーの決定 Q2）

- **判断**：S3 ＋ CloudFront の Terraform を `infra/modules/web_front` に移し、2つの構成から呼ぶ。渡す値は違いだけ（名前の前置き・API の行き先・HTTP か HTTPS か・渡すヘッダーの設定・IP）
- **採らなかったら何が起きるか**：同じ設定を2か所に書き写す。片方だけ直すと、もう片方の S3 が公開のままになる、API の応答を覚えてしまう（他社のデータが別の人に見える）などの差に気づきにくい
- **気をつけたこと**：従来型の資源の名前が変わるので、`moved`（前の名前と新しい名前の対応）を書いた。書かないと、動いている構成では消して作り直しになる
- **外すと落ちるテスト**：部品の `infra/modules/web_front/tests/web_front.tftest.hcl`（14件）、つなぎの `infra/classic/tests/cloudfront.tftest.hcl`、`tests/infra/web-front-module.test.mjs`（`moved` がない・従来型に資源が残ると落ちる）
- **残るリスク**：管理された設定は公式の番号で指す（SC3-86 で、取り違えるとテストが落ちるようにした）。番号がどのアカウントでも同じとは、公式の資料に書いていない
- **車載ソフト開発に例えると**：車種ごとにソフトを写さず、共通の部品にして、違いはパラメータで渡す
- **ISO/SAE 21434・TARA**：同じ管理策を1か所に置き、片方だけ弱くなることを防ぐ

#### 3. 秘密の印は、1つの番号で3か所を一緒に作り直す（SC3-23。12/12 のレビューで決めた）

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

### スプリント8（2026-12-13〜12-15。SC3-28・41・55・69・70・85・90 などの改善）

#### 1. 承認・差し戻し・確認は、ECU の行をロックして1つずつ通す（SC3-55。条件付きの更新には変えない）

- **判断**：同じ ECU への承認・差し戻し・メーカーの確認は、先に ECU の行をロックしてから状態を読む。DB の「状態がこうなら書く」という条件付きの更新には変えない（ロックで足りることを、同時に呼ぶテストで確かめたため。2026-12-14 オーナー承認）
- **実際のコード**：`backend/app/repository.py:425`

  ```python
  def lock_ecu(self, ecu_id: int) -> None:
      self.session.execute(select(Ecu.id).where(Ecu.id == ecu_id).with_for_update())
  ```

- **採らなかったら何が起きるか**：2人の確認者が同じ瞬間に「確認完了」と「修正依頼」を押すと、どちらも「未確認」を読んで両方が通る。修正依頼のコメントと監査ログが2件残り、確認の結果はあとの人の値で上書きされる。承認と差し戻しでも、1つの版に結果が2つ付く
- **外すと落ちるテスト**：`backend/tests/test_concurrent_approval.py` の `test_承認と差し戻しは1つだけが通る`・`test_メーカーの確認は1つだけが通る`（ロックを外すと、2つとも 200 になるものがあった）。DynamoDB は `test_DynamoDB_でも承認は1つだけが通る` など
- **残るリスク**：版の行のロックだけを外す変更は、ECU のロックが守るので、このテストでは見つからない
- **車載ソフト開発に例えると**：2つのタスクが同じ共有の値を書き換えるときに、割り込みを禁止して（排他して）から読み書きする
- **ISO/SAE 21434・TARA**：完全性（状態と監査の記録が食い違わないこと）

#### 2. API（8000番）は PC に公開せず、入口は画面の 8080 番だけにする（SC3-41）

- **判断**：compose では API に `ports` を書かない。画面のコンテナ（nginx）からは同じネットワークの中で `api:8000` につながる
- **実際のコード**：`docker-compose.yml:3`

  ```yaml
  # 入口は画面の http://127.0.0.1:8080 だけ。API（8000番）は PC に公開しない（SC3-41）。
  ```

- **採らなかったら何が起きるか**：ブラウザで悪いページを開くと、そのページが DNS の付け替え（名前の行き先を途中で 127.0.0.1 に変える攻撃）で PC の 8000 番の API を呼べる。画面の入口（nginx）が確かめる Host 名の決まりを通らずに API に届く
- **外すと落ちるテスト**：`tests/compose/compose.test.mjs` の「PC に公開するポート（SC3-41）」（API を公開する、空いた番号で公開する、などの書き換えで落ちる）
- **残るリスク**：API だけを PC で直に動かすとき（開発の手順）は 8000 番が開く
- **車載ソフト開発に例えると**：診断の口を外に出さず、ゲートウェイの ECU だけを外とつなぐ
- **ISO/SAE 21434・TARA**：攻撃の入口（アタックサーフェス）を減らす

#### 3. 依存とイメージの脆弱性の検査は、別の CI にし、赤でも前からあるものはマージを止めない（SC3-69）

- **判断**：脆弱性の検査は `audit.yml` に分け、PR・毎週月曜・手での起動で流す。重大（HIGH・CRITICAL）で直る版があるものだけを赤にする。PR が持ち込んだ脆弱性は直すまでマージしない。前からあるものは別の課題にする（2026-12-13 オーナーの決定）
- **実際のコード**：`.github/workflows/audit.yml:83`

  ```yaml
  run: trivy image --scanners vuln --severity HIGH,CRITICAL --ignore-unfixed --ignorefile tools/ci/trivyignore.yaml --show-suppressed --exit-code 1 audit-api
  ```

- **採らなかったら何が起きるか**：検査を `ci.yml` に混ぜると、外で新しい脆弱性が公開された日に、関係のない PR が全部マージできなくなる。逆に検査がなければ、使っている部品に既知の穴があっても気づかない
- **外すと落ちるテスト**：`tests/ci/test_audit.py`（検査の設定が決まりどおりか）
- **残るリスク**：外す脆弱性（`tools/ci/trivyignore.yaml`）は、書いた期限が来たら見直す必要がある
- **車載ソフト開発に例えると**：出荷後も、使っている部品の脆弱性の情報を定期的に見張る（ソフトの部品表の監視）
- **ISO/SAE 21434・TARA**：第8章の継続的なサイバーセキュリティの活動（脆弱性の監視と対応）

#### 4. Hook のレビューの時刻は、呼び出しではなく結果の時刻で git と比べる（SC3-90）

- **判断**：`/code-review` を「コミットのあと」と数えるかは、レビューが返ってきた時刻で決める。git の時刻は秒で切り捨てられるので、結果が次の秒からのときだけ「あと」と数える
- **実際のコード**：`.claude/hooks/review-before-pr.mjs`

  ```js
  const afterGit = (r, gitTime) => r.doneAt >= gitTime + 1000;
  ```

- **採らなかったら何が起きるか**：コミットと同じ返答で呼んだレビューが、呼び出しの時刻がコミットより2秒早いために「ブランチの前のレビュー」とみなされ、レビュー済みの PR を止める（SC3-28 で3回止められ、レビューを1回多く呼んだ）
- **外すと落ちるテスト**：`tests/hooks/hooks.test.mjs` の A1・A2・A5（結果の時刻）、A6（同じ秒の中の結果を数えない）
- **残るリスク**：レビューの途中のコミットも「レビュー済み」と数える（SC3-91）
- **車載ソフト開発に例えると**：ログの時刻の分解能が違う2つの記録を比べるときは、粗いほうに合わせて余裕をとる
- **ISO/SAE 21434・TARA**：開発の手順の守り（レビューを飛ばさない仕組み）の確かさ
