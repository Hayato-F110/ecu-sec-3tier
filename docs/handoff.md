# 引き継ぎ

最終更新：2026-12-06 21:25（スプリント5の最終日の `/end-day`）

**次はスプリント6（12/7〜12/9。ゴール「サーバーレス版の完成と比較表」）**。Jira のスプリント5は 12/6 18:16 に終了の操作がされ、終わらなかった課題はスプリント6に移っている。

## いまの状態

- **完了（12/6）**：SC3-17（[PR #105](https://github.com/Hayato-F110/ecu-sec-3tier/pull/105)）、SC3-66・SC3-76（[PR #107](https://github.com/Hayato-F110/ecu-sec-3tier/pull/107)）、SC3-33（[PR #108](https://github.com/Hayato-F110/ecu-sec-3tier/pull/108)。API の応答すべてに no-store）、SC3-54（[PR #109](https://github.com/Hayato-F110/ecu-sec-3tier/pull/109)。入力の画面を、入力者でない人と承認待ちの版では読むだけにする）
- **main**：39aa5ed（#108・#109・#110 をマージしたあと）
- **SC3-20**：AWS での確かめ M0〜M9 が残り。前提の SC3-33 はマージ済みなので、`app_git_ref` は main のコミット（39aa5ed 以降）で plan できる
- **SC3-27**：`feature/SC3-27-db-roles`（push 済み 6484569）。AWS の追記 A1〜A4 はオーナーが承認済みで、実装は未着手。SC3-20 の確かめのあとにマージ
- **スプリント5の設計判断とふりかえり**：このブランチ（`feature/SC3-20-design-decisions-s5`）の `docs/design-decisions.md`・`docs/retro/sprint-5.md`。数は Jira の今の値（46 ポイント入れて 28 完了）。**オーナーの承認待ち**
- **未済**：CI の画面のテストの最低件数（`web.xml=282`）を 298 に上げていない（SC3-54 の分）

## 次にやること

1. ふりかえりの承認をもらったら、「承認」の行を書いて Jira（SC3-20）にコメント → この PR をマージ
2. スプリント6の計画（ふりかえりの T2：入れるポイントを前の2回の完了の数 20・28 に合わせる）
3. SC3-20：main のコミットで plan → 費用の確認（aws-cost-reviewer）→ apply の承認 → M0〜M9 → destroy。そのあと SC3-27 の A1〜A4
4. CI の `web.xml` の最低件数を 298 に上げる（`ci.yml` と `tests/ci/ci.expected.json`）
5. `tmp/` の片付け（`/retro` の手順。オーナーの承認で）

## オーナーにお願いすること

- スプリント5のふりかえりと設計判断の承認
- SC3-20 の apply の承認（plan と費用の確認のあと）

## つまずき防止のメモ

- **PR を出す前・マージを勧める前に、PR の先頭のコミットが手元で流した版と同じか確かめる**（`gh pr view N --json headRefOid`、マージは `--match-head-commit`）。仕組みは SC3-77
- **検査がすべて成功でも「base branch policy」でマージを断られることがある**（12/6 の #108。原因は確かめられていない）。main を取り込んで push し直したら通った。また起きたら `mergeStateStatus` と規則の設定を記録する
- **destroy にも plan と同じ `-var` が要る**（`allowed_cidr` は文書用の 192.0.2.1/32 でよい）。手順は `/aws-session`
- **`ci.yml` を変える PR を gh でマージできない**（workflow の権限がない）ときは、main をブランチに取り込んで git で push してからマージする
- **Windows で `-filter` を付けた `terraform test` は、0 件で通ってしまう**。付けない
- Terraform は PowerShell から `C:\Users\hayat\AppData\Local\Microsoft\WinGet\Packages\Hashicorp.Terraform_Microsoft.Winget.Source_8wekyb3d8bbwe\terraform.exe` で呼ぶ
- 作業場所（worktree）には `.env` がないので、API の全体は元の作業場所でそのコミットを取り出して流す
- 画面のテスト（Vitest）は PowerShell で `Set-Location 'C:\…\frontend'`（大文字の C:）してから流す。`npx prettier` の前に `npm ci`
- `cd` は単独で呼ぶ。検査の出力は `tmp/` のファイルに書いてから読む
