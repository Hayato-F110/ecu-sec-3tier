# テスト・CI・開発の道具

[設計判断の目次](../design-decisions.md)に戻る。

## GitHub Actions でテストを自動で流し、CI には最小の権限だけを渡す

- **判断**：PR と main への push で全部のテストを流す。CI の権限は「リポジトリを読むだけ」。テストの件数の下限と、他社 404 のテストの件数を決めておき、減ったら落とす
- **実際のコード**：`.github/workflows/ci.yml`

  ```yaml
  permissions:
    contents: read # リポジトリを読むだけ。ほかの権限は全部なし
  ...
          persist-credentials: false # 取り出しに使った認証の情報を、あとの手順に残さない
  ...
          --require test_other_company_data_is_404_on_every_route_with_ids=11
  ```

- **採らなかったら何が起きるか**：他社のデータが見える変更が入っても、手元で流し忘れれば気づかずにマージされ、AWS に載る。CI に書き込みの権限があると、依存の部品が乗っ取られたときに、CI からリポジトリに書き込まれる。件数を見ないと、テストを消す・飛ばすだけで CI が緑になる
- **外すと落ちるテスト**：`tests/ci/test_workflow.py` の `test_workflow_follows_the_rules`・`test_loosening_is_found`（権限を広げる・認証の情報を残す・件数を下げる、などの書き換えを見つける）・`test_whole_workflow_is_the_expected_one`
- **車載ソフト開発に例えると**：リリースのたびに、全部の試験をビルドサーバーで流す。ビルドサーバーには署名の鍵を置かない
- **ISO/SAE 21434・TARA**：開発環境（供給の連鎖）への攻撃への管理策。検証の証拠を毎回残す（第10章の検証）

## 依存とイメージの脆弱性の検査は、別の CI にし、赤でも前からあるものはマージを止めない

- **判断**：脆弱性の検査は `audit.yml` に分け、PR・毎週土曜・手での起動で流す。重大（HIGH・CRITICAL）で直る版があるものだけを赤にする。PR が持ち込んだ脆弱性は直すまでマージしない。前からあるものは別の課題にする
- **実際のコード**：`.github/workflows/audit.yml`

  ```yaml
  run: trivy image --scanners vuln --severity HIGH,CRITICAL --ignore-unfixed --ignorefile tools/ci/trivyignore.yaml --show-suppressed --exit-code 1 audit-api
  ```

- **採らなかったら何が起きるか**：検査を `ci.yml` に混ぜると、外で新しい脆弱性が公開された日に、関係のない PR が全部マージできなくなる。逆に検査がなければ、使っている部品に既知の穴があっても気づかない
- **外すと落ちるテスト**：`tests/ci/test_audit.py`（検査の設定が決まりどおりか）
- **残るリスク**：外す脆弱性（`tools/ci/trivyignore.yaml`）は、書いた期限が来たら見直す必要がある
- **車載ソフト開発に例えると**：出荷後も、使っている部品の脆弱性の情報を定期的に見張る（ソフトの部品表の監視）
- **ISO/SAE 21434・TARA**：第8章の継続的なサイバーセキュリティの活動（脆弱性の監視と対応）

## 画面のテストの見本は、API の実際の応答から作る

- **判断**：API のテストが実際の応答を `frontend/src/fixtures/` に書き出し、画面のテストはそれを見本に使う。見本と応答が違えば API のテストが落ち、書き直すと画面のテストか型の検査が落ちる
- **実際のコード**：`backend/tests/test_fixtures_export.py` の `check` と、`frontend/src/like.ts`（実際の応答にない欄を重ねようとしたら落とす）
- **採らなかったら何が起きるか**：手で書いた見本は、実物とずれても気づけない。見本が「版がなくても全項目が返る」形で、API は空の一覧を返していたとき、最初の下書きを画面から作れない不具合をテストが見逃した
- **外すと落ちるテスト**：`backend/tests/test_fixtures_export.py::test_fixture_is_the_real_response`、`frontend/src/fixtures.test.tsx`「実際の応答にない欄を重ねようとしたら落とす」など
- **守れていないこと**：ログインと書き込みの応答の見本は手書きのまま
- **車載ソフト開発に例えると**：手で作った模擬信号ではなく、実車の通信ログを試験の入力にする
- **ISO/SAE 21434**：検証の証拠の確からしさ（試験環境が実物と合っていること）

## 同じ API のテストを、PostgreSQL と DynamoDB の両方で流す

- **判断**：DynamoDB 用に別のテストを書かず、同じ API のテストを `--db-backend dynamodb` でも流す。テストのデータの準備は PostgreSQL に直に書く所が約500か所あるので、書き換えずに、API を呼ぶごとに「PostgreSQL → DynamoDB へ写す → API を DynamoDB で動かす → 結果を PostgreSQL へ戻す → DynamoDB の中身の形を確かめる」
- **実際のコード**：`backend/tests/dynamo_sync.py`（`Mirror.push`・`pull_and_check`）、`backend/tests/api_helpers.py`（`SyncedClient`）
- **採らなかったら何が起きるか**：DynamoDB 用に別のテストを書くと、守りのテスト（他社は 404・職務分離・承認済みは上書きしない）を書き写し忘れる。「同じテストが両方で通る」ことが、動かす場所だけを変えた証拠になる
- **外すと落ちるテスト**：API のテスト全体。写しで隠れないように、API を呼ぶたびに DynamoDB の中身を PostgreSQL から作り直した形と比べる
- **残るリスク**：同時の操作のテストは写し合う方式では流せないので、別のテスト（`backend/tests/test_concurrent_approval.py`）で確かめる
- **車載ソフト開発に例えると**：同じ試験仕様を、実機（HILS）と模擬（SILS）の両方で流し、結果が同じことを確かめる
- **ISO/SAE 21434・TARA**：検証（第10章の、要件に対する試験）。環境を変えても管理策が効いていることの証拠

## Hook のレビューの時刻は、呼び出しではなく結果の時刻で git と比べる

- **判断**：`/code-review` を「コミットのあと」と数えるかは、レビューが返ってきた時刻で決める。git の時刻は秒で切り捨てられるので、結果が次の秒からのときだけ「あと」と数える
- **実際のコード**：`.claude/hooks/review-before-pr.mjs`

  ```js
  const afterGit = (r, gitTime) => r.doneAt >= gitTime + 1000;
  ```

- **採らなかったら何が起きるか**：コミットと同じ返答で呼んだレビューが、呼び出しの時刻がコミットより2秒早いために「ブランチの前のレビュー」とみなされ、レビュー済みの PR を止める
- **外すと落ちるテスト**：`tests/hooks/hooks.test.mjs` の A1・A2・A5（結果の時刻）、A6（同じ秒の中の結果を数えない）
- **残るリスク**：レビューの途中のコミットも「レビュー済み」と数える
- **車載ソフト開発に例えると**：ログの時刻の分解能が違う2つの記録を比べるときは、粗いほうに合わせて余裕をとる
- **ISO/SAE 21434・TARA**：開発の手順の守り（レビューを飛ばさない仕組み）の確かさ

## 土台のイメージに古いまま入っている OS の部品は、Dockerfile で直った版へ上げるだけにする

- **判断**：API のコンテナの土台（`python:3.14-slim`）に、直った版が Debian から出ているのに古いまま入っている部品があれば、その部品だけを上げる。新しい部品は入れない。取れなければビルドを止める。土台を別のものに替えたり、検査で「見なかったこと」にしたりはしない
- **実際のコード**：`backend/Dockerfile`

  ```dockerfile
  RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|' /etc/apt/sources.list.d/debian.sources \
      && apt-get update --error-on=any \
      && apt-get install --yes --no-install-recommends --only-upgrade passwd login.defs \
      && rm -rf /var/lib/apt/lists/*
  ```

- **採らなかったら何が起きるか**：
  - 何もしなければ、土台が作り直されるまで、直し方の分かっている弱点を持ったコンテナを配り続ける。脆弱性の検査も赤のままになり、新しく入った弱点が目に入らなくなる
  - `--error-on=any` がないと、取得に失敗しても古い版のままビルドが「成功」する
  - 取得先が http のままだと、EC2 の出口（443 番だけ）で取れない。また、途中で中身を差し替えられても通信の段階では気づけない
- **外すと落ちるテスト**：なし（ビルドのテストはない）。代わりに、脆弱性の検査（`audit.yml` のイメージの検査）が見張る。この行を足す前は、この検査が赤だった（土台が作り直されたあとは、外しても赤にならないことがある）
- **守れていないこと・残るリスク**：土台が直った版で作り直されたあとも、この行は残る（害はないが、消し忘れる）
- **車載ソフト開発に例えると**：供給元の基盤ソフト（BSW）に既知の不具合があり、供給元の修正版が出ているとき、該当のモジュールだけを差し替える。全体の版は上げない
- **ISO/SAE 21434・TARA**：サイバーセキュリティの監視と脆弱性の対処（第8章）。使っている部品の既知の弱点を見つけ、直す
