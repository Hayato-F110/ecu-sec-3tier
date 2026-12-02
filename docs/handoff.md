# 引き継ぎ

最終更新：2026-12-02 18:20（オーナーの指示で、キリのよいところで `/end-day` を行った）

## いまの状態

- スプリント4（11/30 17:43〜12/3 23:00）。ゴール「管理機能と CI が完成。AWS 上に RDS ができる」。**範囲とゴールは変えない**（12/2 にオーナーが決めた。終わらなかった分はふりかえりで扱う）
- **作業の順番**（12/2 にオーナーが変えた）：SC3-16 ②③ → SC3-27 → SC3-18 → SC3-17 B・C と SC3-57
- **SC3-16 ②（マスタ管理）**：`feature/SC3-16-master`（`4e37c4d`、**push していない**、`.claude/worktrees/SC3-16m`）。全体の検査は全部通過（API 1205・画面 223 など。記録は `tmp/full16m-3-1202/`・`tmp/api16m-4-1202/`）。守りを外す確かめ（API 16件、`tmp/mut-master-api-1202.py`）の結果は `tmp/mut-master-api-result-1202.txt`。PR の説明は `tmp/pr-16-2-final-b-1202.md`（守りを外す確かめの結果の行を埋める）。**最後のレビューのあとに 4e37c4d（CI の件数）があるので、マージはオーナーが決める**
- **SC3-16 ③（監査ログ）**：`feature/SC3-16-audit`（push していない、`.claude/worktrees/SC3-16a`）。② のマージのあと main を取り込み → CI の件数 → 全体の検査 → レビュー2回 → PR
- **SC3-27（API 用の DB ユーザー）**：`feature/SC3-27-db-roles`（push 済み、PR はまだ、`.claude/worktrees/SC3-27`）。関係するテストは通過。残り：② ③ のマージのあと main を取り込み、マスタ・監査ログの表の権限を確かめる（`db_roles.GRANTS`）→ CI の件数 → 守りを外す確かめ（`tmp/mut-27-1202.py`）→ 全体の検査 → レビュー2回 → PR。**オーナーの作業**（下）が要る
- SC3-53：PR #77 をマージ済み。Jira はまだ「進行中」。完了条件の表を書いて閉じる
- SC3-70（CI の件数を書く道具）：スプリント5

## 確かめ用の使い捨て DB

`tmp/testdb.sh up <番号>`・`run <番号> <コマンド>`（`MSYS_NO_PATHCONV=1` を付ける）。1番と2番が動いている。**止めたら、処理の一覧で pytest が残っていないか確かめる**（PowerShell の `Get-CimInstance Win32_Process`）

## 次にやること

1. ② の守りを外す確かめの結果を PR の説明に入れ、push → PR → CI → オーナーにマージを聞く（PR の番号を書いて、直しの証拠の表つきで）
2. SC3-53 を閉じる（完了条件の表）
3. ② のマージ後：③ → SC3-16 を閉じる → SC3-27 → SC3-18（PostgreSQL の版を決めてから。`/aws-session 開始`）→ SC3-17 B・C と SC3-57
4. 12/3 の終わり：`/design-decisions`・`/retro`（見積もりと実際の差、1件の PR の時間、止めた処理が残った件）・`/end-day`
5. 片付け：マージ済みの worktree とブランチ（SC3-53・SC3-16 の元の場所など）。`tmp/` の片付けは `/retro` で承認をもらう

## オーナーにお願いすること

- PR（②）のマージの決定（PR を出したら、番号を書いて聞く）
- SC3-27：`.env` に2行を足す（`POSTGRES_APP_USER`・`POSTGRES_APP_PASSWORD`）。**API 用の名前は、今の `POSTGRES_USER` と違う名前にする**（古い見本の持ち主の名前は `ecu_sec_app` なので、そのときは `ecu_sec_api` など）。同じ名前なら `db_roles` が止める。手順は PR で渡す
- SC3-58：CI の結果をリリースに付ける承認
- SC3-18：AWS の画面の作業（手順はこれから）

## 申し送り

- `frontend/src/api.ts` の先頭の注記（「Day 7 以降に自動生成を見直す」）は古い。SC3-47 で直す
- 承認・差し戻し・確認のロックは、外しても落ちるテストがない（SC3-55）
- ② の残るリスク：重複の比べ方（`lower()`）は DB の言語の設定に頼る（RDS で確かめる、SC3-18）。登録の本文に受け取る段階の長さの上限がない。守りの決まり7のマスタへの当てはめ方をオーナーに確かめてもらう

## つまずき防止のメモ

- **画面のテスト（Vitest）は、作業フォルダのドライブ名が小文字の `c:` だと全部落ちる**（「failed to find the current suite」）。PowerShell で `Set-Location 'C:\…\frontend'` してから流す
- **全体の検査は push の直前に1回**。流している間はその作業場所のファイルを変えない（`/story`）
- **`/code-review` の結果は、受け取ったらすぐ `tmp/review-SC3-xx-<回>-MMDD.md` に保存する**
- 同時の操作のテストを含む確かめ（守りを外す確かめなど）と、ほかの重いテストを同時に流さない（PC が重いと結果に響く）
- コマンドや追記の文に `.env` の文字があると、Hook `protect-secrets` が止める（文書の追記は編集の道具で）
- worktree には `.env` がないので、API のテストは `tmp/testdb.sh run <番号>` で使い捨ての DB に流す
- GitHub はマージのときにリモートのブランチを消す。`git push origin --delete` の「remote ref does not exist」は失敗ではない
- Jira の遷移は `transitionId`（31 完了・21 進行中）。開始日（customfield_10015）は遷移と別に `editJiraIssue` で
- Docker Desktop が起動していないと、テストは DB に接続できず全部止まる
- 検査の出力はパイプにつながず、`tmp/` のファイルに書いてから読む
- Git Bash で `origin/main:パス` を使うときは `MSYS_NO_PATHCONV=1`
- 元の場所のコードを書き換える確かめ（`tmp/mut-*.py`）の間は、その作業場所で git の切り替えをしない
- 前の会話で `/code-review` を済ませた PR も、Hook `review-before-pr` が数える（SC3-48）
