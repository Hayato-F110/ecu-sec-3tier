# ECU セキュリティ対策状況の管理システム（3層クライアントサーバー開発の練習）

サプライヤが ECU のセキュリティ対策状況を入力・承認し、メーカー（OEM）が承認済みの内容を一括で確認する業務システム。これを **ローカル（Docker Compose）→ AWS 従来型（ALB・EC2・RDS）→ AWS サーバーレス（Lambda・API Gateway・DynamoDB）** の3通りで動かす練習。計画の元は `3層クライアントサーバー開発 練習計画.docx`（以下「計画書」）。要点は `docs/spec.md`（仕様）と `docs/schedule.md`（日割り）に写してある。写しの誤り（決めた記録がないのに計画書と違う）は、計画書を正として写しを直す。途中で決めた変更は、計画書は変えず、写しに理由を添えて書く（途中の決定のたびに計画書の書き換えを頼まないため。いつ・だれが決めたかは、Git の履歴と PR で追える）。

ここの決まりは、オーナーが決めたもの。変えるとき・外すときは、オーナーの承認をもらう（いつ・なぜ決めたかは、Git の履歴と Jira にある）。

- 期間：17日＋予備1日。1日の量は、使用量の上限の前に1つの Day を PR まで終えること（`docs/schedule.md`「見直しの結果」）
- 費用：Claude のサブスクリプション以外 **0円**（AWS は無料プランのクレジットの範囲。第5章のガードレール）
- データ：すべてダミー。会社の情報・会社の Claude・会社の PC は使わない

## 完了条件（計画書 第1章。すべて満たしたら終了）

1. ローカルの Docker Compose で、画面・API・DB の3層が1コマンドで起動する
2. サプライヤの入力 → 承認 → メーカーでの一括確認 → 修正依頼・質問への回答が、画面から一通りできる
3. サプライヤ A のユーザーが、サプライヤ B のデータを読めないことを自動テストで確認し、GitHub Actions で通る
4. AWS 上の従来型構成（ALB・EC2・RDS）を Terraform で作り、動作確認後に削除できる
5. 同じ機能をサーバーレス構成でも動かし、2つの構成の違いをオーナーが自分の言葉で説明できる
6. 期間中の AWS 請求額が 0円である

## 技術の方針

| 層 | ローカル | AWS 従来型 | AWS サーバーレス |
| --- | --- | --- | --- |
| 画面 | React（Vite・TypeScript）＋ nginx | S3 ＋ CloudFront | S3 ＋ CloudFront |
| 処理 | Python（FastAPI） | EC2 のコンテナ（ALB の後ろ） | Lambda（FastAPI ＋ Mangum）＋ API Gateway |
| 保存 | PostgreSQL（Docker） | RDS for PostgreSQL | DynamoDB |

- アプリのコードはほぼそのままで、動かす場所だけを変える。各層の役割はどの環境でも同じ
- DB の変更は Alembic、テストは pytest（API）と Vitest（画面）、インフラは Terraform、CI は GitHub Actions、課題は Jira
- 置き場所：`backend/`（API）、`frontend/`（画面）、`infra/`（Terraform。`infra/classic/`・`infra/serverless/`・共通の部品 `infra/modules/`）、`tests/hooks/`（Hook のテスト）、`tests/ci/`・`tests/compose/`（CI と compose の設定の検査）、`tests/docs/`（論証の文書の検査）、`tests/infra/`（Terraform のファイルに、書いてはいけない書き方がないかの検査）・`infra/classic/tests/`（`terraform test`）、`tools/ci/`（CI の結果のまとめ）、`docs/`
- Python の依存は `uv` で管理し、`uv.lock` をコミット。npm は `save-exact` と lockfile。版は最新の安定版でよい（公開からの日数の制限なし）。入れる前に公式の変更履歴とセキュリティ情報を確かめる
- 秘密情報（DB のパスワード、JWT の鍵）はローカルでは `.env`（Git の対象外。見本は `env.example`）、AWS 上では **SSM Parameter Store（標準）**。Secrets Manager は使わない（有料）
- シェルは Windows の PowerShell 7 と Git Bash（どちらも使える）

## このシステムの守りの決まり（計画書 第2章・第8章）

1. **会社ごとのデータ分離**：すべての API で、ログインユーザーの会社でデータを絞り込む。画面で隠すだけにしない。コメントも同じ
2. **他社のデータには 403 ではなく 404** を返す（存在も分からないようにする）
3. **状態の変更は API 側で検証する**（承認済みの版は編集できない、申請者本人は承認できない＝職務分離、修正依頼には理由が必須）
4. **承認済みの版は上書きしない**。更新は新しい版を作る。新しい版が承認されるまで、メーカーには前の承認版を見せる
5. すべての状態変更とコメントを監査ログに残す
6. パスワードは bcrypt でハッシュ化。認証は JWT
7. 新しい API を足すときは、**他社のユーザーで呼んで 404 になるテスト**を同じ PR に入れる（完了条件3）。**例外**：会社のデータを返さない API（死活確認 `/api/health` など。だれが呼んでも同じ応答）は対象外。代わりに、応答に会社のデータがないことを確かめるテストを入れ、対象外にした理由をテストの一覧（`docs/test-plans/`）に書く（書かないと、付け忘れと見分けられないため）

## 費用ゼロのガードレール（計画書 第5章）

- **やらない**：NAT Gateway、RDS のマルチ AZ・大きなインスタンス、独自ドメインの購入、使わない Elastic IP、有料プランへの切り替え、Secrets Manager
- **AWS を使う日（Phase 3・4）の始めと終わり**は `/aws-session` の手順に従う（残りクレジットの確認 → 作業 → `terraform destroy` → 請求とコスト管理で使用量の確認）
- `terraform apply`・`terraform destroy`・`aws * delete*` などは、毎回オーナーの確認が出る（`.claude/settings.json` の ask）
- 仕組み：Hook `guard-aws-cost` が、上の「やらない」を Terraform のファイルと aws CLI で止める。micro・small より大きいインスタンスは確認を出す
- ルートユーザーのアクセスキーは作らない。練習用の IAM ユーザー（MFA あり）だけを使う。IAM ユーザー・キーの作成は Claude からは行わない（deny）

## 守ること

### 必ず止まってオーナーの承認をもらう

1. ファイル・ブランチの削除、履歴の書き換え（`rm -rf`、`git push --force`、`git reset --hard` など）。**例外**：CI が緑で（CI ができるまでは、手元の検査が通って）main にマージした作業ブランチは、承認なしで削除してよい（ローカルは `git branch -d`、リモートは `git push origin --delete`）。その作業場所（`.claude/worktrees/<名前>`）も `git worktree remove`（`--force` なし）で消してよい。**`tmp/` の下でも、作業のために消さない**：取り出し・出力は毎回新しい名前のフォルダ・ファイルに書く（例：`tmp/ci-<実行の番号>/`）。片付けは `/retro`（スプリントの最終日）と `/aws-session`（plan のファイル）の手順で、承認をもらって行う。仕組み：Hook `guard-delete` が確認の画面を出す
2. 秘密情報（API キー、トークン、`.env`、`*.tfstate`）に関わる操作。見つけたらすぐ止まって知らせる。仕組み：Hook `protect-secrets` と permissions の deny
3. **お金がかかる操作、外部サービスへの登録・契約**。AWS のリソースを作る・消す操作（`terraform apply`・`destroy` を含む）
4. リポジトリの公開範囲の変更、公開範囲が広がる設定の変更（GitHub のリポジトリの作成も含む）
5. 自分で直すループが1つの課題で10回を超えたとき
6. 計画（技術の方針・スプリントの範囲・完了条件）の変更が必要なとき

上記以外（編集、インストール、テスト、ビルド、ブランチ、コミット、PR 作成、「だれがマージを決めるか」で Claude が決める PR のマージ）は承認を待たずに進める。人の作業が要るとき（AWS の画面での操作、MFA、Jira の画面での操作など）は「オーナーの作業」として手順を渡し、待たずにほかの課題を進める。

### 安全

- 会社の情報・実在の ECU の情報を、リポジトリにも AI サービスにも入れない。ダミーデータは架空の会社名・品番だけを使う
- 人の名前を、リポジトリ・コミット・PR・Jira に書かない（「オーナー」と書く）。例外：外の部品のライセンスが求める著作権の表示
- 既定の動作（公開・非公開、権限など）は、実行する前に確かめる
- Jira のサイトの本当の名前を、リポジトリのファイルに書かない（`<サイト名>` と書く）
- gh のログインの権限を広げない。`.github/workflows/` を変える PR は、オーナーが GitHub の画面でマージする
- `.claude/` に未コミットの変更があるときは `git stash` を使わない（設定を退避すると、その間 deny などが外れる）。仕組み：Hook `guard-settings-stash`
- Jira の MCP は**作成・更新まで**。削除系（`executeDestructive`。スプリントの作成・開始・終了も含む）は使わない（deny）。まとめて作る前に1件で試す、作る前に同じ要約の課題がないか確かめる、間違えた課題は削除せず「完了」＋ラベルで閉じる

## 進め方（1ストーリーの進め方・ブランチ・コミット・PR）

- **1ストーリーの進め方**（計画書 第6章）：Plan モードで設計案を出す → オーナーが承認する → **テストを先に書く**（実装の前に流して落ちる＝赤を確かめる）→ 実装する → 差分と検査の結果を確かめてからコミットする。手順は `/story`。**課題に着手したら（設計案・テストの一覧・調査の下書きを書く前。承認待ちの間の下書きも含む）、Jira で「進行中」にし、開始日を実際の日にする**（`/story` を使わずに設計案を書くと、「未着手」のまま残りやすいため。Hook では止められない）
- 作業はすべて Jira の課題に対応させる。フェーズ＝エピック、計画書 第4章の1日分＝ストーリー（**途中で見つけた課題の種類**：作ったものが決まりどおりに動かない不具合＝「バグ」、守りの強化・道具（Hook など）・テストの改善・あとの Day への申し送り＝「タスク」）、スプリント＝3日。ブランチ `feature/SC3-xx-短い説明`、コミットの先頭に `SC3-xx`（どの課題にも当たらない作業は、その日のストーリーの課題）。Jira のプロジェクトは「ECUセキュリティ対策管理」（キー SC3、チーム管理対象のスクラム）。エピックはフェーズ（SC3-1・3〜7）と改善（SC3-65。フェーズの Day が終わる日より後に行う課題の親。フェーズを順に完了して次へ進めるため）、ストーリーは Day 1〜18（SC3-2・8〜24）。課題キー・欄の ID・完了の遷移の ID は `.claude/hooks/project.json`
- **途中で見つけたことは、今のスプリントに入れずバックログへ**。今のスプリントに入れるのはオーナーが決めたときだけ。**課題を作ったら、同じ返答で「どのスプリントに入れるのがおすすめか」と理由を伝える**（関係する Day・ゴール・期限）。仕組み：Hook `guard-jira-fields`（作るときのポイント・期限・開始日の抜けと、スプリントへ入れる操作を止める）
- **課題の順番の条件は、Jira のリンクでつなぐ**（説明に書くだけにしない）。先に終える課題は「Blocks」（`createJiraIssueLink` の `inwardIssue` に先の課題、`outwardIssue` に後の課題）、一緒に進める課題は「Relates」。課題を作ったとき・順番が決まったときに同じ返答でつなぎ、`getJiraIssue`（`view: evidence`）の `issuelinks` で載ったことを確かめる（説明に書いただけでは、画面のボードで順番が見えないため）。`/start-day` は `issuelinks` を読んで作業の順番に使う。仕組み：なし（Hook では、順番の条件があるかを見分けられない）
- **進め方の判断（スプリント・バックログ・ふりかえり・見積もり。おすすめを含む）は、スクラムガイド 2020（https://scrumguides.org/scrum-guide.html 。手元の写しは `docs/reference/scrum-guide/`）の該当の節を根拠に含め、節の名前を添える**。計画書・CLAUDE.md の決まりと食い違うときは、その違いも書く（オーナーの決定）
- **課題を完了にする前に**：`getJiraIssue` で完了条件を読み直し、条件ごとに証拠（PR・CI の実行・ファイル:行。PR は URL のリンクで）を付けた表（見出しに「完了条件」「証拠」の列）を課題のコメントに書いてから「完了」に移す。未達が1つでもあれば完了にしない。仕組み：Hook `guard-done-evidence`（この会話でその課題に表のコメントがないか、表に「未達」があるか、証拠の「PR #番号」に PR の URL のリンクがなければ止める）。毎日の終わりに実際の作業時間を記録する
- **引き継ぎ（`docs/handoff.md`）は今の状態だけにする**。前の状態は Git の履歴にある
- **PR の説明の1行目に `Jira の課題：[SC3-xx]` と書く**（角かっこ付きで、GitHub for Jira のアプリが Jira の課題へのリンクにする。角かっこなしはリンクにならない。PR のコメントでも同じ。Jira の課題の「開発」の欄には、ブランチ名・コミット・PR の題名の `SC3-xx` から PR が載る）。仕組み：Hook `review-before-pr`（Claude が流す `gh pr create` で、説明の1行目になければ止める。文書だけの PR も対象）
- main への変更は必ず PR。**だれがマージを決めるか**（マージの決まりはここだけに書く。ほかの文と食い違うときは、ここを正とする）：
  - **最後の `/code-review` のあとに、その PR のコードを直すコミットがある PR：オーナーが決める**。Claude は「直しの証拠の表」と検査の結果を返答に載せて聞き、答えが来るまでマージしない（待つ間は次の課題を進める）。ほかの件への「おすすめ通り」は答えとみなさない。マージの操作は Claude がする
  - **それ以外の PR（文書だけの PR を含む）：Claude が決めて、聞かずにマージする**
  - どちらも、マージの前に次の条件を満たす：CI ができてからは CI が緑になってから。CI ができるまで（Day 11 まで）は、手元の検査（Hook のテスト・関係するテスト）が通り、その結果と、レビューの指摘の仕分け（最後の回のあとに直したなら、直しの証拠の表も）を PR に書いてからマージする。マージしたら、手元の main を `git pull --ff-only` で最新にし、マージ済みのブランチを片付ける
  - 脆弱性の検査（`audit.yml`）の緑は、上の条件の「CI」に含めない（「CI」は `ci.yml` のこと）。赤なら、その PR が入れた脆弱性は直すまでマージせず、前からあるものは別の課題にする
- **コードを変える PR は、出す前に Claude が自分で `/code-review` を呼ぶ**。対象は `backend/`・`frontend/`・`infra/`・`tests/`・`tools/`・`.claude/hooks/`・`.github/workflows/` を変える PR。指摘は「直す／直さない（理由）」に仕分けて PR の説明に書く。**回数は PR の中身で決める**（ポイントでは決めない。このプロジェクトのストーリーはすべて5ポイントで、ポイントでは差がつかないため）：
  - 文書だけの PR：なし
  - コードを変える PR：1回
  - 守りに関わる変更（会社ごとのデータ分離・認可・認証・状態の変更の検証・CI の検査・権限・公開範囲・AWS のネットワークと IAM・Hook）：2回まで
  - 最後の回で残った指摘は回し直さない。最後の回のあとに直したときは、PR の説明に「## 直しの証拠の表」（列：コミット・どの指摘の直しか・一般的な言葉で何が変わるか・直しを戻すと落ちるテスト）を書き、オーナーはその表とテストの結果でマージを決める（上の「だれがマージを決めるか」の1つ目）。直しを戻しても落ちるテストがなければ、テストを足して落ちることを確かめる
  - 仕組み：Hook `review-before-pr`（コードを変える PR で、最後のコミットのあとにレビューがなければ止める。ただし、このブランチでレビューを1回以上していて、PR の説明に「直しの証拠の表」があれば通す。PR の説明は `--body-file` のファイルで渡す）
  - Hook で守れないこと：表を書いてよいのは**最後の回のあと**だけ（2回までの PR で、1回目のあとに表を書いて2回目を飛ばさない）。何回目のレビューかを Hook は見分けられないので、PR の説明に「レビュー：N 回目で終了（上限 M 回）」と書き、オーナーが確かめる
- **テストの実施の記録**（あとからテストを再現し、AI で開発したものの品質保証を論証できるようにするため）：コードを変える PR の説明の「確かめたこと」に、次を書く。専用の道具は作らず、CI の記録を使う（CI の記録は公開リポジトリでは最長90日で消えるので、この表を永続の記録にする）
  - **実施したテスト**：コミット、対象のフォルダの中身のハッシュ（`git rev-parse <コミット>:backend` など）、コマンド、環境（言語・DB の版）、件数と結果。CI ができたら実行の URL も。コミットした版で流し、流す前後でハッシュが同じことを確かめる
  - **NG から OK まで**：NG になったテスト・原因・直したコミット・OK になった版の表。CI ができたら、テストを先に push して NG の実行も残し、NG と OK の実行の URL を書く
  - **テスト自体の妥当性**：実装の前に落ちたこと、守りに関わる変更では守りを1つずつ外すと落ちたこと。落ちなかったものと、確かめていないこと（残るリスク）も書く
  - 見本は [PR #51](https://github.com/Hayato-F110/ecu-sec-3tier/pull/51)。論証の文書は `docs/assurance/`
- **コミットの決まり**：`git status`・`git diff`（`--staged` も）で変更を見てから、ファイルを名前で指定して `git add` する（`git add -A` は使わない）。次があれば止めて知らせる：秘密情報・`*.tfstate`・`*.tfvars`・`.terraform/`、人の名前・会社の情報・実在の ECU の情報。次は自分で直して進める：main の上にいる（`feature/SC3-xx-…` を作る）、関係のない変更が混ざっている（コミットを分ける）、`tmp/`・`.venv/`・`node_modules/`・画面の写しが入っている（外す）。静的解析と変えたファイルのテストが通ってからコミットし、push・PR の前には全体の検査を流す（下の「検査のコマンド」）。メッセージは `SC3-xx 要約`（日本語。必要なら本文に「なぜ」を1〜3行）で、最後にシステムの指示の Co-Authored-By の行を付ける。検査からコミットまでは「&&」だけでつなぐ。`cd` と `git` は1つのコマンドに書かない（許可の確認が出るため。`cd` を先に単独で呼ぶ）。仕組み：Hook `guard-commit`（別のコマンドで流した検査の結果を見ずにコミットする場合は止められない）
- **CI・マージを待たない**：PR を出したら CI はバックグラウンドで見張り、その間に `origin/main` から次の課題のブランチを作って進める。PR は重ねない
- エラーや拒否が出たら推測で進めず、実際の値・ログを確かめる。**落ちたら、まずログを全部読む**（① 絞り込まずに全文 ② 分かったこと／分からないことを書き分ける ③ 仮説と確かめ方）
- **実装・調査・オーナーへの操作の指示の前に、毎回、各技術の最新の公開仕様を確認する**（FastAPI、SQLAlchemy、Alembic、React、Terraform の AWS プロバイダ、AWS の料金・無料枠、GitHub Actions、Atlassian など）。公式ドキュメントで確かめ、出典を添える。記憶だけで書かない。AWS の画面の名前は資料と違うことがあるので、実際の画面と照らし合わせる。確かめられなかった手順は「確かめられなかった」と書く。仕組み：なし（Hook で試したが、誤って止めることが多いので使っていない）
- AI の指摘は理由をつけて「直す／直さない」を仕分ける
- **設計判断の説明**（計画書 第6章・第8章）：各スプリントの最後に、そのスプリントの主な設計判断ごとに「採らなかったら何が起きるか」を、**実際のコードを例に** `docs/design-decisions.md` に書く。オーナーが質問しなくても毎回行う。手順は `/design-decisions`。途中で変えた判断も追加する
- 毎日の終わりに `docs/devlog/YYYY-MM-DD.md`（やったこと・失敗・学び・実際の作業時間）。手順は `/end-day`
- **スプリントのふりかえり**：各スプリントの最終日に行う（うまくいったこと・詰まったこと・次に変えること）。手順は `/retro`

## 検査のコマンド

（各層を作った日に、ここを実際のコマンドに更新する）

- Hook のテスト：`node --test tests/hooks/`
- compose の設定の検査（3層は起動しない）：`node --test tests/compose/`
- CI の決まり（`.github/workflows/`）と結果のまとめ（`tools/ci/`）：`cd backend && uv run pytest ../tests/ci`、`uv run ruff check . ../tools ../tests/ci ../tests/docs`・`uv run ruff format --check . ../tools ../tests/ci ../tests/docs`
- 品質保証の論証（`docs/assurance/`）のリンク・テストの名前・コミット：`cd backend && uv run pytest ../tests/docs`
- CI：PR と main への push で `.github/workflows/ci.yml` が全部を流す。テストを足したら、リポジトリの直下で `uv run --project backend python tools/ci/counts.py` を流し（先に `frontend/` で `npm ci`）、`--min-tests`・`--require` の件数を2つのファイルに書く（hooks・compose・infra・terraform の件数は手で直す）
- 脆弱性の検査：PR・土曜 17:00（日本時間）・手での起動で `.github/workflows/audit.yml` が流れる。赤のときの扱いは「だれがマージを決めるか」。イメージの脆弱性を外すときは、`tools/ci/trivyignore.yaml` に番号・理由・期限を書く
- API：`cd backend && uv run pytest`、静的解析 `uv run ruff check .`・`uv run ruff format --check .`。テストは同じ PostgreSQL に `ecu_sec_test`・`ecu_sec_test_migrations`・`ecu_sec_test_concurrent`（同時の操作。終わりに消す）を作り直して流す（開発用の `ecu_sec` には触らない。DB が起動している必要がある）
- DB：テーブルの作成・更新 `cd backend && uv run alembic upgrade head`、API 用の DB ユーザーの作成と権限の付け直し `uv run python -m app.db_roles`（Alembic のあと。持ち主の接続で流す。表を足したら `app/db_roles.py` の `GRANTS` にも書く）、ダミーデータ `uv run python -m app.seed`（データがあれば何もしない）。テーブルを変えたら `uv run alembic revision --autogenerate -m "説明"` で変更履歴を作り、中身を読んでから使う
- 画面：`cd frontend && npm test`（Vitest。`fetch` を差し替えて API の応答を作る）、`npm run lint`（ESLint と Prettier）、`npm run build`（型の検査とビルド）。依存を入れるのは `npm ci`。Vitest は PowerShell で大文字の `C:\…` に `Set-Location` してから流す（小文字の `c:` だと「current suite」の誤りが出る）
- 画面のコンテナ（nginx）：`node --test tests/web/`（3層が動いているときだけ確かめ、止まっていれば飛ばす。`nginx.conf` を変えたら `docker compose up -d --build web` のあとに流す）
- 画面を開く：`docker compose up -d --build` のあと `http://127.0.0.1:8080` でログイン（メールアドレスは `a-editor@example.com`・`oem-reviewer@example.com` など、パスワードは `.env` の `SEED_USER_PASSWORD`）。`.env` には `JWT_SECRET_KEY`（32バイト以上）が必須。データがすでにある DB にパスワードを入れるのは `docker compose run --rm migrate python -m app.seed --set-passwords`（API のコンテナは持ち主のパスワードを持たないため）。`.env` には API 用の DB ユーザー（`POSTGRES_APP_USER`・`POSTGRES_APP_PASSWORD`）も必須
- 画面のコンテナのテストで、ログインして呼ぶ確かめも流すには、`SEED_USER_PASSWORD` を環境変数で渡す（渡さなければその確かめだけ飛ばす）
- インフラ：`terraform -chdir=infra/classic fmt -check`・`validate`・`test`（AWS につながない偽のプロバイダで設定の値を確かめる）・`plan`、`node --test tests/infra/`（書いてはいけない書き方の検査）。terraform は winget で入れたので、Git Bash の検索パスにない（PowerShell から置き場所を指定して呼ぶ）。CI は `infra` の仕事で fmt・validate・test・`tests/infra` を流す（テストを足したら `terraform.xml`・`infra.xml` の `--min-tests` を上げる）。画面と API の入口の部品は `terraform -chdir=infra/modules/web_front init -backend=false`・`fmt -check`・`validate`・`test` を別に流す（部品の中身のテストは部品のフォルダにある。CI は `terraform-web-front.xml`）。部品の lock file は従来型と同じ版にそろえる（`tests/infra` で確かめる）。Windows では `terraform test -filter` のパスが合わず 0 件で「成功」になることがあるので、`-filter` は使わない
- サーバーレス：`terraform -chdir=infra/serverless fmt -check -recursive`・`validate`・`test`（CI は `terraform-serverless.xml`）。Lambda に送るファイルは `uv run --project backend python infra/serverless/build.py`（コミットごとに `infra/serverless/build/<コミット>/` を作る。前のフォルダは消さない）。plan には `lambda_build_dir` と、オーナーの PC の IP の `allowed_cidr`（環境変数 `TF_VAR_allowed_cidr`。ファイルに書かない。IP は Claude が取り、表示もオーナーへの質問もしない）を渡す。画面は CloudFront の住所（出力 `web_url`）で開き、API Gateway を直に呼ぶと 403 になる。API のテストを DynamoDB でも流すのは `docker compose --profile dynamodb up -d dynamodb` のあと `cd backend && uv run pytest --db-backend dynamodb`（PostgreSQL も要る。API を呼ぶごとに中身を写し合う）
- 3層の起動：`docker compose up -d`（止めるのは `docker compose down`。`-v` はデータを消すので確認が要る）
- pytest・docker compose のビルド・terraform の plan/apply/destroy は長い処理なので、`run_in_background: true` で動かす（Hook `guard-long-foreground` が止める）。検査の出力をパイプ（`|`）につながない

## オーナーへの伝え方

- 回答は日本語で簡潔に。作業の区切りごとに「完了したこと／次にやること」を短くまとめる。仕組み：Hook `japanese-reply`
- **返答を終えて作業を止めない**：返答を終えると、裏の処理の通知かオーナーのメッセージが来るまで動けない。裏の処理がないときは、返答を終えずに次の課題を進める。オーナーに聞くことがあっても、聞いたうえでほかの課題を進める。本当に進められる作業がないときだけ、スプリントの残りの課題を確かめ、「進められる作業：なし（SC3-xx：理由、…）」と書いて終える（作業を終えてよい場面は、かっこの中を「オーナーが止めた」「使用量の上限」「1日の終わり」「確認だけの依頼」「残りの課題なし」「承認が要る問題で止めた」のどれかだけにする）。仕組み：Hook `no-idle-stop`（裏の処理の間に実際に進めたかは見分けられない）
- **応答を遅くしない**：作業中にオーナーのメッセージが来たら、次のツールを呼ぶ前に文章で答える。長い処理はバックグラウンドで動かし、待つ間に「何を・いつまでに」と「待つ間に進める課題：〜」を1行で伝えて、その課題を進める。仕組み：Hook `guard-long-foreground`（長いコマンドだけ）・`wait-needs-next`（裏の処理も予約もないときは `no-idle-stop` が見る）。`/code-review` の前の知らせは Hook で確かめられない。**作業の途中に届いたメッセージへの答えは、その回の最後の返答に「## 途中のメッセージへの答え」の見出しで書き直す**（合間の文は、オーナーの画面で折りたたまれて見えないことがある）。仕組み：Hook `answer-in-final`。5時間の使用量が 80% を超えたら、新しい大きな作業を始めず、今の作業をコミット・PR にして引き継ぎを更新する
- オーナーは車載ソフト開発のエンジニア（C言語、ISO/SAE 21434・UN-R155・TARA に詳しい。Web・クラウド・CI/CD は学びながら）。**練習の目的は「オーナーが説明できるようになること」**なので、書くだけでなく設計の理由も説明する。新しい概念は、C言語や車載ソフト開発（ECU、診断、セキュアブート、鍵管理など）に例えて短く説明する
- **一般的でない用語を使わない**。言いかえられない用語（IDOR、JWT、ALB など）は、その返答・文書で初めて出すときに、かっこで一言の意味を添える。通じなかった用語は `.claude/hooks/plain-terms.json` に足す。仕組み：Hook `plain-terms`
- サーバー・CI・Terraform・設定の変更は、各行の意味を1行で説明する
- オーナーに渡すコマンドに見本の文字（`<値>` など）を置かず、値は `.env` から読む形にする。渡すスクリプトは文字コード 932 で実際に流してから渡す
- エラーは、原因の仮説と確かめ方を示してから直す
- **開いて確かめるファイル・URL は、クリックできるリンクにする**。仕組み：Hook `link-paths`（プロジェクトの中のファイルだけ。URL とプロジェクトの外は見ない）
- **決めてほしいことには、おすすめと理由を必ず添える**（おすすめを先頭に「おすすめ：…。理由：…」）
- **オーナーに差分を読ませない**：確認を頼むときは、直しごとの「何が変わるか・直しを戻すと落ちるテスト」の表と、画面・API の実際の結果で判断してもらう
- **根拠のないことを書かない**：「今後は〜します」と書くのは、守らせる仕組み（Hook・テスト・手順の文書）を同じ返答で作ったか、作ることを提案したときだけ。確かめていない事実を断定しない

## 道具（`.claude/`）

- Hook の一覧と理由は `docs/claude-setup.md`
