# 引き継ぎ

最終更新：2026-11-30 17:08

## いまの状態

- スプリント3（11/26〜11/30 23:00）の14件・28ポイントがすべて完了。作業中のコードのブランチはない
- 11/30 に完了：SC3-30（[PR #59](https://github.com/Hayato-F110/ecu-sec-3tier/pull/59)）。main の `backend/`・`frontend/` は、テストした版 `7071d09` と同じ中身（API 752件・画面161件）
- 設計判断（スプリント3、12件）は `docs/design-decisions.md`、ふりかえりは `docs/retro/sprint-3.md`

## 次にやること

1. スプリント3の完了とスプリント4の開始は、オーナーが Jira の画面で行う
2. スプリント4の最初は SC3-16（Day 10。ユーザー管理・マスタ管理・監査ログ。期限 12/1）。`/story` の設計案から。パスワードのポリシーは SC3-16 の説明にある。SC3-36（ログインの回数の制限）は SC3-16 と同じ画面・API に関わるので、順番を設計案で決める
3. SC3-27（API 用の DB ユーザーを分ける）は、RDS（SC3-18）の前に終える
4. SC3-57（前の版のコメント）は、SC3-17（版の差分）と一緒に作る。SC3-58 は CI（SC3-17）と同時に始める

## オーナーにお願いすること

- スプリント4の絞り込みの判断（`docs/retro/sprint-3.md` の「決めてほしいこと」）
- スプリント3を完了し、スプリント4を開始する（Jira の画面）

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
