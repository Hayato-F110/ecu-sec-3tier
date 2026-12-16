# 引き継ぎ

最終更新：2026-12-16 18:02 +0900（スプリント9・1日目の `/end-day`。5時間の使用量が 94% を超えたので、PR を出して止めた）

スプリント9（12/16〜12/18。Day 16〜18）の1日目が終わった。計画の Day 1〜18 の完了条件 1〜6 は確認済みで、このスプリントはバックログの改善の課題を Jira の優先順に進めている（スプリント8のふりかえりの T1：上の課題を先に終え、下の課題は上が待ち（CI・オーナーの判断）のときだけ触る）。

## いまの状態

- **main**：5108cf0（[PR #185](https://github.com/Hayato-F110/ecu-sec-3tier/pull/185) まで）と、この引き継ぎの PR。12/16 は AWS のリソースを作っていない
- 12/16 に完了：SC3-93（[PR #181](https://github.com/Hayato-F110/ecu-sec-3tier/pull/181)）、SC3-62・63（[PR #183](https://github.com/Hayato-F110/ecu-sec-3tier/pull/183)）、SC3-91（[PR #182](https://github.com/Hayato-F110/ecu-sec-3tier/pull/182)）。SC3-51 は 12/16 にオーナーがマージした（[PR #177](https://github.com/Hayato-F110/ecu-sec-3tier/pull/177)）
- `/doctor` の片付け（12/16）：使っていないスキル 12 個を止めた（`~/.claude/settings.json`・`.claude/settings.local.json` の `skillOverrides`）、Claude Code を 2.1.348 に、背後の自動の更新を有効に、`/start-day` を Sonnet で動かす（[PR #185](https://github.com/Hayato-F110/ecu-sec-3tier/pull/185)）。Claude Docs の接続はオーナーが `/mcp` で止めた

作業場所は、どれも `.claude/worktrees/<課題キー>`。

| 課題 | 場所・PR | 残り |
| --- | --- | --- |
| SC3-36 | `feature/SC3-36-login-limit`・[PR #184](https://github.com/Hayato-F110/ecu-sec-3tier/pull/184) | main を取り込んだ（c46d374）。CI の api・api-dynamodb が緑になったら、オーナーが画面でマージする。images（脆弱性の検査）の赤は前からあるもので SC3-95。マージのあと：Jira の完了の表 → 完了 → 片付け |
| SC3-94 | `feature/SC3-94-memory-rules`・[PR #186](https://github.com/Hayato-F110/ecu-sec-3tier/pull/186) | レビュー2回目で終了、最後のあとに直した（直しの証拠の表は説明にある）。オーナーは「CI が緑になったらマージする」と決めた（12/16）。main を取り込み、Hook のテストの下限を 444 にした（7a49805）。マージのあと：Jira の完了の表 → 完了 → 片付け |
| SC3-92 | まだ（設計案はオーナーが承認済み。`tmp/s92/design-1216.md`） | SC3-36 のマージのあと、main から作る。設計案を `docs/test-plans/SC3-92.md` に写し、テストを先に（PostgreSQL・DynamoDB）。守りに関わるのでレビューは2回まで |
| SC3-95 | まだ | API のイメージの脆弱性（CVE-2026-150246、Debian の shadow-utils）。元のイメージの直しが出ていればビルドし直し、なければ `backend/Dockerfile` で OS の部品を上げる、だめなら `tools/ci/trivyignore.yaml` に理由と期限 |
| SC3-47 → SC3-88 | まだ | SC3-94 が SC3-47 の前（Blocks）。SC3-47 の観点は課題のコメント（ISO/IEC 25010:2023 と7つの観点）。CLAUDE.md の整理もここで行う |

## 次にやること

1. PR #184・#186 の CI を確かめ、緑ならオーナーにマージを頼む（どちらも `ci.yml` を変える）
2. SC3-92 の実装（SC3-36 のマージのあと）
3. SC3-95 → SC3-47 → SC3-88

## オーナーにお願いすること

1. [PR #184](https://github.com/Hayato-F110/ecu-sec-3tier/pull/184)（SC3-36）と [PR #186](https://github.com/Hayato-F110/ecu-sec-3tier/pull/186)（SC3-94）を、CI が緑になったら GitHub の画面でマージする

## 分かっている弱い点（残るリスク）

- ログインの失敗の回数で止める仕組み（SC3-36）は main にまだない。止まった利用者を戻す仕組み（SC3-92）もまだない
- SC3-94 の Hook は、引用の中の `git stash`（`bash -c "git stash"`）などを見つけられない。CLAUDE.md に足した決まりのうち、Jira のサイト名・gh の権限・IP・Vitest・オーナーに渡すコマンドは、守らせる仕組みがない
- API のイメージに HIGH の脆弱性が1件ある（SC3-95）

## つまずき防止のメモ

- **返答の文は全部日本語で書く**。途中の英語の1行で Hook `japanese-reply` が止め、`/code-review` が差分を読めずに空で終わる（12/16 に2回）。レビューの結果が空なら、まず英語の行を疑う
- `.github/workflows/` を変える PR は、オーナーが画面でマージする（Claude のログインに権限がない）。PR を出したら `gh pr view <番号> --json mergeable` でぶつかりがないか確かめる。ぶつかっていると CI が動かない（12/16 の PR #186）
- 複数の PR が `ci.yml` の件数の行を変える。先に入った側に合わせて数え直す（hooks は `node --test tests/hooks/` の件数、api・web は `uv run --project backend python tools/ci/counts.py`）。件数の行だけの衝突は `python tmp/resolve_counts.py . hooks.xml=件数` で直せる
- `cd` と `git` は1つのコマンドに書かない（Hook `guard-commit`）。`cd` を単独で呼ぶ
- 守りを外す確かめのスクリプトは、ファイルを書き戻すとき改行の形を変えないよう、バイトで読み書きする（12/16 に `settings.json` の改行が変わった。コミットの差分は変わらなかった）
- API の全テストは、使い捨ての DB で課題ごとに流す（`tmp/s36-full.sh` など）。作業場所で `uv run pytest` を直に流すと、DB の設定がなくて全部エラーになる
