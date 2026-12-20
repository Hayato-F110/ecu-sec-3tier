# DynamoDB のキー設計

サーバーレス構成（`infra/serverless/`）で、PostgreSQL の代わりに使う DynamoDB の表とキーの形。読み書きの実装は `backend/app/dynamo_repository.py`、表の定義は `backend/app/dynamo_tables.py`（手元とテスト）と `infra/serverless/dynamodb.tf`（AWS）。

## 目的と考え方

DynamoDB は、PostgreSQL と違って「あとから好きな条件で検索する」ことができない。読むときは、**区切りのキー（パーティションキー。PK）を1つに決め打ち**して、その中を並びのキー（ソートキー。SK）の範囲で読む（Query）。キーを決めずに読む Scan は表を全部読む（[Query](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Query.KeyConditionExpressions.html)、[Scan](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Scan.html)）。そこで、**API の読み書きを全部書き出してから、それぞれが決まった PK の Query・GetItem で済むキーを決める**。

車載で言えば、RAM 上で自由に検索できる表（PostgreSQL）から、アドレスを決め打ちで読むフラッシュの配置（DynamoDB）に移すようなもの。読み方を先に決めて、配置（キー）をそれに合わせる。

## 設計の判断

| # | 決めること | 決めた形 | 採らなかったら |
| --- | --- | --- | --- |
| K1 | 表の数 | 監査ログのほかは、1つの表に全部の種類を入れる（キーの頭に種類を書く。例 `CO#…`・`USER#…`）。索引（GSI）は2つ | 種類ごとに表を分けると、ECU の版とコメントを1回で読めず、読む回数が増える。表ごとに容量を決めるので、無料の枠（下の K6）を分け合うことになる |
| K2 | 会社ごとのデータ分離をキーで守るか | **守る**。サプライヤのデータの PK に会社の番号を入れる（`CO#<会社>#ECU#<ECU>`）。サプライヤの API は、ログインした人の会社の番号でしかキーを組み立てない。他社の ECU は「キーが存在しない」ので、自然に 404 になる | 「読んでから会社を比べる」だと、比べ忘れた API が1つあれば他社のデータが読める。キーに入れると、比べ忘れても他社のデータに届かない。車載で言えば、ソフトの if 文ではなく、MPU（メモリー保護）で区画を分けるのに近い |
| K3 | メーカー（全社を見る人）の読み方 | 索引 GSI1 に「全社の ECU」の一覧を作る（`GSI1PK = ECUS`）。メーカーが ECU 番号だけで操作する API（確認・修正依頼）は、ECU 番号から会社の番号を引く小さな項目（`ECUREF#<ECU>`）を使う | メーカーの一覧のたびに表を全部読む Scan になる |
| K4 | 版と入力の置き方 | 版（申請の単位）を1項目にし、対策項目ごとの入力と、保存した人の一覧は、その中に入れる（1項目は最大 400 KB。[出典](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/WorkingWithItems.html)。超えたら API が 422 で断る） | 入力を別の項目にすると、版を読むたびに Query が増え、承認のときの「版と入力を一緒に変える」が取引（トランザクション）の件数を食う |
| K5 | 一意の決まり（メールアドレス・会社名・品番・項目の番号）と同時の操作 | 一意にしたい値ごとに「予約の項目」（`UNIQ#EMAIL#<小文字>` など）を作り、本体と一緒に取引で「まだない時だけ書く」（`attribute_not_exists`）。本体の表の項目は書いた回数（`rev`）を持ち、「読んだ時のままなら書く」。ECU の操作は、ECU の項目の `rev` も上げて1つずつにする。取引は最大 100 件・4 MB、書き込みの容量は2倍（[出典](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/transaction-apis.html)） | DynamoDB には PostgreSQL の一意の索引・CHECK の制約・行の鍵がない。同時に2人が同じメールで登録すると両方通り、同時の承認と差し戻しの片方が黙って消える |
| K6 | 容量の決め方 | 容量を決めておく方式（provisioned）で、表と索引の合計を読み 25・書き 25 以内にする（無料の枠はこの方式だけ。[料金](https://aws.amazon.com/dynamodb/pricing/)）。今は、本体の表 8・索引 5 が2つ・監査ログの表 5 で、合計 23 | 使った分だけの方式（on-demand）は、呼ばれた分だけ課金される |
| K7 | 番号（ECU・コメント・監査ログなど）の作り方 | 種類ごとの数え上げの項目（`COUNTER#comment` など）を `UpdateItem` で1つずつ増やす（atomic counter。[出典](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/WorkingWithItems.html)）。PostgreSQL の連番と同じ形なので、画面の URL や、監査ログの「この番号より前」の読み方を変えなくてよい | 乱数の ID にすると、監査ログの「番号の大きい順に 100 件ずつ」を作り直す必要がある。数え上げは、失敗して再送すると番号が飛ぶが、飛んでも害はない |
| K8 | 監査ログを書き換えさせない | 監査ログは別の表（`ecu-sec-audit`）にし、Lambda には追加（`PutItem`）と読み取り（`Query`）の権限だけを渡す。**残るリスク**：`PutItem` は同じキーの項目を上書きできる。上書きしないのはアプリの条件（`attribute_not_exists`）で、IAM（AWS の権限の仕組み）では強制できない | 同じ表に置くと、本体の更新の権限で監査ログも書き換えられる。PostgreSQL で API 用の利用者に追加と読み取りだけを許すのと同じ守りを、表と IAM で作る |
| K9 | 索引の読み方の遅れ | 索引（GSI）は「後から追いつく読み取り」だけ（[出典](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/GSI.html)）。版・コメント・利用者本人など、書いた直後に読み直すものは、索引ではなく本体のキーで、最新を読む指定（`ConsistentRead`）で読む | 保存した直後の表示に、保存した内容が出ないことがある。一覧（ECU・会社・利用者）には、この遅れが残る |

## キーの形

本体の表 `ecu-sec`。どの項目も、キーのほかに PostgreSQL の同じ表の欄を持つ（`backend/app/models.py`）。番号は、文字として並べても順番が変わらないように 0 で埋める（PK の中の番号は、並べないので埋めない）。

| 種類 | PK | SK | GSI1PK / GSI1SK | GSI2PK / GSI2SK | 足した中身・使いみち |
| --- | --- | --- | --- | --- | --- |
| 会社 | `CO#<会社>` | `META` | `COMPANIES` / `<会社>` | ― | ― |
| 利用者 | `USER#<利用者>` | `META` | `USERS` / `CO#<会社>#USER#<利用者>` | ― | ― |
| ログインの失敗の数 | `USER#<利用者>` | `LOGIN` | ― | ― | 条件つきの UpdateItem で数える |
| ECU | `CO#<会社>#ECU#<ECU>` | `META` | `ECUS` / `<会社>#<品番>#<ECU>` | `CO#<会社>#ECUS` / `<品番の小文字>#<ECU>` | `rev` を、この ECU への同時の操作を1つずつにする印に使う |
| ECU の会社の引き当て | `ECUREF#<ECU>` | `META` | ― | ― | 会社の番号。ECU の番号しか分からないときに使う |
| 版 | `CO#<会社>#ECU#<ECU>` | `V#<版>` | ― | ― | 対策項目ごとの入力と、保存した人の一覧も中に持つ |
| コメント | `CO#<会社>#ECU#<ECU>` | `V#<版>#C#<コメント>` | ― | ― | 版と同じ並びなので、1回の Query で版と一緒に読める |
| 既読 | `USER#<利用者>` | `READ#<版の id>#<コメント>` | ― | ― | 最初に読んだ時刻。すでにあれば書かない |
| 対策項目 | `ITEMS` | `<項目>` | ― | ― | 並び順は読んだあとにアプリで並べる |
| 一意の予約 | `UNIQ#EMAIL#<小文字>`・`UNIQ#COMPANY#…`・`UNIQ#PART#<会社>#…`・`UNIQ#ITEMCODE#…` | `UNIQ` | ― | ― | 持ち主の番号。メールのものは、ログインの引き当てにも使う |
| 数え上げ | `COUNTER#<種類>` | `COUNTER` | ― | ― | 最後に使った番号 |

監査ログの表 `ecu-sec-audit`：PK は `AUDIT` の1つだけ、SK は番号。番号の大きい順に読むため。

## アクセスパターン（API ごとの読み書き）

「読み方」の記号：G＝GetItem（キーで1件）、Q＝Query（PK を決めて SK の範囲）、BG＝BatchGetItem（キーで複数件）、T＝TransactWriteItems（取引）、U＝UpdateItem、P＝PutItem。**Scan はどこにも使わない**（Lambda の権限にも入れない）。

どの行にも共通で、書いていないこと：

- ログインした人の項目と会社を G で読む（無効になった人を、すぐに止めるため）
- 新しい番号が要るとき（監査ログも）は、先に U で数え上げを増やす
- 状態を変える操作は、監査ログを T に入れる（操作だけが残って記録がない、を作らない）。操作した人の項目が読んだ時のままかも、T の中で確かめる

| API | だれが | 読み書き | 読み方 |
| --- | --- | --- | --- |
| `POST /api/auth/login` | だれでも | メールで利用者を引き、失敗の数を数える | G `UNIQ#EMAIL#<小文字>` → G `USER#<利用者>` → U `USER#<利用者>` / `LOGIN`（照合の前に数える。成功したら 0 に戻す） |
| `GET /api/health` | だれでも | 会社のデータを読まない | なし |
| `GET /api/ecus` | サプライヤ | 自社の ECU の一覧と、最新の版・確認状況・未読の数 | Q GSI2 `CO#<自社>#ECUS` → ECU ごとに Q `V#`（版とコメント）→ Q `USER#<自分>` の `READ#` |
| `GET /api/ecus/{id}/assessment` | サプライヤ | 作業中の版か、最新の承認済みの版 | G ECU（ない＝404）→ Q `V#` → Q `ITEMS` |
| `GET /api/ecus/{id}/versions/{v}` | サプライヤ・メーカー | 指定の承認済みの版 | 上と同じ（メーカーは先に `ECUREF` で会社を引く） |
| `PUT /api/ecus/{id}/draft` | 入力者 | 下書きの保存（作業中の版がなければ作る） | G ECU → Q `V#` → T：ECU の `rev`＋版 |
| `POST /api/ecus/{id}/submit`・`approve`・`reject` | 入力者・承認者 | 状態の変更。職務分離と理由の確かめは、読んだ中身でアプリがする | 上と同じ。読んだあとにほかの人が変えていれば、`rev` の条件で T が断られる |
| `GET /api/ecus/{id}/comments` | サプライヤ・メーカー | 承認済みの版のコメントと、自分の既読 | G ECU → Q `V#` → Q `USER#<自分>` の `READ#<版の id>#` |
| `POST /api/ecus/{id}/comments` | 確認者・承認者 | 質問・回答 | G ECU → Q `V#`（回答なら、親の質問が同じ版にあるかを見る）→ T：ECU の `rev`＋コメント |
| `POST /api/ecus/{id}/comments/read` | サプライヤ・メーカー | 既読にする | 上の読み方で未読を出し、1件ずつ P（まだない時だけ） |
| `GET /api/matrix`・`GET /api/matrix.csv` | メーカー | 全社の ECU と、最新の承認済みの版の入力・未読の数 | Q `ITEMS` ＋ Q GSI1 `ECUS` → ECU ごとに Q `V#` → Q `READ#`。絞り込みと並べ替えはアプリでする |
| `POST /api/matrix/ecus/{id}/review` | 確認者 | 確認完了・修正依頼 | G `ECUREF#<id>` → G ECU → Q `V#` → T：ECU の `rev`＋版＋（修正依頼なら）コメント |
| `GET /api/audit-logs` | システム管理者 | 番号の大きい順に 100 件、`before_id` から続き | Q `AUDIT`（監査ログの表）、SK `< before_id`、降順、Limit 101 → した人と会社を G |
| `GET /api/companies` | システム管理者 | 会社の一覧 | Q GSI1 `COMPANIES` |
| `POST /api/companies` | システム管理者 | 会社を作る（名前は一意） | T：会社＋`UNIQ#COMPANY#` |
| `GET /api/ecus-master` | システム管理者 | 全社の ECU の一覧 | Q GSI1 `ECUS` |
| `POST /api/ecus-master` | システム管理者 | ECU を作る（品番は会社の中で一意） | T：ECU＋`ECUREF`＋`UNIQ#PART#` |
| `GET /api/measure-items` | システム管理者 | 対策項目の一覧 | Q `ITEMS` |
| `POST /api/measure-items` | システム管理者 | 項目を作る（番号は一意） | T：項目＋`UNIQ#ITEMCODE#` |
| `GET /api/users` | 管理者 | 利用者の一覧（自社。システム管理者は全社）と、ログインを止められている人 | Q GSI1 `USERS`（自社なら SK `begins_with CO#<自社>#`）→ BG `USER#<利用者>` / `LOGIN`（100件ずつ） |
| `POST /api/users` | 管理者 | 利用者を作る（メールは一意） | T：会社の `rev`＋利用者＋`UNIQ#EMAIL#` |
| `PATCH /api/users/{id}` | 管理者 | 役割・有効の変更 | G `USER#<id>`（自社でなければ 404）→ T：会社の `rev`＋利用者 |
| `DELETE /api/users/{id}/login-lock` | 管理者 | ログインの止めを解く | G `USER#<id>`（自社でなければ 404）→ T：監査ログ → U `USER#<id>` / `LOGIN`（取引の外。数えている最中の要求と重なっても断られないように） |
| `PUT /api/me/password` | ログインした人 | 自分のパスワードの変更 | G `USER#<自分>` → T：利用者 |

ECU ごとに Query を1回ずつ流すので、ECU が増えると、一覧とマトリクスの読む回数も同じだけ増える。数十件までの前提の作りで、もっと増えるなら、ECU の項目に「最新の承認済みの版」の写しを持たせる。写しは、版と一緒に書かないとずれるので、今は持たない。

## PostgreSQL との違い

- 会社ごとの絞り込みは、SQL の `WHERE supplier_id = …` ではなく、キーの組み立て（K2）でする
- 一意・同時の操作の決まりは、DB の制約と行の鍵ではなく、書き込みの条件（K5）で守る
- 同じテスト（`backend/tests/`）を両方の DB で流し、API の動きが同じことを確かめる（`uv run pytest --db-backend dynamodb`。PostgreSQL の中を直接見るテストだけは外す）
