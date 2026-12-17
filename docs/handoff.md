# 引き継ぎ

最終更新：2026-12-17 17:20 +0900（スプリント9・2日目の途中。5時間の使用量が 94% になったので、作業を保存して止めた。`/end-day` はまだ）

スプリント9（12/16〜12/18）の最終日は 12/18。バックログの改善の課題を進めている。

## いまの状態

- 12/17 に main へ入ったもの：SC3-36（[PR #184](https://github.com/Hayato-F110/ecu-sec-3tier/pull/184)）、SC3-94（[PR #186](https://github.com/Hayato-F110/ecu-sec-3tier/pull/186)）、SC3-96（[PR #188](https://github.com/Hayato-F110/ecu-sec-3tier/pull/188)）、SC3-95（[PR #191](https://github.com/Hayato-F110/ecu-sec-3tier/pull/191)）、SC3-47 の一部（[PR #192](https://github.com/Hayato-F110/ecu-sec-3tier/pull/192)・[PR #193](https://github.com/Hayato-F110/ecu-sec-3tier/pull/193)）
- 12/17 は AWS のリソースを作っていない
- 元の場所の main は origin/main より古い（Hook は元の場所のファイルで動く）。SC3-92 のテストが終わったら、元の場所で `git pull --ff-only`

作業場所は、どれも `.claude/worktrees/<名前>`。

| 課題 | 場所 | 残り |
| --- | --- | --- |
| SC3-88（最優先・期限 12/18） | `SC3-88`・`feature/SC3-88-report-slides`。資料の作成は `tmp/s88/`（Git の対象外）の `build.py`・`build1.py`〜`build3.py`・`uml.py`・`lib.py` | 46ページ（本編30＋付録16）を作れた。第1版 `tmp/s88/out-v1/` は全ページを画像で見て、形式の検査も通った。直しを入れた第2版 `tmp/s88/out-v2/report.pptx` は**まだ見ていない・形式の検査の結果も見ていない**。作り直しは `bash tmp/s88/go.sh <新しい版の名前>`。残り：第2版の確かめ → 項目ごとのページ番号の表・数値の出典・人の名前や会社の情報がないことの確かめ → `docs/slides/` に置いて PR → オーナーの承認 → Claude Design は最初の数ページで試してから |
| SC3-92（期限 12/17） | `SC3-92`・`feature/SC3-92-login-unlock`（e64cac0。PR はまだ） | レビュー1回目の直しまで。**全テスト（PostgreSQL）は1件落ちた**（1753件通過・1件飛ばし。14分16秒で、ふだんの約8分より遅い）：`test_twenty_logins_at_once_check_the_password_ten_times`（`test_api_users.py:1219`）。分かったこと：失敗の数は10で止めも付いたが、監査ログ `login_locked` が0件（期待は1件）。分からないこと：SC3-92 の直しのせいか、遅さによるものか。まず `tmp/s92/green3-pg.txt` を全部読み、この1件だけを流し直す。DynamoDB は実行中で、結果は `tmp/s92/green3-ddb.txt`。両方緑になったら `/code-review medium` の2回目（上限2回）→ main を取り込む（件数の行がぶつかる）→ PR（`ci.yml` を変えるのでオーナーが画面でマージ）→ 完了の表 |
| SC3-47 | `SC3-47h`・`feature/SC3-47-hooks`（**未コミット**。Hook のコメントの整理の途中） | 残り57行は `tmp/s47/hooks-view.txt`。機械で消した跡の崩れを手で直し、`node --test tests/hooks/`（444件）。ほかに API・画面・インフラと CI・テストの PR。計画は `docs/refactoring-2026-12-17.md`（観点と D1〜D5 はオーナーが承認済み） |

## SC3-88 でオーナーが決めたこと

- 「上司に判断してほしいこと」と短縮版は要らない。Claude の利用料は「Pro プラン」と書く。次のプロジェクトの案を入れる
- Python で作り、あとで Claude Design で仕上げる。既存のパワーポイント5つと計画書を参照する
- UML（状態遷移図・シーケンス図・ER 図）は画像ではなく、編集できる図形にする。Mermaid の元の文は `docs/slides/diagrams/`
- 計画書の図2枚との違いは2点で、資料に書く：API Gateway の無料枠は常時ではなく12か月、差し戻しの「通知」は ECU を開くと理由が出る形まで

## 次にやること

1. SC3-88 の第2版を全ページ見て直し、PR を出す
2. SC3-92 の落ちた1件の原因を調べて直し、全テストを流し直す → レビュー2回目 → PR
3. 12/17 の `/end-day`（`docs/devlog/2026-12-17.md`。失敗：既存の資料と計画書を読まずに構成案を作った、など）
4. 12/18 は最終日：`/design-decisions` → `/retro`
5. 片付け：マージ済みの作業場所とブランチ（SC3-95、SC3-47、SC3-47b）

## オーナーにお願いすること

- 今はなし。SC3-92 の PR ができたら、GitHub の画面でマージを頼む

## 分かっている弱い点（残るリスク）

- 止まった利用者を管理者が戻す仕組み（SC3-92）は、まだ main にない
- 多くの人に1回ずつ試す攻撃は、利用者ごとの回数の制限では止まらない
- 毎週の脆弱性の検査は、まだ自動で流れたことがない（初回は 12/21 の見込み）

## つまずき防止のメモ

- **返答の文は全部日本語で書く**。途中の英語の1行で Hook `japanese-reply` が止め、`/code-review` が差分を読めずに空で終わる（12/16 に2回）。レビューの結果が空なら、まず英語の行を疑う
- `.github/workflows/` を変える PR は、オーナーが画面でマージする（Claude のログインに権限がない）。PR を出したら `gh pr view <番号> --json mergeable` でぶつかりがないか確かめる。ぶつかっていると CI が動かない（12/16 の PR #186）
- 複数の PR が `ci.yml` の件数の行を変える。先に入った側に合わせて数え直す（hooks は `node --test tests/hooks/` の件数、api・web は `uv run --project backend python tools/ci/counts.py`）。件数の行だけの衝突は `python tmp/resolve_counts.py . hooks.xml=件数` で直せる
- `cd` と `git` は1つのコマンドに書かない（Hook `guard-commit`）。`cd` を単独で呼ぶ
- 守りを外す確かめのスクリプトは、ファイルを書き戻すとき改行の形を変えないよう、バイトで読み書きする（12/16 に `settings.json` の改行が変わった。コミットの差分は変わらなかった）
- API の全テストは、使い捨ての DB で課題ごとに流す（`tmp/s36-full.sh` など）。作業場所で `uv run pytest` を直に流すと、DB の設定がなくて全部エラーになる
