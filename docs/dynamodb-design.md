# DynamoDB のキー設計（SC3-21。Day 15）

状態：2026-12-05 にオーナーが承認した（K2 を含め、おすすめどおり）。同じ日に書いた。Phase 4（Day 16・17）で、API を Lambda に載せるときに使う。

## 目的と考え方

DynamoDB は、PostgreSQL と違って「あとから好きな条件で検索する」ことができない。読むときは、**区切りのキー（パーティションキー。PK）を1つに決め打ち**して、その中を並びのキー（ソートキー。SK）の範囲で読む（Query）。キーを決めずに読む Scan は表を全部読む（[Query](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Query.KeyConditionExpressions.html)、[Scan](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Scan.html)）。そこで、**今の API の読み書きを全部書き出してから、それぞれが1回か数回の Query・GetItem で済むキーを決める**。

車載で言えば、RAM 上で自由に検索できる表（PostgreSQL）から、アドレスを決め打ちで読むフラッシュの配置（DynamoDB）に移すようなもの。読み方を先に決めて、配置（キー）をそれに合わせる。

## 決めること（設計判断）

| # | 決めること | おすすめ | 採らなかったら |
| --- | --- | --- | --- |
| K1 | 表の数 | 1つの表に全部の種類を入れる（キーの頭に種類を書く。例 `ECU#…`・`USER#…`）。索引（GSI）は2つ | 種類ごとに表を分けると、ECU とその版・コメントを1回で読めず、読む回数が増える。表ごとに容量を決めるので、無料の枠（下の K6）を分け合うことになる |
| K2 | 会社ごとのデータ分離をキーで守るか | **守る**。サプライヤのデータの PK に会社の番号を入れる（`CO#<会社>#ECU#<ECU>`）。サプライヤの API は、ログインした人の会社の番号でしかキーを組み立てない。他社の ECU は「キーが存在しない」ので、自然に 404 になる | 今の PostgreSQL と同じく「読んでから会社を比べる」だと、比べ忘れた API が1つあれば他社のデータが読める（守りの決まり1・2）。キーに入れると、比べ忘れても他社のデータに届かない。車載で言えば、ソフトの if 文ではなく、MPU（メモリー保護）で区画を分けるのに近い |
| K3 | メーカー（全社を見る人）の読み方 | 索引 GSI1 に「全社の ECU」の一覧を作る（`GSI1PK = ECUS`）。メーカーが ECU 番号だけで操作する API（確認・修正依頼）は、ECU 番号から会社の番号を引く小さな項目（`ECUREF#<ECU>`）を使う | メーカーの一覧のたびに全社を読む Scan になる |
| K4 | 版と入力の置き方 | 版（申請の単位）を1項目にし、対策項目ごとの入力（10件）はその中に入れる（1項目は最大 400 KB。[出典](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/WorkingWithItems.html)。10件なら数 KB） | 入力を別の項目にすると、版を読むたびに Query が要り、承認のときの「版と入力を一緒に変える」が取引（トランザクション）の件数を食う |
| K5 | 一意の決まり（メールアドレス・会社名・品番・項目のコード）と「作業中の版は1つ」 | 一意にしたい値ごとに「予約の項目」（`UNIQ#EMAIL#<小文字>` など）を作り、本体と一緒に取引で「まだない時だけ書く」（`attribute_not_exists`）。作業中の版は、ECU の項目に `open_version` を持ち、条件つきで書く。取引は最大 100 件・4 MB、書き込みの容量は2倍（[出典](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis.html)） | DynamoDB には PostgreSQL の一意の索引・CHECK の制約がない。同時に2人が同じメールで登録すると、両方通る |
| K6 | 容量の決め方 | 容量を決めておく方式（provisioned）で、表と索引の合計を読み 25・書き 25 以内にする（無料の枠はこの方式だけ。[料金](https://aws.amazon.com/dynamodb/pricing/)） | 使った分だけの方式（on-demand）は無料の枠の対象外と読める（明示の文は確かめられなかった）。クレジットから引かれる |
| K7 | 番号（ECU・コメント・監査ログ）の作り方 | 種類ごとの数え上げの項目（`COUNTER#comment` など）を `UpdateItem` で1つずつ増やす（atomic counter。[出典](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/WorkingWithItems.html)）。番号は今の API と同じ数（画面の URL・監査ログの「前の番号」が変わらない） | 乱数の ID にすると、監査ログの「番号の大きい順に 100 件ずつ」（`backend/app/api/audit.py:3`）を作り直す必要がある。数え上げは、失敗して再送すると番号が飛ぶが、飛んでも害はない |
| K8（2026-12-07 に変えた：SC3-22 の L4。監査ログは別の表 `ecu-sec-audit` にし、Lambda には追加と読み取りの権限だけを渡す。下の案の `dynamodb:LeadingKeys` での拒否は、公式の資料で確かめられず、資料が Deny の方針を避けるよう書いているため） | 監査ログを書き換えさせない（守りの決まり5） | 監査ログは PK `AUDIT` にまとめ、Lambda の IAM の方針で「PK が `AUDIT` の項目の更新・削除」を拒否する（条件キー `dynamodb:LeadingKeys`。Day 16 で公式の資料を確かめる） | アプリの穴で監査ログを書き換えられる（SC3-27 で PostgreSQL の利用者を分けるのと同じ守りを、DynamoDB では IAM でする） |
| K9 | 索引の読み方の遅れ | 索引（GSI）は「後から追いつく読み取り」だけ（[出典](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/GSI.html)）。書いた直後に読み直す API（保存のあとの表示）は、索引ではなく本体のキーで読む | 保存した直後の一覧に、保存した内容が出ないことがある |

## キーの形（1つの表 `ecu-sec`）

| 種類 | PK | SK | GSI1PK / GSI1SK | GSI2PK / GSI2SK | 主な中身 |
| --- | --- | --- | --- | --- | --- |
| 会社 | `CO#<会社>` | `META` | `COMPANIES` / `<会社の番号を0で埋めた数>` | ― | 名前・種類 |
| 利用者 | `USER#<利用者>` | `META` | `USERS` / `CO#<会社>#USER#<利用者>` | ― | 会社・メール・パスワードのハッシュ・役割・有効 |
| ログインの失敗の数（SC3-36） | `USER#<利用者>` | `LOGIN` | ― | ― | 続けての失敗の数・止める期限。条件つきの UpdateItem で数える |
| ECU | `CO#<会社>#ECU#<ECU>` | `META` | `ECUS` / `<会社名>#<品番>#<ECU>` | `CO#<会社>#ECUS` / `<品番の小文字>#<ECU>` | 名前・品番・車種・`open_version`・`latest_version`・`latest_approved_version`・確認状況 |
| ECU の会社の引き当て | `ECUREF#<ECU>` | `META` | ― | ― | 会社の番号（メーカーの API だけが使う） |
| 版 | `CO#<会社>#ECU#<ECU>` | `V#<版を0で埋めた数>` | ― | ― | 状態・申請者・承認者・確認・差し戻しの理由・入力10件・保存した人の集合 |
| コメント | `CO#<会社>#ECU#<ECU>` | `V#<版>#C#<コメント>` | ― | ― | 種類・本文・項目・親・書いた人 |
| 既読 | `USER#<利用者>` | `READ#<会社>#<ECU>#<版>#<コメント>` | ― | ― | 読んだ時刻 |
| 対策項目 | `ITEMS` | `<並び順を0で埋めた数>#<項目>` | ― | ― | コード・名前・説明 |
| 監査ログ | `AUDIT` | `<番号を0で埋めた数>` | ― | ― | 誰が・何を・対象・IP・時刻 |
| 一意の予約 | `UNIQ#EMAIL#<小文字>` など | `UNIQ` | ― | ― | 持ち主の番号（メールのものは、ログインの引き当てにも使う） |
| 数え上げ | `COUNTER#<種類>` | `COUNTER` | ― | ― | 最後の番号 |

## アクセスパターン（今の API の全部）

列「読み方」の記号：G＝GetItem（キーで1件）、Q＝Query（PK を決めて SK の範囲）、BG＝BatchGetItem（キーで複数件）、T＝TransactWriteItems（取引）、U＝UpdateItem。**Scan はどこにも使わない**。

| API | だれが | 読み書き | 読み方 |
| --- | --- | --- | --- |
| `POST /api/auth/login` | だれでも | メールで利用者を引く | G `UNIQ#EMAIL#<小文字>` → G `USER#<利用者>` → U `USER#<利用者>` / `LOGIN`（照合の前に数える。成功したら 0 に戻す。SC3-36）。監査ログを書く（U 数え上げ → Put `AUDIT`） |
| `GET /api/health` | だれでも | 会社のデータを読まない | なし（DB に触らない） |
| `GET /api/ecus` | サプライヤ | 自社の ECU の一覧（品番の順）と、最新の版・最新の承認済みの版・確認状況 | Q GSI2 `CO#<自社>#ECUS`（ECU の項目に最新の版・承認済みの版・確認状況を持つので、追加の読み取りなし） |
| `GET /api/ecus/{id}/assessment` | サプライヤ | 最新の版と、前の承認済みの版 | Q `CO#<自社>#ECU#<id>`、SK `begins_with V#`、降順で読む（`ScanIndexForward=false`）。ない＝404 |
| `GET /api/ecus/{id}/versions/{v}` | サプライヤ・メーカー | 指定の版 | G `CO#<会社>#ECU#<id>` / `V#<v>`（メーカーは `ECUREF` で会社を引く） |
| `PUT /api/ecus/{id}/draft` | サプライヤの入力者 | 下書きの保存（作業中の版がなければ作る） | T：ECU の項目を条件つきで更新（`open_version` がない、または同じ）＋版の項目を Put（承認済みなら新しい版）＋監査ログ |
| `POST /api/ecus/{id}/submit`・`approve`・`reject` | 入力者・承認者 | 状態の変更（職務分離・理由が必須の確かめ） | T：版の項目を条件つきで更新（状態・`submitted_by <> 自分`・保存した人の集合に自分がない）＋ECU の項目（最新の承認済みの版）＋監査ログ |
| `GET /api/ecus/{id}/comments` | サプライヤ・メーカー | 承認済みの版のコメントと、自分の既読 | Q `CO#<会社>#ECU#<id>`、SK `begins_with V#<v>#C#` ＋ Q `USER#<自分>`、SK `begins_with READ#<会社>#<id>#<v>#` |
| `POST /api/ecus/{id}/comments` | サプライヤ・メーカー | 質問・回答・修正依頼 | U 数え上げ → T：コメントを Put（回答なら、親が同じ版にあることを ConditionCheck）＋監査ログ |
| `POST /api/ecus/{id}/comments/read` | サプライヤ・メーカー | 既読にする | 上の Q で未読を出し、既読の項目を BatchWrite |
| `GET /api/matrix` | メーカー | 全社の ECU と、最新の承認済みの版の入力 | Q `ITEMS` ＋ Q GSI1 `ECUS`（会社名・品番の順）→ BG で各 ECU の承認済みの版（100件ずつ） |
| `GET /api/matrix?supplier_id=&review_status=&item_status=`・`GET /api/matrix.csv`（SC3-17 で足す） | メーカー | 条件で絞ったマトリクスと、その CSV | `GET /api/matrix` と同じ読み方で、絞り込みはアプリで行う。`supplier_id` があれば、GSI1 の代わりに Q GSI2 `CO#<会社>#ECUS` でその会社の ECU だけを読む（GSI2 の並びは品番の小文字の順で、今の API の並び（品番・ECU 番号）と違うことがあるので、アプリで並べ直す）。CSV は監査ログを1件書く（W） |
| `POST /api/matrix/ecus/{id}/review` | メーカーの確認者 | 確認完了・修正依頼 | G `ECUREF#<id>` → T：版の項目を条件つきで更新＋ECU の項目＋（修正依頼なら）コメント＋監査ログ |
| `GET /api/audit-logs` | 管理者 | 番号の大きい順に 100 件、`before_id` から続き | Q `AUDIT`、SK `< before_id`、降順、Limit 101 |
| `GET /api/companies` | 管理者 | 会社の一覧 | Q GSI1 `COMPANIES`（会社は数件） |
| `POST /api/companies` | システム管理者 | 会社を作る（名前は一意） | U 数え上げ → T：会社を Put ＋ `UNIQ#COMPANY#<小文字>` を条件つきで Put ＋監査ログ |
| `GET /api/ecus-master` | 管理者 | ECU の一覧（自社、またはシステム管理者は全社） | 自社：Q GSI2 `CO#<自社>#ECUS`。全社：Q GSI1 `ECUS` |
| `POST /api/ecus-master` | 管理者 | ECU を作る（品番は会社の中で一意） | U 数え上げ → T：ECU を Put ＋ `ECUREF` を Put ＋ `UNIQ#PART#<会社>#<小文字>` を条件つきで Put ＋監査ログ |
| `GET /api/measure-items` | 管理者 | 対策項目の一覧（並び順） | Q `ITEMS` |
| `POST /api/measure-items` | システム管理者 | 項目を作る（コードは一意） | U 数え上げ → T：項目を Put ＋ `UNIQ#ITEMCODE#<小文字>` ＋監査ログ |
| `GET /api/users` | 管理者 | 利用者の一覧（自社、またはシステム管理者は全社） | 自社：Q GSI1 `USERS`、SK `begins_with CO#<自社>#`。全社：Q GSI1 `USERS`。ログインを止められている人：BG `USER#<利用者>` / `LOGIN`（100件ずつ。SC3-92） |
| `POST /api/users` | 管理者 | 利用者を作る（メールは一意） | U 数え上げ → T：利用者を Put ＋ `UNIQ#EMAIL#<小文字>` を条件つきで Put ＋監査ログ |
| `PATCH /api/users/{id}` | 管理者 | 役割・有効の変更 | G `USER#<id>`（自社でなければ 404）→ T：条件つきで更新＋監査ログ |
| `DELETE /api/users/{id}/login-lock` | 管理者 | ログインの止めを解く（SC3-92） | G `USER#<id>`（自社でなければ 404）→ U `USER#<id>` / `LOGIN`（取引の外。数えている最中の要求と重なっても断られないように）→ 監査ログ |
| `PUT /api/me/password` | ログインした人 | 自分のパスワードの変更 | G `USER#<自分>` → T：条件つきで更新＋監査ログ |

## 今の作りと変わること（Day 16 で直すもの）

- 会社ごとの絞り込みは、SQL の `WHERE supplier_id = …` から、キーの組み立て（K2）に変わる。他社で 404 になる今のテスト（`backend/tests`）は、そのまま通るはず
- 一意・状態の決まりは、PostgreSQL の制約（`backend/app/models.py` の CHECK・一意の索引）から、取引の条件（K5）に変わる。制約で守っていた決まりを、すべて条件に書き直したかを、Day 16 のテストで確かめる
- 同じ版への同時の操作（今は PostgreSQL の行の鍵）は、条件つきの書き込みで「読んだ時の状態のままなら書く」に変わる
- 索引の遅れ（K9）があるので、一覧（GSI）を書いた直後に読むテストは、本体のキーで読むか、少し待つ

## 確かめていないこと（Day 16 の前に確かめる）

- `dynamodb:LeadingKeys` で、PK が `AUDIT` の項目の更新・削除だけを拒否できるか（K8）
- 無料の枠が「無料プランのアカウント」でも使えるか、on-demand が対象外であることの明示の文（K6）
- 表の削除の保護（deletion protection）の既定と、`terraform destroy` への影響（資料のページが読めなかった）
