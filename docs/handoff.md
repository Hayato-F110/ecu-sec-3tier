# 引き継ぎ

最終更新：2026-12-03 17:45（5時間の使用量が 91% になったため、作業を区切った）

## いまの状態

- スプリント4（11/30 17:43〜12/3 23:00）。ゴール「管理機能と CI が完成。AWS 上に RDS ができる」。範囲とゴールは変えない（12/2 にオーナーが決めた）
- **完了**：SC3-16（② [PR #81](https://github.com/Hayato-F110/ecu-sec-3tier/pull/81)・③ [PR #84](https://github.com/Hayato-F110/ecu-sec-3tier/pull/84)）、SC3-18（[PR #85](https://github.com/Hayato-F110/ecu-sec-3tier/pull/85)。AWS 上に RDS を作り、接続を確かめ、destroy して残りがないことを確かめた）
- **SC3-17 B と SC3-57（版の差分・前の版のコメント）**：`feature/SC3-17-diff`（`.claude/worktrees/SC3-17b`）。実装・レビュー2回（2回目は細かい指摘3件で、直さない）・守りを外す確かめ（6通り、すべて落ちた）・全体の検査（API 1292件）は済み。[PR #87](https://github.com/Hayato-F110/ecu-sec-3tier/pull/87) はオーナーが作った（Hook `review-before-pr` が、作業場所の下の `backend` で呼んだレビューを数えずに止めたため。SC3-73）。CI が緑ならマージしてよい（最後のレビューのあとにコードの直しはない）→ PR の説明に CI の URL を足す → SC3-57 を完了条件の表で閉じる。SC3-17 は C（CSV・絞り込み・XSS）が残るので開いたまま
- **SC3-27（API 用の DB ユーザー）**：`feature/SC3-27-db-roles`（push 済み、PR はまだ、`.claude/worktrees/SC3-27`）。残り：main を取り込み、マスタ・監査ログの表の権限を確かめる（`db_roles.GRANTS`）→ CI の件数 → 守りを外す確かめ（`tmp/mut-27-1202.py`）→ 全体の検査 → レビュー2回 → PR。**オーナーの作業**（下）が要る
- **SC3-17 C**：設計案は承認済み、未着手
- SC3-71（Day 13 への申し送り：Terraform のテストを CI に載せる、検査を強める）：12/3 に作り、オーナーがスプリント5に入れた。SC3-19（Day 13）と一緒に進める
- SC3-72（tfstate を写すコマンドを Hook で止める）・SC3-73（上の Hook の誤り）：12/3 に作り、オーナーがスプリント5に入れた
- SC3-53：PR #77 をマージ済み。Jira はまだ「進行中」。完了条件の表を書いて閉じる
- AWS の請求：12/3 の終わりにオーナーが読んだ値は、使用金額 $2.38、クレジットの残り $157.62（増えた $20 は RDS を試したときのクレジットと思われる）。**12/4 にオーナーがもう一度確かめる**

## 確かめ用の使い捨て DB

`tmp/testdb.sh up <番号>`・`run <番号> <コマンド>`（`MSYS_NO_PATHCONV=1` を付ける）。1番と2番が動いている。**止めたら、処理の一覧で pytest が残っていないか確かめる**（PowerShell の `Get-CimInstance Win32_Process`）

## 次にやること

1. SC3-17 B の PR（上）
2. スプリント4の `/design-decisions`・`/retro` は 12/3 に書いた（[docs/retro/sprint-4.md](retro/sprint-4.md)）。残り：ふりかえりのオーナーの承認、`tmp/` の片付け（残す物・消す物の一覧を見せて承認をもらう）。スプリント5の計画では、終わらなかった SC3-17・SC3-27・SC3-57 の扱いを先に決める（ふりかえり T3）
3. 片付け（`git worktree remove`、`--force` なし）：SC3-16-tmp・SC3-16h・SC3-17・SC3-58・SC3-68、マージ後の SC3-17b。**SC3-18 は消さない**（空の tfstate があり、Day 13 で使う）
4. SC3-27 → SC3-17 C

## オーナーにお願いすること

- SC3-27：`.env` に2行を足す（`POSTGRES_APP_USER`・`POSTGRES_APP_PASSWORD`）。API 用の名前は、今の `POSTGRES_USER` と違う名前にする（同じ名前なら `db_roles` が止める）。手順は PR で渡す
- SC3-58：CI の結果をリリースに付ける承認
- 12/4：AWS の請求とクレジットをもう一度確かめる

## 申し送り

- `frontend/src/api.ts` の先頭の注記（「Day 7 以降に自動生成を見直す」）は古い。SC3-47 で直す
- 承認・差し戻し・確認のロックは、外しても落ちるテストがない（SC3-55）
- ② の残るリスク：登録の本文に受け取る段階の長さの上限がない
- Terraform は winget で入れたので Git Bash の検索パスにない。PowerShell から `C:\Users\hayat\AppData\Local\Microsoft\WinGet\Packages\Hashicorp.Terraform_Microsoft.Winget.Source_8wekyb3d8bbwe\terraform.exe` で呼ぶ

## つまずき防止のメモ

- **画面のテスト（Vitest）は、作業フォルダのドライブ名が小文字の `c:` だと全部落ちる**（「failed to find the current suite」）。PowerShell で `Set-Location 'C:\…\frontend'` してから流す。新しい作業場所では先に `npm ci`
- **`infra` を `tmp` に写さない**（tfstate も写る。12/3 に起きた）。確かめ用の写しは、写すファイルを名前で選ぶ
- 守りを外す確かめの道具は `read_bytes`・`write_bytes` で書き換える（`write_text` は Windows で改行が CRLF になる）
- ruff は `backend/` から CLAUDE.md の形（`uv run ruff check . ../tools ../tests/ci ../tests/docs`）で流す（ほかの組み合わせでは除外の設定が効かない）
- 書式を整える Hook は、編集の時点で使っていない import を消す。import は使う行を書いたあとに足す
- `cd` は単独で呼び、ほかのコマンドと並べて呼ばない（作業フォルダを取り違える）
- **全体の検査は push の直前に1回**。流している間はその作業場所のファイルを変えない（`/story`）
- **`/code-review` の結果は、受け取ったらすぐ `tmp/review-SC3-xx-<回>-MMDD.md` に保存する**
- 同時の操作のテストを含む確かめと、ほかの重いテストを同時に流さない
- コマンドや追記の文に `.env` の文字があると、Hook `protect-secrets` が止める（文書の追記は編集の道具で）
- worktree には `.env` がないので、API のテストは `tmp/testdb.sh run <番号>` で使い捨ての DB に流す
- GitHub はマージのときにリモートのブランチを消す。`git push origin --delete` の「remote ref does not exist」は失敗ではない
- Jira の遷移は `transitionId`（31 完了・21 進行中）。開始日（customfield_10015）は遷移と別に `editJiraIssue` で
- Docker Desktop が起動していないと、テストは DB に接続できず全部止まる
- 検査の出力はパイプにつながず、`tmp/` のファイルに書いてから読む
- Git Bash で `origin/main:パス` を使うときは `MSYS_NO_PATHCONV=1`
- 前の会話で `/code-review` を済ませた PR も、Hook `review-before-pr` が数える（SC3-48）
