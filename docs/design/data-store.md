# データの保存先

[設計判断の目次](../design-decisions.md)に戻る。

## DB は PostgreSQL にする

- **判断**：ローカルは PostgreSQL（Docker）、AWS は RDS for PostgreSQL。PC に MySQL が入っていても使わない
- **実際のコード**：`docker-compose.yml` の `image: postgres:18-alpine`
- **採らなかったら（MySQL にしていたら）何が起きるか**：MySQL では、テーブルを作る・変える命令（DDL）を流すと、その時点で自動的に確定する。Alembic の変更履歴を流している途中で失敗すると、途中までの変更が残り、手で直すことになる。PostgreSQL は複数の DDL をまとめて取り消せるので、変更前に戻る
  - 出典：https://dev.mysql.com/doc/refman/8.4/en/implicit-commit.html ・ https://dev.mysql.com/doc/refman/8.4/en/atomic-ddl.html
- **外すと落ちるテスト**：`tests/test_migrations.py::test_downgrade_base_then_upgrade_again`（変更履歴の往復）。「途中で失敗したら元に戻る」こと自体のテストは**なし**（PostgreSQL そのものの性質で、このシステムのコードではないため）
- **車載ソフト開発に例えると**：A/B の2面を持つ ECU の書き換え。途中で失敗しても元の面に戻れる
- **ISO/SAE 21434**：構成管理（変更の途中の壊れた状態を残さない）

## テーブルの変更を Alembic で管理する

- **判断**：テーブルの形は、手で ALTER せず、Alembic の変更履歴（`backend/alembic/versions/`）だけで変える
- **実際のコード**：`backend/alembic/versions/2026_11_22_1946-3abdc64d9531_create_tables.py`（9つのテーブルと制約を作る1つ目の変更履歴）。モデル（`backend/app/models.py`）と変更履歴がずれていないかを、テストで毎回比べる
- **採らなかったら何が起きるか**：手元で `ALTER TABLE` を打って直すと、AWS の RDS には同じ変更が入らない。API は起動するが、その列を読むところで落ちる。どの変更がいつ入ったかも追えない
- **外すと落ちるテスト**：`tests/test_migrations.py::test_models_match_migrations`（モデルだけを変えて変更履歴を作り忘れると落ちる）、`test_downgrade_base_then_upgrade_again`
- **車載ソフト開発に例えると**：ECU の不揮発メモリのレイアウト変更を、変換の手順（マイグレーション）つきで版管理するのと同じ
- **ISO/SAE 21434**：構成管理（変更を追える状態にしておく）

## API と保存先の間に「読み書きの層」を切り出し、PostgreSQL と DynamoDB を設定で選ぶ

- **判断**：API の処理は「ECU を読む」「版を条件つきで書く」などの関数（`Repository`）だけを呼ぶ。PostgreSQL 用（`SqlRepository`）と DynamoDB 用（`DynamoRepository`）の2つを作り、設定 `DB_BACKEND` で選ぶ
- **実際のコード**：`backend/app/repository.py`、`backend/app/deps.py`

  ```python
  def get_repo(request: Request, db: Db) -> Repository:
      ...
      if db is None:
          client, names = request.app.state.dynamo
          return DynamoRepository(client, names)
      return SqlRepository(db)
  ```

- **採らなかったら何が起きるか**：API の中に「DynamoDB なら〜」の if を足すと、7つの API のファイルのすべての処理が2通りになる。会社ごとの絞り込みを片方だけ書き忘れても気づきにくく、その API だけ他社のデータが読める
- **外すと落ちるテスト**：同じ API のテストを PostgreSQL と DynamoDB の両方で流し、どちらでも同じ動きになることを確かめる。設定の選び方は `backend/tests/test_config_backend.py`
- **車載ソフト開発に例えると**：アプリから直にレジスタを触っている所を、ドライバの層（AUTOSAR の MCAL のような層）に切り出し、マイコンごとのドライバを差し替える
- **ISO/SAE 21434・TARA**：管理策（会社ごとの絞り込み）を1か所の層に集め、実装の抜けという弱点を減らす
