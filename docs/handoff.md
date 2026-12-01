# 引き継ぎ

最終更新：2026-12-01 18:50（5時間の使用量 94% で止めた。`/end-day` はまだ：devlog の本文と作業時間を書く）

## いまの状態

- スプリント4（11/30 17:43〜12/3 23:00）。今日の完了：SC3-40・SC3-68。マージ：[PR #68](https://github.com/Hayato-F110/ecu-sec-3tier/pull/68)（CI）・#69〜#72・[PR #73](https://github.com/Hayato-F110/ecu-sec-3tier/pull/73)（SC3-58 の論証の文書。リリースへの添付は**オーナーの承認待ち**なので SC3-58 はまだ完了にしない）
- **SC3-16 ①**：[PR #74](https://github.com/Hayato-F110/ecu-sec-3tier/pull/74)（`feature/SC3-16-users`、元の作業場所）。レビュー2回で終了、直しの証拠の表あり。**最後のレビューのあとに直したので、マージはオーナーが決める**（まだ聞いていない）。CI の結果を PR の `@@CI@@` に書く（説明のファイル `tmp/pr-16-1.md`）
- **SC3-53**：`feature/SC3-53-reject`（`b718fdf`、push 済み、`.claude/worktrees/SC3-53`）。赤51件→緑294件、API 10通り・画面5通りを外して全部落ちた（`tmp/run53-1201.txt`・`tmp/mut53w.mjs`）。① の後の版ではないので、① のマージのあと main を取り込む（`own_work` と ① の文「保存・申請した人」・`record_editor`、画面の文が食い違う）→ CI の件数を上げる → レビュー → PR
- **SC3-16 ②（マスタ管理）**：`feature/SC3-16-master`（`f55d998`、push 済み、`.claude/worktrees/SC3-16m`）。API のテストと実装を書いた途中。**テストは1回も流していない。実装を赤より先に書いた**ので、`tmp/red16m.mjs` で実装を外した赤を見る（途中で止めると `app` の4ファイルが外れたまま残る。戻すのは `tmp/restore16m.py` と移行の `.off`）。M8 のテストは SC3-53 の `can_reject` を使う。画面・文書（`docs/test-plans/SC3-16.md` に ②③ と決定 E〜J）はまだ
- 決定 O（SHA 固定の必須、main に `ci-ok` の必須）：オーナーが設定し、効いていることを確かめた。**文書だけの PR も CI の緑を待つ**

## 確かめ用の使い捨て DB

`tmp/testdb.sh up <番号>`・`run <番号> <コマンド>`（`MSYS_NO_PATHCONV=1` を付ける）。並べて流せる。18:50 に全部止めた。`test_api_users` など全体は手元で約9分、CI では約3分

## 次にやること

1. PR #74 の CI を見て、オーナーにマージを聞く → SC3-53 → SC3-16 ②③（期限 12/2）
2. SC3-17 B（差分・SC3-57）→ C（CSV・XSS）→ SC3-27 → SC3-18（PostgreSQL の版を決めてから）
3. 12/2 の終わりに SC3-16 が閉じていなければ、版の差分表示を外すかを相談。12/3 はふりかえり（japanese-reply の回数、test-plan-reviewer の質、残りのポイント、`tmp/` の片付け）
4. 片付け：マージ済みの worktree（SC3-17・SC3-16-tmp・SC3-68・SC3-58）とブランチ、手元の main の `git pull --ff-only`
5. `aws-mcp` の道具の一覧が読めない（12/3 までに確かめる）
6. 出力の乱れ（「では。」の行が並ぶ）：要約のあと再発していない。また起きたら記録する

## オーナーにお願いすること

- PR #74 のマージの決定（CI が緑になってから、証拠の表つきで聞く）
- SC3-58：CI の結果をリリースに付ける承認
- SC3-27 の環境変数2行、SC3-18 の AWS の画面の作業（手順はこれから）

## 申し送り

- `frontend/src/api.ts` の先頭の注記（「Day 7 以降に自動生成を見直す」）は古い。SC3-30 で別の方法に決めた。SC3-47 で直す
- 承認・差し戻し・確認のロックは、外しても落ちるテストがない（SC3-55）
- 残るリスク（SC3-30）：ログインと書き込みの応答の見本は手書き、マトリクスの見本の未読は0件

## つまずき防止のメモ

- **画面のテスト（Vitest）は、作業フォルダのドライブ名が小文字の `c:` だと全部落ちる**（「Vitest failed to find the current suite」）。Bash では `cd /c/...` してから流す。11/27 も、作業場所が `c:\` に変わった直後に起きた。11/28 には、`C:` でもバックグラウンドで流したときに1回だけ同じエラーが出た（前で流し直すと通った。原因は分からない）
- `python` は `backend/.venv` を指す。python-pptx などはシステムの Python 3.14 に入っている
- worktree には `.env` がないので、API のテストは元の作業場所で `git checkout --detach <ブランチ>` して流す
- GitHub はマージのときにリモートのブランチを消す。`git push origin --delete` の「remote ref does not exist」は失敗ではない
- Jira の遷移は `transitionId`（31 完了・21 進行中）。開始日（customfield_10015）は遷移と別に `editJiraIssue` で
- Docker Desktop が起動していないと、テストは DB に接続できず全部止まる（`$env:LOCALAPPDATA\Programs\DockerDesktop\Docker Desktop.exe`）
- compose のネットワークを変えたら `docker compose down`（`-v` なし）→ `up -d`。起動直後は数秒待つ（`tmp/recreate-and-test.sh`）
- nginx は 127.0.0.1・localhost の Host にだけ応答する（SC3-29）
- 検査の出力はパイプにつながず、`tmp/` のファイルに書いてから読む（Hook が止める）
- Git Bash で `origin/main:パス` を使うときは `MSYS_NO_PATHCONV=1`
- `node -e` に正規表現のバックスラッシュを書くと Hook が止める。スクリプトは `tmp/` のファイルに
- コマンドの中に `.env` の文字があると、Hook `protect-secrets` が止める
- `tests/web/nginx.test.mjs` に `prettier --write` をかけない
- FastAPI 0.165 の API の一覧は `tests/test_auth.py` の `api_routes` でたどる
- 作業時間：前回の `/end-day` のコミットの時刻から `node tmp/worktime-since.mjs <時刻> < /dev/null`
- Starlette の公式サイトが引けないときは `backend/.venv/Lib/site-packages/starlette/` のソースで確かめる
- 前の会話で `/code-review` を済ませた PR も、Hook `review-before-pr` が数える（SC3-48。同じ場所・同じブランチ・最後のコミットのあと）
- 判断を外す確かめ（`tmp/mut-sprint3.mjs`）のように元の場所のコードを書き換える処理の間は、元の場所で git の切り替えをしない
