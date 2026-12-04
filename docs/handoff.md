# 引き継ぎ

最終更新：2026-12-04 09:25（5時間の使用量が 94% になったため、作業を区切った）

## いまの状態

- スプリント5（12/4 07:08〜12/6 23:00）。ゴール「AWS 従来型が完成し、DynamoDB のキー設計ができる」。今日は Day 13（SC3-19・SC3-71）の途中
- **マージ済み（12/4）**：[PR #90](https://github.com/Hayato-F110/ecu-sec-3tier/pull/90)（SC3-73。Jira も完了）、[PR #91](https://github.com/Hayato-F110/ecu-sec-3tier/pull/91)（SC3-19 PR 1：`/api/health`・DB の TLS・API の説明の画面を消す設定）、[PR #92](https://github.com/Hayato-F110/ecu-sec-3tier/pull/92)（守りの決まり7の例外）
- **SC3-19 PR 2・SC3-71**：[PR #93](https://github.com/Hayato-F110/ecu-sec-3tier/pull/93)（`feature/SC3-19-infra`、`.claude/worktrees/SC3-19`。空の tfstate があるのはこの作業場所）。レビュー2回済み、CI は全部緑。最後のレビューのあとに直したので、**マージはオーナーが決める**（AWS で M1〜M5 を確かめてから聞く）
- **SC3-72**：`feature/SC3-72-copy-tfstate`（`.claude/worktrees/SC3-72`、push 済み）。実装・テスト（Hook 143 件）・守りを外す確かめ（9 通り中 8 通り落ちた。結果は `tmp/aws-1204/mut-sc3-72-1204.txt`）は済み。残り：`/code-review`（Hook なので2回まで）→ CI の Hook の下限を 143 に → 全体の検査 → PR
- **SC3-27**：`feature/SC3-27-db-roles`（`.claude/worktrees/SC3-27`）。12/3 の引き継ぎのまま（main の取り込みから。`.env` に2行を足すオーナーの作業が要る）
- SC3-17：C（CSV・絞り込み・XSS）が残り、開いたまま。SC3-37 は M4（AWS で `/docs` が出ないこと）で閉じる

## 次にやること

1. `/aws-session 開始`：残りのクレジットの確認（オーナー）→ IP は Claude が `curl -s https://checkip.amazonaws.com` で確かめる（ファイル・コミット・PR に書かない）→ `.claude/worktrees/SC3-19` で plan（`-var allowed_cidr=<IP>/32 -var app_repository=https://github.com/Hayato-F110/ecu-sec-3tier.git -var app_git_ref=37a59c1…`（main の PR #91 のマージのコミット。完全な40文字は `git rev-parse 37a59c1` で））→ 費用の表（1時間あたり約 $0.09 と EBS 30GB）→ オーナーの承認 → apply → M1〜M5 → CloudShell の VPC 環境を消す → destroy → 請求の確認
2. PR #93 のマージをオーナーに聞く。マージしたら [docs/test-plans/SC3-19.md](test-plans/SC3-19.md) に PR 2 の決定（EBS 30GB、CPU クレジット standard、`key_name`・`replace_triggered_by` をファイルの検査に移した、残るリスク：Docker のコンテナの設定に秘密の値が残る・中継のヘッダーを信じる範囲がサブネット全体）を書き足す
3. SC3-72 の PR（上）
4. Day 14（SC3-20：S3 ＋ CloudFront）。スプリントの範囲が多いので、SC3-36・54・62・63・67・70 を削る案をオーナーに出す（範囲の変更はオーナーの承認が要る）

## オーナーにお願いすること

- AWS の請求とクレジットの確認（`/aws-session` の始め）
- apply の承認、PR #93 のマージの判断
- SC3-27：`.env` に2行を足す（`POSTGRES_APP_USER`・`POSTGRES_APP_PASSWORD`）

## つまずき防止のメモ

- **`ci.yml` を変える PR を gh でマージできない**（workflow の権限がない）ときは、ブランチを分けたあとに main も `ci.yml` を変えている。main をブランチに取り込んで git で push すれば、権限を広げずにマージできる（12/4 の PR #91）
- **lock file は Linux と Windows の両方のハッシュを持つ**。プロバイダを変えたら `terraform providers lock -platform=linux_amd64 -platform=windows_amd64`（`tests/infra` が確かめる）
- **Windows で `-filter` を付けた `terraform test` は、0 件で通ってしまう**。付けない
- Terraform は winget で入れたので Git Bash の検索パスにない。PowerShell から `C:\Users\hayat\AppData\Local\Microsoft\WinGet\Packages\Hashicorp.Terraform_Microsoft.Winget.Source_8wekyb3d8bbwe\terraform.exe` で呼ぶ
- **止めた pytest が動き続けることがある**（12/4 にも起きた）。止めたら `Get-CimInstance Win32_Process` で残りを確かめてから流し直す。DB を使うテストを2つ同時に流さない
- `python3` は Windows ではストアの入口。`uv run python` を使う
- コマンド・コミットのメッセージに状態ファイル・`.env` の文字があると、Hook `protect-secrets` が止める。文書の追記は編集の道具で
- `infra` を `tmp` に写さない。確かめ用の写しは、写すファイルを名前で選ぶ
- 画面のテスト（Vitest）は、ドライブ名が小文字の `c:` だと全部落ちる。PowerShell で `Set-Location 'C:\…\frontend'` してから流す
- 守りを外す確かめの道具は `read_bytes`・`write_bytes` で書き換える（`write_text` は Windows で改行が CRLF になる）
- ruff は `backend/` から CLAUDE.md の形で流す
- `cd` は単独で呼ぶ。全体の検査は push の直前に1回。検査の出力は `tmp/` のファイルに書いてから読む
- `/code-review` の結果は、受け取ったらすぐ `tmp/review-SC3-xx-<回>-MMDD.md` に保存する
- GitHub はマージのときにリモートのブランチを消す。`git push origin --delete` の「remote ref does not exist」は失敗ではない
- Jira の遷移は `transitionId`（31 完了・21 進行中）。開始日（customfield_10015）は遷移と別に `editJiraIssue` で
- Docker Desktop が起動していないと、API のテストは DB に接続できず全部止まる
