# 引き継ぎ

最終更新：2026-12-20 20:52 +0900（スプリント10の2日目の終わり）

スプリント10は 12/19〜12/21。完了した課題：SC3-97、SC3-98、SC3-99。12/21 は最終日なので、`/design-decisions` と `/retro` も行う。

## いまの状態

作業場所は、どれも `.claude/worktrees/<名前>`。

| 課題 | 場所 | 状態と残り |
| --- | --- | --- |
| SC3-101（優先。期限 12/21） | `SC3-101`・`feature/SC3-101-terraform-checks` | [PR #219](https://github.com/Hayato-F110/ecu-sec-3tier/pull/219) を出した。レビューは2回で終了。**CI が緑になったら、オーナーが画面でマージする**（`.github/workflows/` を変えるため）。マージのあと、完了条件と証拠の表を課題のコメントに書いて、完了にする |
| SC3-102（SC3-47 より優先。期限 12/21） | まだない | Terraform の検査の残りの抜け4つ。SC3-101 の2回目のレビューで見つけた。SC3-101 のマージのあと、SC3-47 より先に行う。まだスプリント10に入っていない |
| SC3-47（期限 12/21） | まだない | [PR #214](https://github.com/Hayato-F110/ecu-sec-3tier/pull/214)・[PR #215](https://github.com/Hayato-F110/ecu-sec-3tier/pull/215)・[PR #216](https://github.com/Hayato-F110/ecu-sec-3tier/pull/216) はマージ済み。残りは下の「SC3-47 の残り」。進み具合の表は課題のコメントにある |
| SC3-88（期限 12/21） | `SC3-88`、`tmp/s88/deck17/project/` | 29・33ページを SC3-47 の結果に合わせて直す → オーナーに書き出しを1回だけ頼む → pptx・PDF を差し替える。`docs/slides/diagrams/approve-sequence.mmd` の直しは未コミット |
| SC3-100（スプリント10） | まだない | README の残りと、次のプロジェクト用の引き継ぎの文書。未着手 |

### SC3-47 の残り

`docs/refactoring-2026-12-17.md` の「終わりの条件」で数え直した（2026-12-20、main の 5b866c4。道具は `tmp/s47/measure_now.py`）。

| 観点 | 残り |
| --- | --- |
| 2 | 経緯の記述が戻らないようにする検査がない。残る記述は `.claude/skills/retro/SKILL.md` の別のプロジェクトの名前、`.github/dependabot.yml` の説明の課題番号2つ |
| 3 | テスト以外で、コメントなしが40行以上続く所が17（API 4、画面 5、インフラ 2、Hook 6）。説明を足すか、理由を記録する |
| 4 | 40行を超える Python の関数13のうち、理由の記録が名前つきであるのは3つ |
| 5 | `master.py` と `users.py`、Hook どうし、API と Hook のテストの重なりの、寄せた／残した理由の記録がない |
| 6 | README のコマンドを流していない。`CLAUDE.md`・`SECURITY.md`・`docs/claude-setup.md`・`docs/design/`・`docs/assurance/` の、突き合わせた記録がない |
| 12 | 案A（下の「オーナーが決めたこと」）の表と、スキルと `CLAUDE.md` の重なりの確かめ |

## オーナーが決めたこと

- SC3-101 を優先する（12/20）。設計案を承認（12/20）
- SC3-102 を SC3-47 より優先する（12/20）
- SC3-47 の完了条件に2つ足すことを承認（12/20。課題の説明に反映済み）
- SC3-47 の観点12は案A：`CLAUDE.md` は分けず、`docs/claude-setup.md` に、節ごとの「そのまま使える／書き直す」の表を足す（12/20）
- SC3-88 の書き出しは、29・33ページを直したあとの1回で済ませる（12/20）
- SC3-47：仕様書の変更の記録の文書は作らない（Git の履歴で分かるため。12/20）。スプリントの終わりに残ったら、バックログへ戻す

## 次にやること

1. `/start-day`
2. [PR #219](https://github.com/Hayato-F110/ecu-sec-3tier/pull/219) の CI を読み、オーナーにマージを頼む → SC3-101 を完了にする
3. SC3-102 → SC3-47 の残り → SC3-88 → SC3-100
4. `/design-decisions`・`/retro`
5. 片付け：使い捨ての DB のコンテナ `s97-db3`、API（8090）と画面（5197・5198）、SC3-97 と、古い作業場所・ブランチ

## オーナーにお願いすること

- [PR #219](https://github.com/Hayato-F110/ecu-sec-3tier/pull/219) の、画面でのマージ
- SC3-102 を、Jira の画面でスプリント10に入れること
- SC3-88 の書き出し1回（29・33ページを直したあと）

## 分かっている弱い点（残るリスク）

- 多くの人に1回ずつ試す攻撃は、利用者ごとの回数の制限では止まらない
- Terraform の検査（`tests/infra/`）には、見逃す書き方が4つ残っている（SC3-102）。今の `infra/` に、その形の設定はない
- Hook には、複雑さが10を超える関数が44残っている（順番を誤ると守りが外れるため、分けずに理由を記録した）

## つまずき防止のメモ

- **返答の文は全部日本語で書く**。途中の英語の1行で Hook `japanese-reply` が止める
- `.github/workflows/` を変える PR は、オーナーが画面でマージする
- マージの前に、PR の説明の「実施したテスト」の表に「コミット｜値」の行が要る（Hook `guard-merge-head`）
- `gh pr checks --watch` は、通信が切れると途中で終わる。終わりの知らせだけで緑と決めず、結果を読み直す
- 複数の PR が `ci.yml` の件数の行を変える。あとから入る側で `tools/ci/counts.py` を流して数え直す
- `cd` と `git` は1つのコマンドに書かない（Hook `guard-commit`）
- API の全テストは、`tmp/s99/full.sh <結果の名前>` で4つに分けて同時に流せる（使い捨ての DB を使う）
- `uv run --project backend` で作業場所の外から呼ぶと、元の場所の環境を作り直そうとする。使い捨ての道具は `uv run --no-project --isolated --with <部品>` で流す
- 作業場所の git は `git -C <場所>` で呼ぶと、`cd` が要らず、Hook にも止められない
- pytest・terraform などの長い処理の名前を含むスクリプトは、heredoc でなく Write でファイルに書く
