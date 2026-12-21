# Claude Code の設定（Hook・スキル・サブエージェント・権限）

Claude Code で開発するときに、決まりを仕組みで守らせるための設定。ほかのプロジェクトへ写すときは「写すときに直す所」を見る。

## Hook（`.claude/hooks/`、つなぎ方は `.claude/settings.json`）

Hook は、Claude が道具を使う前後や返答の終わりに自動で動く小さなプログラム。各ファイルの先頭に、詳しい決まりと理由がある。

### 止める：秘密情報・お金・元に戻せない操作

| Hook | いつ | 何をする | 見つけられない形 |
| --- | --- | --- | --- |
| protect-secrets | 道具の前（読み書き・コマンド） | `.env`・鍵・`~/.aws`・`~/.ssh`・`secrets/`・`*.tfstate`・`*.tfvars` に触る操作と、鍵らしい文字列の書き込みを止める | |
| guard-aws-cost | 道具の前（`.tf` の書き込み・コマンド） | NAT Gateway・マルチ AZ・Secrets Manager・ドメイン購入・RDS の外部公開・22番ポート・Elastic IP を止める。micro・small より大きいインスタンス、terraform の apply・destroy・import、aws の読むだけでない操作は確認を出す。`terraform state rm`・`force-unlock`・IAM のキーの作成は止める | |
| guard-delete | 道具の前（コマンド） | 消す操作・履歴の書き換えに、オーナーの確認を出す | |
| guard-no-verify | 道具の前（コマンド） | `git commit --no-verify` など、確かめを飛ばす指定を止める | |
| guard-settings-stash | 道具の前（コマンド） | `.claude/` に未コミットの変更があるときの `git stash` を止める（設定を退避すると、その間は deny などが外れる） | 引用の中（`bash -c "git stash"`）、変数・スクリプトの中、`popd` で戻った場所、PowerShell の行の続き |

### 止める：コミット・PR・課題の手順

| Hook | いつ | 何をする | 見つけられない形 |
| --- | --- | --- | --- |
| guard-commit | 道具の前（コマンド） | 検査と `git commit` を「&&」以外でつないだ形、`git add -A`・`--all`・`.`、`cd` と `git` を1つに書いた形を止める | 別のコマンドで流した検査の結果を見ずにコミットする |
| review-before-pr | 道具の前（`gh pr create`） | PR の説明の1行目に `Jira の課題：[課題キー]` がなければ止める。コードを変える PR で、最後のコミットのあとに `/code-review` の結果がなければ止める（レビューを1回以上していて、説明に「直しの証拠の表」があれば通す） | 何回目のレビューか。Claude が作らない PR |
| guard-merge-head | 道具の前（`gh pr merge`） | PR の最後のコミットが、説明の「実施したテスト」の表のコミットと違えば止める。この節がない PR（文書だけ）は通す | |
| guard-jira-fields | 道具の前（Jira の作成・編集・遷移） | ポイント・期限・開始日の抜けと、スプリントへ入れる操作を止める | |
| guard-done-evidence | 道具の前（Jira の遷移） | 「完了条件」「証拠」の列の表をコメントに書かずに「完了」へ移すのを止める。表に「未達」がある、または PR の番号にリンクがないときも止める | |

### 止める：動かし方の誤り

| Hook | いつ | 何をする | 見つけられない形 |
| --- | --- | --- | --- |
| guard-inline-backslash | 道具の前（コマンド） | `python -c`・`node -e` の中のバックスラッシュと、Bash で Windows のプログラムに `/c/…` の形の場所を渡すのを止める（プロジェクトの外に `C:\c` を作ってしまう） | |
| guard-long-foreground | 道具の前（コマンド） | 長い処理（pytest・docker のビルド・terraform の plan/apply/destroy・CI の見張り・`sleep` をくり返す待ち）を表で流すのと、検査をパイプにつなぐのを止める | 文字列・スクリプトの中のくり返し、`sleep` なしで何度も呼ぶ待ち |

### 返答を確かめる

| Hook | いつ | 何をする | 見つけられない形 |
| --- | --- | --- | --- |
| japanese-reply | 道具の前・返答の終わり | 英語だけの行があれば止める | |
| plain-terms | 返答の終わり | `plain-terms.json` の用語を、説明なしで使ったら止める | 一覧にない用語 |
| link-paths | 返答の終わり | 実在するファイルのパスを逆引用符だけで書く、またはリンク先がプロジェクトの根から開けないとき止める | URL・プロジェクトの外のファイル |
| no-idle-stop | 返答の終わり | 裏の処理も予約もないまま作業を止めようとしたら止める。「進められる作業：なし（理由）」と書けば通す | 裏の処理の間に実際に進めたか |
| wait-needs-next | 返答の終わり | 「待つ」と書いて「待つ間に進める課題：」がなければ止める | |
| answer-first | すべての道具の前 | 作業の途中に、答えを求めるオーナーのメッセージが届いたら、作業を進める道具を呼ばせない（読むだけの道具は通す） | 言葉の一覧にない言い方 |
| answer-in-final | 返答の終わり | 途中に届いたメッセージ1件ごとの答えが、最後の返答の「途中のメッセージへの答え」になければ止める | |

### 手伝う・知らせる

| Hook | いつ | 何をする |
| --- | --- | --- |
| format-and-lint | 道具の後（編集） | Python は ruff、画面は Prettier・ESLint、Terraform は `terraform fmt` をかける |
| save-agent-report | サブエージェントの終わり | 報告の全文を `.claude/agent-reports/` に保存する |
| main-checkout-stale | 会話の始め・道具の後（コマンド） | Hook が動く元の場所が `origin/main` より古いとき、Claude に知らせる（止めない） |

テスト：`node --test tests/hooks/`（Node の標準のテスト機能。追加の依存なし）

## 権限（`.claude/settings.json` の permissions）

正しい一覧は設定ファイル。おおまかな分け方は次のとおり。

- **deny**（実行させない）：秘密のファイルの読み取り、force push・main への直接の push、リポジトリの公開範囲の変更・削除、IAM ユーザー・アクセスキーの作成、アカウント・請求の操作、`terraform state rm`、Jira の削除系
- **ask**（毎回オーナーの確認）：`terraform apply`・`destroy`・`import`、aws の作る・変える・消す操作、S3 への書き込み・削除、DB のデータを消す操作（`docker compose down -v`・`alembic downgrade`）、ファイルの削除、履歴の書き換え、`gh repo create`、`winget install`
- **allow**（確認なし）：git の読み取り、Hook のテスト、pytest・ruff、`docker compose ps/logs`、`terraform fmt/validate/plan`、`aws sts get-caller-identity`

## スキル（`.claude/skills/`）

スキルは、決まった手順を書いた文書。`/名前` で呼ぶ。

| スキル | 使うとき |
| --- | --- |
| `/start-day` | 1日の始め（今日の課題の順番、Claude Code の新機能の確かめを含む） |
| `/story` | ストーリー1つを進める（設計案 → 承認 → テストを先に → 実装 → 確かめてコミット） |
| `/end-day` | 1日の終わり（作業の記録・作業時間・AWS の後片付け） |
| `/aws-session` | AWS を使う日の始め・終わり・月次 |
| `/design-decisions` | 各スプリントの最終日（設計判断の説明を足す） |
| `/retro` | 各スプリントの最終日（ふりかえり） |
| `/sec-check` | セキュリティの全体の確かめ |
| `/whats-new` | Claude Code の新機能を調べる |
| `/away` | オーナーが席を外す間の進め方 |

## サブエージェント（`.claude/agents/`、どれも読むだけ）

サブエージェントは、別の会話で動く確かめの担当。

| 名前 | 見るもの |
| --- | --- |
| security-reviewer | 会社ごとのデータ分離・認可・認証・状態の変更・秘密情報 |
| aws-cost-reviewer | Terraform の費用と公開範囲 |
| test-plan-reviewer | 仕様（[spec.md](spec.md)）・テストの一覧・テストのコードの突き合わせ |

## 写すときに直す所

| ファイル | 直すもの |
| --- | --- |
| `.claude/hooks/project.json` | Jira の課題キー・欄の ID・完了の遷移の ID |
| `.claude/hooks/plain-terms.json` | 説明なしで使わない用語の一覧 |
| `.claude/settings.json` | deny・ask・allow。AWS・Terraform を使わないなら、その行を外す |
| `.claude/hooks/review-before-pr.mjs` | 「コードを変える PR」とみなすフォルダの一覧 |
| `.claude/hooks/guard-aws-cost.mjs` | 止めるもの・確認を出すもの（AWS を使わないなら外す） |
| `.claude/agents/`・`.claude/skills/` | 読ませる文書の場所と、このシステムの守りの決まり |

## `CLAUDE.md` を写すとき（節ごと）

`CLAUDE.md` は分けずに1つのファイルにしている（Claude Code が毎回読むのは1つのため）。ほかのプロジェクトに写すときは、節ごとに次のように扱う。

| 節 | 扱い | 理由・直すもの |
| --- | --- | --- |
| 先頭（目的・期間・費用・データ） | 書き直す | このシステムの目的と、計画書・写しの関係 |
| 完了条件 | 書き直す | このプロジェクトの終わりの条件 |
| 技術の方針 | 書き直す | 言語・置き場所・依存の管理。秘密情報の置き場所（ローカルは Git の対象外のファイル、AWS は SSM Parameter Store）は、AWS を使うならそのまま使える |
| このシステムの守りの決まり | 書き直す | 会社ごとのデータ分離など、このシステムの業務の決まり。「新しい API には、他社のユーザーで呼んで 404 になるテストを入れる」の形は、利用者ごとにデータを分けるシステムならそのまま使える |
| 費用ゼロのガードレール | AWS を使うならそのまま使える | 使わないなら外す（`guard-aws-cost` も外す） |
| 守ること（承認をもらう・安全） | そのまま使える | 名前・会社の情報・Jira のサイト名の決まりも、どのプロジェクトでも同じ。`.claude/hooks/` の対応する Hook も一緒に写す |
| 進め方 | ほぼそのまま使える | 課題キー（`SC3`）・エピックとストーリーの番号・PR の見本のリンクを直す。「だれがマージを決めるか」「レビューの回数」「テストの実施の記録」は、どのプロジェクトでも同じ |
| 検査のコマンド | 書き直す | このリポジトリのコマンドと、テストの DB の名前 |
| オーナーへの伝え方 | ほぼそのまま使える | オーナーの経歴（車載ソフト開発）と、例えに使う分野を直す |
| 道具 | そのまま使える | この文書へのリンク |

スキル（`.claude/skills/`）は、マージやレビューの回数などの決まりを写さず、`CLAUDE.md` の節の名前で指している。決まりを変えるときは `CLAUDE.md` だけを直せばよい（`マージ`・`code-review`・`完了条件` などの語で全部のスキルを調べ、写しがないことを確かめた）。
