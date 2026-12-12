# Claude Code の設定（Hook・スキル・サブエージェント）

nori-adventure（2026-11）の設定を、このプロジェクト向けに引き継いだもの（2026-11-22）。各 Hook のファイルの先頭に、作った理由（起きた事故）を書いてある。

## Hook（`.claude/hooks/`、つなぎ方は `.claude/settings.json`）

| Hook | いつ | 何をする | 引き継ぎ |
| --- | --- | --- | --- |
| protect-secrets | 道具の前（読み書き・コマンド） | `.env`・鍵・`~/.aws`・`~/.ssh`・`secrets/`・**`*.tfstate`・`*.tfvars`** に触る操作と、鍵らしい文字列の書き込みを止める | 引き継ぎ＋Terraform を追加 |
| guard-aws-cost | 道具の前（.tf の書き込み・コマンド） | NAT Gateway・マルチ AZ・Secrets Manager・ドメイン購入・RDS の外部公開・22番ポート・Elastic IP を止め、micro・small より大きいインスタンスは確認を出す。terraform の apply・destroy・import など と aws の読むだけでない操作は、置き場所の全体・つないだ形・変数・スクリプトのファイルの中でも確認を出し、settings で禁じている terraform state rm・force-unlock・IAM のキーの作成などは止める（SC3-79。settings の決まりは置き場所つきの呼び出しに当たらないため） | **新規**（計画書 第5章・第8章） |
| guard-delete | 道具の前（コマンド） | 消す操作・履歴の書き換えに、オーナーの確認を出す | そのまま |
| guard-no-verify | 道具の前（コマンド） | `git commit --no-verify` などの確認を飛ばす指定を止める | そのまま |
| guard-inline-backslash | 道具の前（コマンド） | `python -c`・`node -e` の中の Windows のパス・正規表現のバックスラッシュを止める。Bash で、Windows のプログラム（uv・python・node・npm・terraform・docker・gh・ruff など）の引数に Git Bash の `/c/…` の形の場所があれば止める（`cd`・`ls` など Git Bash の中だけのコマンド、相対の場所、`C:/…` は通す） | そのまま。**変更**（2026-12-10、SC3-75）：`/c/…` を Windows のプログラムが「今のドライブの直下の c フォルダ」と読み、プロジェクトの外に `C:\c` を作ったため |
| guard-long-foreground | 道具の前（コマンド） | 長い処理（**pytest・docker compose build/up・terraform plan/apply/destroy**・E2E・CI の見張り・**`sleep` をくり返す待ち**）を表で流すのと、検査をパイプにつなぐのを止める | 対象をこのプロジェクト向けに変更。2026-11-30（SC3-46）：`/code-review` の知らせの確かめ（SC3-32・49）は、会話の記録に文が入らず働かないので外した。2026-12-12（SC3-67）：`sleep` をくり返す待ちを足した。文字列の中・スクリプトのファイルの中のくり返しと、`sleep` なしで同じ確かめを何度も呼ぶことは見つけられない |
| guard-commit | 道具の前（コマンド） | 検査と `git commit` を「&&」以外でつないだコマンド、`git add -A`・`--all`・`.`、`cd` と `git` を1つに書いたコマンドを止める | **新規**（2026-11-30、SC3-64）：落ちたままのコミット（789c22d）と `git add -A`（7071d09）、`cd` と `git` の組で出る許可の確認を防ぐため |
| review-before-pr | 道具の前（`gh pr create`） | コードを変える PR で、最後のコミットのあとに `/code-review` を呼んでいなければ止める。ただし、その場所でレビューを1回以上していて、PR の説明に「直しの証拠の表」があれば通す | 対象の場所を `backend/`・`frontend/`・`infra/` などに変更。**直しの証拠の表で通す仕組みを追加**（nori の NORI-83 で作る予定だったもの。2026-11-22 にオーナーが承認）。2026-11-30（SC3-48）：前の会話のレビューも数える（最後のコミットの時刻は git から読む）。2026-12-04（SC3-73）：作業場所の下のフォルダ（`backend/` など）で呼んだレビュー・したコミットも、その作業場所のものとして数える。PR の場所は git のいちばん上にそろえる。名前の先頭が同じ別の作業場所・`.claude/worktrees/` の中・`tmp/` の中は数えない。2026-12-06（SC3-66・76）：`/code-review` の引数に対象のブランチ（`origin/main...feature/…` など）があれば、PR のブランチと同じときだけ数え、場所は元のリポジトリの中（作業場所を含む。`tmp/` の中は外す）なら問わない（`cd` と同じ返答で呼んでも数える）。`HEAD`・コミットの番号・ファイルの住所は対象のブランチとみなさない。引数になければ場所で数え、そのあとに同じ場所で `git switch`・`git checkout <ブランチ>` をしていれば数えない |
| guard-merge-head | 道具の前（`gh pr merge`） | PR の最後のコミットが、PR の説明の「### 実施したテスト」の表のコミット（「コミット」の列か、「コミット｜値」の行）のどれとも違えば止める（短い形は前方一致）。節がない PR（文書だけ）は通し、節があるのにコミットがなければ止める。PR の情報を読めなければ止める。同じ呼び出しで push のあとにマージする・`--auto` も止める。1つのコマンドのマージをすべて見て、引用符の中の文字はコマンドとみなさない（`bash -c`・`pwsh -Command`・`iex`・シェルに渡す heredoc の中は見る）。行の続き・`$(gh …)`・住所つきの `gh.exe`・前の区切りの `GH_REPO` も見る。節は見出しのほか太字の「**実施したテスト**」も読む | **新規**（2026-12-08、SC3-77）：12/6 に、実装を push しないまま、設計案の文書だけの PR #106 をマージしたため（表は 2d985d6、PR の最後は 59bcfd1） |
| guard-jira-fields | 道具の前（Jira の作成・編集・遷移） | ポイント・期限・開始日の抜けと、スプリントへ入れる操作を止める | 課題キーと欄の ID を `project.json` から読むように変更。ポイントの欄は SC3 では `customfield_10016`（nori の `customfield_10034` は SC3 にない）。課題を作る道具の入力が `fields` の一覧（`{id か key か name, value}`）に変わったので、一覧も読む（2026-12-08、SC3-80。前の `additional_fields` も読む）。同じ欄を2回書いたら止め、空白だけ・空の配列・空のオブジェクトの値は抜けとみなす。名前「Story Points」はポイントの欄とみなさない（SC3 のポイントの欄の名前は「Story point estimate」）。欄の指定は id・key・name のすべてを、前後の空白を外し小文字にして見る。汎用の書き込み（executeWrite）の一覧の形のスプリントも止める。executeWrite で課題を作る（`name` が `createJiraIssue`）ときも同じ確かめをし、入力の形が読めなければ止める（2026-12-10、SC3-82） |
| guard-done-evidence | 道具の前（Jira の遷移） | 「完了」に移す前に、この会話でその課題に「完了条件」「証拠」の列がある表のコメントを書いたかを確かめる。なければ、または表に「未達」があれば止める。証拠の列に「PR #番号」があり、同じセルにその番号の PR の URL（`https://github.com/…/pull/番号`）がなければ止める（見るのは証拠の列だけ。逆引用符の中の URL はリンクとみなさない） | **新規**（harvest-before-done の代わり。2026-11-22 にオーナーが承認）。2026-11-28（SC3-52）：証拠の PR を文字だけで書き、Jira から開けなかったため、リンクを求める（オーナーが決めた） |
| japanese-reply | 道具の前・応答の終わり | 英語だけの行があれば止める | そのまま |
| plain-terms | 応答の終わり | `plain-terms.json` の用語を説明なしで使ったら止める | そのまま（用語の一覧も引き継ぎ） |
| no-idle-stop | 応答の終わり | 裏で動いている処理も予約もなければ止める。「進められる作業：なし（SC3-xx：理由）」で通す（SC3-60）。答えを求めるオーナーのメッセージが届いた回（answer-first が作業の道具を止める回）も通す（2026-12-10、SC3-83）。ほかの Hook に止められて直す行だけを書いた回は、止められた前の返答と合わせて見る（2026-12-12、SC3-67） | 新しい |
| wait-needs-next | 応答の終わり | 「待つ」と書いて「待つ間に進める課題：」がなければ止める。no-idle-stop が止める入力（裏の処理も予約もないと分かるとき）では見ない | 2026-11-30（SC3-46）：no-idle-stop と重なるので、no-idle-stop が止めない入力だけにした |
| link-paths | 応答の終わり | 最後の返答に、実在するファイルのパスを逆引用符だけで書き、同じ返答にリンクがなければ止める。リンク先がプロジェクトの根から開けない（ない・`..` で外に出る・絶対パス）ときも止める（URL・メール・コードブロックと逆引用符の中は見ない） | **新規**（2026-11-30、SC3-45）：ファイルをクリックできるリンクにする決まりを、2回言わせたため。**変更**（2026-12-10、SC3-84）：開けないリンクを渡したため |
| answer-first | すべての道具の前 | 作業の途中に、答え（表・一覧・説明など）を求めるオーナーのメッセージが届いたら、作業を進める道具を呼ばせず（読むだけの道具は通す）、その回の返答を終えて答えさせる（2026-12-09 に一覧表を求められて作業を続け、3回送らせた。SC3-83）。言葉の一覧で見分けるので、一覧にない言い方は止まらない | 新規 |
| answer-in-final | 応答の終わり | 作業の途中にオーナーのメッセージが届いた回で、最後の返答に「## 途中のメッセージへの答え」がなければ止める（合間の文は、オーナーの画面で折りたたまれて見えないことがあるため。2026-11-25）。届いたメッセージ1件ごとに、頭の言葉を引いた答えの行があるか、合間に書いたリンクを最後の返答に書き直したかも見る（SC3-78） | 新規 |
| save-agent-report | サブエージェントの終わり | 報告の全文を `.claude/agent-reports/` に保存する | そのまま |
| format-and-lint | 道具の後（編集） | Python は ruff、画面は Prettier・ESLint、Terraform は `terraform fmt` | このプロジェクト向けに書き直し |
| main-checkout-stale | 会話の始めと、道具の後（Bash・PowerShell） | 元の場所（Hook が動く場所）が origin/main より古い版を取り出していたら、Claude に知らせる（止めない） | **新規**（2026-12-10、SC3-82）：12/9 にテストのため元の場所で古い版を取り出し、Hook も古くなって、マージ済みの直しが効かなかったため |

引き継がなかったもの：`approval-jira`・`harvest-before-done`（ゲームのルールとテストの一覧の「刈り取り」の表を読む。このプロジェクトにはその表がない）。harvest-before-done が防いでいた失敗（完了条件を読み直さずに完了にする）は、新しい `guard-done-evidence` で防ぐ。

2026-11-30（SC3-46）に外したもの：Hook `guard-cite-sources`（最後の直しのあとの10回のうち、正しく止めたのは1回）・`japanese-reminder`（差し込んでいても `japanese-reply` は 11/22〜11/30 に17回止まった。差し込む前との比較はしていない。スプリント4のふりかえり（12/3）で数え、1日あたりの回数が 17回÷9日より増えていたら戻す）、スキル `/commit`（決まりは CLAUDE.md「コミットの決まり」へ）・`/review`・`/explain`・`/qcd`。理由は `docs/retro/rule-review-2026-11-30.md`。

テスト：`node --test tests/hooks/`（Node の標準のテスト機能。追加の依存なし）

## 権限（`.claude/settings.json` の permissions）

- **deny**（実行させない）：秘密のファイルの読み取り、force push・main への直接の push、リポジトリの公開範囲の変更・削除、**IAM ユーザー・アクセスキーの作成、アカウント・請求の操作、`terraform state rm`**、Jira の削除系
- **ask**（毎回オーナーの確認）：**`terraform apply`・`destroy`・`import`、`aws * create/delete/terminate/put/modify/update`、S3 への書き込み・削除、DB のデータを消す操作（`docker compose down -v`・`alembic downgrade`）**、ファイルの削除、履歴の書き換え、`gh repo create`、`winget install`
- **allow**（確認なし）：git の読み取り、Hook のテスト、pytest・ruff、`docker compose ps/logs`、`terraform fmt/validate/plan`、`aws sts get-caller-identity`

## スキル（`.claude/skills/`）

| スキル | 使うとき | 引き継ぎ |
| --- | --- | --- |
| `/start-day` | 1日の始め | 引き継ぎ＋Day 番号・AWS の日の手順。2026-11-30（SC3-46）：`/whats-new` の手順を含める |
| `/end-day` | 1日の終わり | 引き継ぎ＋実際の作業時間・AWS の後片付け |
| `/story` | ストーリー1つを進める（Plan → 承認 → テストを先に → 実装 → 確かめてコミット） | **新規**（計画書 第6章） |
| `/aws-session` | AWS を使う日の始め・終わり・月次 | **新規**（計画書 第5章） |
| `/design-decisions` | 各スプリントの最終日 | **新規**（計画書 第6章・第8章） |
| `/sec-check` | セキュリティの全体確認 | データ分離・AWS を追加。2026-11-30（SC3-46）：Claude から呼べるようにした |
| `/retro` | スプリントのふりかえり | 計画書 第7章の形に |
| `/away` | オーナーの離席中 | AWS を動かしたままにしない決まりを追加 |
| `/whats-new` | Claude Code の新機能（`/start-day` の中でも行う） | ほぼそのまま。2026-11-30（SC3-46）：3つに合わせず最大3つに |

引き継がなかったもの：`/blender-start`・`/game-rule`（ゲーム専用）。

## サブエージェント（`.claude/agents/`、どれも読むだけ）

| 名前 | 見るもの | 引き継ぎ |
| --- | --- | --- |
| security-reviewer | 会社ごとのデータ分離・認可・認証・状態の変更・秘密情報 | privacy-reviewer を作り直し |
| aws-cost-reviewer | Terraform の費用と公開範囲 | **新規**（kids-ui-reviewer の代わり） |
| test-plan-reviewer | 仕様（`docs/spec.md`）とテストの一覧・テストのコードの突き合わせ | 突き合わせる先をゲームのルールから仕様に。2026-11-30（SC3-46）：Sonnet で動かす（次の1回で指摘の質を比べる） |
