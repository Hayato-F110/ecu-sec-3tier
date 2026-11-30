# 引き継ぎ

最終更新：2026-11-30 18:14

## いまの状態

- スプリント4（11/30 17:43〜12/3 23:00）。31ポイントで始め、SC3-46 の決定で27ポイントになる見込み（SC3-43・44・50・61 を作らず閉じる）。空いた4ポイントには課題を足さない
- SC3-46：[PR #63](https://github.com/Hayato-F110/ecu-sec-3tier/pull/63) をマージ済み。続き（`/start-day` に `/whats-new` を含める）は `feature/SC3-46-whats-new`
- 作業中：SC3-48・64・45（設計案は承認済み。1つのブランチ・1つの PR。SC3-64 は `cd` と `git` の組も止める）
- エピック：フェーズ0・1は完了。改善のエピック SC3-65 を作り、フェーズの Day が終わる日より後の18件を移した

## 次にやること

1. SC3-43・44・50・61 を理由を書いて閉じる
2. SC3-48・64・45（作る Hook の課題）
3. SC3-16（期限 12/2）→ SC3-17・57・58・40・53（12/3）→ SC3-27 → SC3-18（12/3）
4. 次にテストの一覧を作るとき、test-plan-reviewer（Sonnet）の指摘の質を、Opus のときの報告と比べる（SC3-46 の D4）
5. スプリント4のふりかえり（12/3）：japanese-reply の回数を数える（`japanese-reminder` を戻すか）、残りのポイントを数え直す

## オーナーにお願いすること

- なし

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
- 前の会話で `/code-review` を済ませた PR は、Hook `review-before-pr` が止める（SC3-48）。レビューした会話の中で PR まで出す。出せなければ、オーナーに `gh pr create` を頼む（PR #33・#59）
- 判断を外す確かめ（`tmp/mut-sprint3.mjs`）のように元の場所のコードを書き換える処理の間は、元の場所で git の切り替えをしない
