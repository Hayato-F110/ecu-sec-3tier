# 引き継ぎ

最終更新：2026-11-30 19:52（使用量 95% で止めた。1日の終わり）

## いまの状態

- スプリント4（11/30 17:43〜12/3 23:00）。完了：SC3-46・50・48・64・45（PR #63〜#65）。SC3-43・44・61 は作らずに閉じた
- 作業中：SC3-16 の PR ①（ユーザー管理とパスワード。ブランチ `feature/SC3-16-users`）。実装・文書をコミット済み（`543dd58`、push はまだ）。PR はまだ。このブランチの `docs/handoff.md` は main の版に合わせる（食い違ったら main を正とする）
  - 赤：実装の前に 976件中216件。security-reviewer の指摘の直しの前に5件（`tmp/t16-red2.txt`）
  - 緑：直しの前の版で API 978件、画面 190件。直しのあとは関係する174件（全体は流していない）
  - 3層で完了条件を確かめた（`tmp/live16.py`。A 社の管理者は自社の3人だけ、B 社の管理者は 404 で存在しない番号と同じ、無効化で 401）
  - security-reviewer：4件とも直した（NFC の前の長さの上限・エラーの文の値・待つ間の無効化・移行の申請の記録）。「1人で全社が止まる」は、8万文字で 0.003秒だったので当たらない
- 設計案とテストの一覧の案（`tmp/`。オーナーの承認待ち。test-plan-reviewer に見せた）：SC3-16 ②③ `plan-SC3-16-23.md`（指摘を反映済み）、SC3-17・57・58 `plan-SC3-17-57-58.md`、SC3-27・40・53 `plan-SC3-27.md`・`plan-SC3-40.md`・`plan-SC3-53.md`（この4つは下の指摘を反映していない）。Jira は進行中・開始日 11/30
  - 反映する指摘：SC3-17（メーカーに根拠の文を見せるかを決める、CSV の絞り込みを画面と API の2か所にしない、既読の API に版が要る、checkout の `fetch-depth`、YAML の読み方）。SC3-27（DB のユーザーはクラスタ全体で共有なのでテスト用の別名にする、`api` の準備は持ち主の接続、`Settings` を作るテストが落ちる、`--set-passwords` の手順、`env.example` の名前）。SC3-40（docker がないときだけ飛ばし、設定が読めないときは手元でも落とす、`UVICORN_FORWARDED_ALLOW_IPS`）。SC3-53（画面の文は3通り、落ちる既存のテストの一覧、差し戻せる条件と `can_reject` の一致）

## 次にやること（12/1。Day 10 の続き）

1. SC3-16 ①（main は取り込み済み：`6c16ee3`）：API の全体のテスト（約8分）→ 壊す確かめ `node tmp/mut16.mjs`（52通り）と `node tmp/mut16f.mjs`（画面22通り。流している間は元の場所で git の切り替え・ほかの pytest・レビューをしない）→ 落ちなかったものにテストを足す → `/code-review`（2回まで）→ PR → オーナーがマージを決める
2. 上の案に指摘を反映してから、まとめてオーナーに承認をお願いする
3. SC3-53 → SC3-16 ②③（期限 12/2。E〜J は 11/30 にオーナーがおすすめどおりに決めた：登録はサプライヤだけ・索引で重複を判定・変更と取り消しは作らない・**助言ロックは採らない**・SC3-53 を先・監査ログは番号の順。PR ②の前に、`tmp/plan-SC3-16-23.md` を `docs/test-plans/SC3-16.md` に決定つきで足す）→ SC3-17・57・58・40（12/3）→ SC3-27 → SC3-18（12/3）。SC3-66 はスプリント5の最初
4. スプリント4のふりかえり（12/3）：japanese-reply の回数、test-plan-reviewer（Sonnet）の質（SC3-46 の D4）、残りのポイント

## オーナーにお願いすること

- SC3-17 などの案で決めること K〜O（指摘を反映してから出す）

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
