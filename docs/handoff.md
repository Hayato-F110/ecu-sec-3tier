# 引き継ぎ

最終更新：2026-11-29 18:30ごろ（5時間の使用量 95% のため、SC3-30 の途中で止めた。**`/end-day` はまだ**：11/29 の devlog・作業時間の記録が残っている）

## SC3-30 の作業中のこと（最初に読む）

- ブランチ `feature/SC3-30-api-fixtures`（リモートにもある。赤の版 `eb81b42`）、作業場所 `.claude/worktrees/api-fixtures`。設計は (b)：API のテストが実際の応答を `frontend/src/fixtures/` に書き出し、画面のテストの見本に使う（11/29 にオーナーが決めた）
- `/code-review` は1回済み（上限。テストと見本だけの変更）。指摘10件のうち9件を直し、1件（見本の種類）は一部だけ直す。ログインと書き込みの応答の見本は残るリスクに書く
- 完了条件は `789c22d` で確かめた（`tmp/done30.log`）：版のない ECU の entries を空にすると API 1件、見本を書き直すと画面1件が落ちる。戻すと API 733件・画面107件
- 次にやること：
  1. `tmp/export30.log` を読む（止める前に裏で流した。赤 → 見本の書き出し → 作業場所へ写す → 元の場所を戻す）。最後に「元の場所の変更 なし」と「見本」が出ていること、元の場所が main で変更なしのことを確かめる。出ていなければログを全部読み、`node tmp/export30.mjs eb81b42` を流し直す（元の場所に変更が残っていたら、先に中身を見る）
  2. 作業場所の `frontend` で `npm test`・`npm run lint`・`npm run build`。通ったらコミット（`&&` でつなぎ、落ちたらコミットしない）
  3. `bash tmp/final30.sh <版>` で API の全部のテスト。レビューの指摘の変え方（API の欄の名前を変える、欄を消す、`UPDATE_FIXTURES` の条件を外す、見出しの並びを変える）で落ちることを1つずつ確かめる
  4. PR を出す（説明は PR #55 の形。NG の版：`f3fcbeb`・`9d80b21`・`eb81b42`。直しの証拠の表）。最後のレビューのあとに直したので、**マージはオーナーが決める**

## いまの状態

- スプリント3（11/26〜11/30 23:00）。残りは SC3-30 だけ（期限 11/30）
- 11/29 に完了：SC3-15（[PR #49](https://github.com/Hayato-F110/ecu-sec-3tier/pull/49)・[#51](https://github.com/Hayato-F110/ecu-sec-3tier/pull/51)・[#55](https://github.com/Hayato-F110/ecu-sec-3tier/pull/55)。ブラウザの6つの確かめはオーナーが実施し、全部期待どおり）、SC3-60（[#53](https://github.com/Hayato-F110/ecu-sec-3tier/pull/53)。Hook `no-idle-stop` が止まること・通ることを確かめた）
- 11/29 のほかのマージ：[#48](https://github.com/Hayato-F110/ecu-sec-3tier/pull/48)・[#50](https://github.com/Hayato-F110/ecu-sec-3tier/pull/50)・[#52](https://github.com/Hayato-F110/ecu-sec-3tier/pull/52)（テストの実施の記録の決まり）・[#54](https://github.com/Hayato-F110/ecu-sec-3tier/pull/54)（`/start-day` で課題の説明とリンクも読む。次の `/start-day` で動作を確かめる）
- 作った課題：SC3-61（スプリント4）、SC3-62・63（スプリント5。一緒に進める。SC3-62 は2ポイントで足りるか見直す）。SC3-56・57・58 はスプリント4、SC3-59 はスプリント6

## 次にやること

1. 上の SC3-30
2. `/end-day`（11/29 の devlog。書くこと：スプリントに入る前に SC3-60 に着手した、テストが落ちたままコミットした、埋め込みのスクリプトの書き込みに失敗したまま55件通過と読んだ、`c:` と `.env` の件は下のメモにあったのに読み直さずにつまずいた、「おすすめ通り」を条件付きのマージの答えと読まずに DB で確かめた）
3. 11/30：`/design-decisions`（コメントの番号が全社で通しなことを受け入れる理由を含む）・`/retro`・スプリント4の絞り込みの案（44ポイント＋SC3-61 の1。スプリント3は27）

## オーナーにお願いすること

- SC3-30 の PR のマージの判断（PR を出してから聞く）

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
