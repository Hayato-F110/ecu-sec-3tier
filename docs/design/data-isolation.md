# 会社ごとのデータ分離

[設計判断の目次](../design-decisions.md)に戻る。

## 全 API で、ログインユーザーの会社でデータを絞り込む

- **判断**：URL に ECU の番号を持つサプライヤ用の API は、番号と会社の両方が合う行だけを保存先から読む。読んでから比べるのではなく、読む条件に会社を入れる
- **実際のコード**：`backend/app/deps.py`（`own_ecu`）が会社の番号を渡し、`backend/app/repository.py`（`ecu_in_scope`）が条件に入れる

  ```python
  ecu = repo.ecu_in_scope(ecu_id, company_id=user.company_id)
  ...
  query = query.where(Ecu.supplier_id == company_id)
  ```

- **採らなかったら何が起きるか**：A 社の人が `/api/ecus/12/assessment` の 12 を1つずつ変えて呼ぶだけで、B 社の未対応の項目と根拠が読める（IDOR：番号を書き換えて他人のデータを読む攻撃）。画面でリンクを隠しても、API を直接呼べば読める
- **外すと落ちるテスト**：`backend/tests/test_permissions.py` の `test_other_company_data_is_404_on_every_route_with_ids`・`test_other_company_looks_the_same_as_missing`（計10件）。一覧の絞り込みを外すと `test_list_is_exactly_own_company_ecus`・`test_query_parameters_do_not_widen_scope`（計7件）
- **車載ソフト開発に例えると**：診断で、読み出せる DID（データの番号）を、認証した相手ごとに絞る。番号を知っているだけでは読めない
- **ISO/SAE 21434・TARA**：情報漏えい（Information disclosure）への管理策。資産はサプライヤごとの弱点の情報

## 他社のデータには 403 ではなく 404 を返す

- **判断**：他社の ECU も、存在しない番号も、状態・本文・Content-Type まで同じ 404
- **実際のコード**：`backend/app/deps.py`（`if ecu is None:` で 404。他社か、存在しないかを分ける処理がない）
- **採らなかったら何が起きるか**：403 なら「その番号の ECU はある」、404 なら「ない」と分かる。番号を順に試すだけで、他社を含む ECU の数と、いつ増えたかが推測できる
- **外すと落ちるテスト**：403 に変えると、`backend/tests/test_permissions.py` の `test_other_company_data_is_404_on_every_route_with_ids`・`test_other_company_looks_the_same_as_missing`
- **例外**：メーカー用の確認の API は、サプライヤを ECU を探す前に 403 にする。ECU を探さないので、他社の番号でも存在しない番号でも同じ 403 になり、存在は漏れない
- **車載ソフト開発に例えると**：知らない DID にも、許可のない DID にも、同じ否定応答を返す
- **ISO/SAE 21434・TARA**：攻撃の前の調べ（列挙）を難しくする

## コメントも会社で絞り込む

- **判断**：コメントの API は、サプライヤとメーカーの両方が呼ぶ。「全社が見える」のは、メーカーの役割だと分かったときだけ。分からなければ自社に絞る
- **実際のコード**：`backend/app/deps.py`（`visible_ecu`）

  ```python
  scope = None if user.role in OEM_ROLES else user.company_id
  ecu = repo.ecu_in_scope(ecu_id, company_id=scope)
  ```

- **採らなかったら何が起きるか**：対策状況を 404 で守っていても、`/api/ecus/12/comments` から「なぜ未対応か」というやり取り（弱点の説明そのもの）が他社に読める。回答の親の番号に他社のコメントの番号を入れて、応答の違いから存在を調べることもできる
- **外すと落ちるテスト**：`backend/tests/test_permissions.py` の `test_other_company_data_is_404_on_every_route_with_ids` と `backend/tests/test_api_comments.py` の `test_other_company_cannot_reach_comments`・`test_bad_body_from_other_company_is_404_not_422` など（計19件）。回答の親を版で絞らないと `test_foreign_parent_looks_the_same_as_missing` など（計4件）
- **車載ソフト開発に例えると**：故障コードの読み出しを守っても、凍結フレーム（付随するデータ）の読み出しが素通しなら同じこと
- **ISO/SAE 21434・TARA**：同じ資産への別の経路をふさぐ（攻撃経路の分析）

## 役割に加えて、会社の種類も確かめる

- **判断**：サプライヤ用・メーカー用の API は、役割（入力者など）と会社の種類（supplier・oem）の両方が合う人だけを通す
- **実際のコード**：`backend/app/deps.py`
- **採らなかったら何が起きるか**：役割と会社の組み合わせは DB の制約で守っていない。登録の誤りで、サプライヤの会社に「確認者」ができると、その人に全社のマトリクスが見える
- **外すと落ちるテスト**：`backend/tests/test_permissions.py` の `test_role_and_company_type_must_match`（18件）
- **車載ソフト開発に例えると**：権限のレベルだけでなく、証明書の発行元（どの会社の道具か）も確かめる

## サプライヤ管理者は自社の利用者だけを扱える

- **判断**：利用者の一覧・作成・変更で、サプライヤ管理者は自社の利用者だけ。システム管理者だと分かったときだけ全社。他社の利用者も、ない番号も同じ 404
- **実際のコード**：`backend/app/deps.py`（`managed_user`）

  ```python
  # 全社を見せるのは、システム管理者だと分かったときだけ（分からなければ自社に絞る）
  scope = None if admin.role == "sys_admin" else admin.company_id
  found = repo.user_in_scope(user_id, company_id=scope)
  ```

- **採らなかったら何が起きるか**：A 社の管理者が `/api/users/5` の 5 を変えて呼ぶだけで、B 社の人の役割を承認者に変えたり、無効にしたりできる。B 社の承認を A 社が止められる
- **外すと落ちるテスト**：`backend/tests/test_api_users.py` の `test_list_is_exactly_own_company`・`test_other_company_is_404_even_with_bad_body`・`test_created_user_belongs_to_own_company_and_can_log_in`、権限の表の他社 404
- **車載ソフト開発に例えると**：診断の権限を発行できるのは、自社の工場の端末の分だけ
- **ISO/SAE 21434・TARA**：権限の昇格（Elevation of privilege）への管理策

## DynamoDB は、読み方を全部書き出してからキーを決め、会社の番号をキーに入れる

- **判断**：API の読み書きを全部書き出し、それぞれが1回か数回の Query・GetItem で済むキーにする。Scan（全件の読み出し）は使わない。サプライヤの ECU の項目のキーは `CO#<会社>#ECU#<ECU>` にし、API はログインした人の会社の番号でキーを組み立てる。他社の ECU の番号を送っても、キーが存在せず 404 になる
- **実際のコード**：`backend/app/dynamo_repository.py`。設計は [dynamodb-design.md](../dynamodb-design.md) の K1〜K9 と「アクセスパターン」の表

  ```python
  def ecu_pk(company_id: int, ecu_id: int) -> str:
      return f"CO#{company_id}#ECU#{ecu_id}"
  ...
          # 会社の番号からキーを組み立てるので、他社の ECU には届かない（キーが存在しない＝404）
          item = self._get(ecu_key(company_id, ecu_id))
  ```

- **採らなかったら何が起きるか**：PostgreSQL と同じ感覚で表を作ると、一覧のたびに表を全部読む Scan になり、遅く、無料の枠も早く減る。ECU の番号だけをキーにすると「読んでから会社を比べる」形になり、比べ忘れた API が1つあれば、番号を書き換えるだけで他社のデータが読める
- **確かめるテスト**：他社の ECU で呼ぶと 404 になるテスト（`backend/tests/test_permissions.py` の `test_other_company_data_is_404_on_every_route_with_ids` など）を、DynamoDB でも流す（`--db-backend dynamodb`）
- **車載ソフト開発に例えると**：if 文で区画を分けるのではなく、MPU（メモリー保護）で区画を分ける。読み方を先に決めてからメモリーの配置を決める
- **ISO/SAE 21434・TARA**：会社ごとのデータの機密性。管理策を「アプリの比べ」から「データの置き方」に移し、比べ忘れという弱点をなくす

## コメントなどの番号が全社で通しなことは、受け入れる

- **判断**：コメント・版・ECU の番号は、会社ごとではなく全体で1つの連番にする。件数が推測できることは受け入れる
- **実際のコード**：`backend/app/models.py`（`id: Mapped[int] = mapped_column(BigInteger, primary_key=True)`）
- **受け入れると何が起きるか**：A 社の人が、自社のコメントの番号の飛び（例：501 の次が 540）を見ると、その間に全体で 40 件ほど投稿があったと推測できる。**分かるのはおおよその件数だけ**で、どの会社か・中身・宛先は分からない
- **受け入れる理由**：番号を知っていても、他社のものは上の絞り込みで 404 か 422 になり、読めない。番号を隠すには、推測できない番号（UUID など）にテーブルと URL を作り替える必要がある。件数の推測で失うものに対して大きい
- **外すと落ちるテスト**：なし（受け入れた性質なので、守る対象ではない）
- **見直すとき**：会社の外に公開する、または件数そのものが秘密になったとき
- **ISO/SAE 21434・TARA**：リスクの保有（受容）。影響が小さく、実現しても次の攻撃に使えないため
