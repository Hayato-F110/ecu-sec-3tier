# 引き継ぎ

最終更新：2026-12-18 21:17 +0900（スプリント9・最終日の `/end-day` と `/retro`）

スプリント9（12/16〜12/18）は今日で終わり。Jira でスプリントを終えるのはオーナー（Claude からは操作しない）。終わらなかった課題（SC3-47・88・92・97）は、次のスプリントプランニングでオーナーが扱いを決める。

## いまの状態

- 12/18 に main へ入ったもの：設計判断（[PR #196](https://github.com/Hayato-F110/ecu-sec-3tier/pull/196)）、SC3-47 の一部（[PR #197](https://github.com/Hayato-F110/ecu-sec-3tier/pull/197)）、SC3-88 の報告の資料（[PR #199](https://github.com/Hayato-F110/ecu-sec-3tier/pull/199)。Python で作った版）
- 12/18 は AWS のリソースを作っていない
- 元の場所の API の Python 環境は、オーナーが `uv sync` で作り直した（12/18 21時ごろ）

作業場所は、どれも `.claude/worktrees/<名前>`。

| 課題 | 場所 | 残り |
| --- | --- | --- |
| SC3-92 | `SC3-92`・`feature/SC3-92-login-unlock`、[PR #198](https://github.com/Hayato-F110/ecu-sec-3tier/pull/198)（CI 緑） | オーナーのマージの判断と、GitHub の画面でのマージ（`ci.yml` を変えるため）→ 完了条件の表 → 完了 |
| SC3-97 | `SC3-97`・`feature/SC3-97-flaky-send`（f2472b6） | 原因は画面の部品の競合と確かめた（Jira のコメント）。**画面の3つのファイルに、確かめの印（`console.log` の `SC3-97-…`）が未コミットで入っている。コミットの前に必ず外す**（`Comments.test.tsx`・`Comments.tsx`・`pendingTexts.ts`）。次：直し方を決める（おすすめは部品を直す案）→ テストを先に → 直す → 150回流して確かめる。テストのデータの誤り（版2なのに承認済みの版が [1]）は別の課題にする |
| SC3-47 | `SC3-47h` など | リファクタリングの残り（API・画面・インフラと CI・テスト）。計画は `docs/refactoring-2026-12-17.md` |
| SC3-88 | `SC3-88`（ブランチはマージ済み） | **進行中に戻した**（12/18、オーナー承認）。残り：全51ページを Claude Design（Claude の中のスライドの機能）で仕上げ、pptx と PDF を差し替え、名前の検査・全ページの画像での確かめ・オーナーの承認をやり直す。最初の3ページの試しは非公開のページ（Claude の画面）。作業場所にコミットしていない図の画像が3つある |

## 次にやること

1. PR #198 のオーナーの判断を待つ間に、SC3-97 の直し方を決める
2. ふりかえりの `tmp/` の片付け（オーナーの承認をもらってから）
3. マージ済みの作業場所とブランチの片付け

## オーナーにお願いすること

- SC3-92 の [PR #198](https://github.com/Hayato-F110/ecu-sec-3tier/pull/198)：直しの証拠の表（PR の説明）でマージを決め、GitHub の画面でマージする
- Jira でスプリント9を終える
- スプリント9のふりかえり（`docs/retro/sprint-9.md`）の承認

## 分かっている弱い点（残るリスク）

- 止まった利用者を管理者が戻す仕組み（SC3-92）は、まだ main にない
- 書きかけの質問で、画面の最初の描画の直後に書いてすぐ押すと送信されない（SC3-97。人の速さでは起きなかった）
- 多くの人に1回ずつ試す攻撃は、利用者ごとの回数の制限では止まらない
- 毎週の脆弱性の検査は、まだ自動で流れたことがない（初回は 12/21 の見込み）

## つまずき防止のメモ

- **返答の文は全部日本語で書く**。途中の英語の1行で Hook `japanese-reply` が止める
- `.github/workflows/` を変える PR は、オーナーが画面でマージする。PR を出したら `gh pr view <番号> --json mergeable` でぶつかりがないか確かめる
- 複数の PR が `ci.yml` の件数の行を変える。先に入った側に合わせて数え直す（`python tmp/resolve_counts.py . hooks.xml=件数`）
- `cd` と `git` は1つのコマンドに書かない（Hook `guard-commit`）
- 本物のブラウザでの確かめは `tmp/s97/browser/up2.sh`（使い捨ての DB・API・画面を立てる。裏の処理で動かし続ける）と `run2.py`（`python run2.py <回数> <新しい出力> seed-pass2.txt`）。API は `app.main:create_app --factory` で起動する。確かめの道具は、回数を増やす前に1回だけ流す
- `uv run --project backend` で作業場所の外から呼ぶと、元の場所の環境を作り直そうとする。使い捨ての道具は `uv run --no-project --isolated --with <部品>` で流す
- API の全テストは、使い捨ての DB で課題ごとに流す（`tmp/s92/run.sh` など）
