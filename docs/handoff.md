# 引き継ぎ

最終更新：2026-12-06 18:08（5時間の使用量が 93% になったため、`/end-day` で区切った）

**スプリント5の最終日（12/6 23:00 まで）**。残りは下の「次にやること」の順。

## いまの状態

- **完了（12/6）**：SC3-17（[PR #105](https://github.com/Hayato-F110/ecu-sec-3tier/pull/105)）、SC3-66・SC3-76（[PR #107](https://github.com/Hayato-F110/ecu-sec-3tier/pull/107)。Hook `review-before-pr` が、レビューの対象のブランチで見分ける）
- **SC3-33**：[PR #108](https://github.com/Hayato-F110/ecu-sec-3tier/pull/108)（#106 は実装を push しないまま出して文書だけがマージされたので、その出し直し）。手元で 7d4e4f4 の API 全体 1388件成功。CI は見張りの途中（`tmp/ci-pr108-1206.txt`）。**最後のレビューのあとにコードを直したので、マージはオーナーが決める**。マージしたら SC3-20 の apply へ
- **SC3-20**：AWS での確かめ M0〜M9 が残り（apply の承認が要る。`app_git_ref` は SC3-33 のマージのあとの main のコミット）
- **SC3-54**：[PR #109](https://github.com/Hayato-F110/ecu-sec-3tier/pull/109)（先頭 7e3b5c3。画面のテスト 298件成功。CI は見張りの途中 `tmp/ci-pr109b-1206.txt`）。最後のレビューのあとに直したので、マージはオーナーが決める。指摘1（保存の 409 のあとに読み直さない）は SC3-51 の説明と完了条件に書き足した。CI の `web.xml=282` を 298 に上げるのは未済
- **SC3-27**：`feature/SC3-27-db-roles`（push 済み 6484569）。AWS の追記 A1〜A4 はオーナーが承認済みで、実装は未着手。SC3-20 の確かめのあとにマージ
- **ふりかえりの下書き**：このブランチ（`feature/SC3-20-design-decisions-s5`）の `docs/design-decisions.md`・`docs/retro/sprint-5.md`・`docs/devlog/2026-12-06.md`。オーナーの承認の前
- Jira：SC3-78 を SC3-77 に「関連」でつないだ（どちらもスプリント6）

## 次にやること

1. PR #108（SC3-33。CI は成功）と PR #109（SC3-54）のマージをオーナーに聞く
2. #108 のマージのあと SC3-20：main の新しいコミットで plan → 費用の確認（aws-cost-reviewer）→ apply の承認 → M0〜M9 → destroy
3. `/retro` の数を確かめてオーナーの承認 → 設計判断とふりかえりの PR → `/end-day`

## オーナーにお願いすること

- PR #108（SC3-33）と SC3-54 の PR のマージの判断（直しの証拠の表とテストの結果で）
- SC3-20 の apply の承認

## つまずき防止のメモ

- **PR を出す前・マージを勧める前に、PR の先頭のコミットが手元で流した版と同じか確かめる**（`gh pr view N --json headRefOid`）。#106 で実装が入らなかったため（仕組みは SC3-77）
- **destroy にも plan と同じ `-var` が要る**（`allowed_cidr` は文書用の 192.0.2.1/32 でよい）。手順は `/aws-session`
- **`ci.yml` を変える PR を gh でマージできない**（workflow の権限がない）ときは、main をブランチに取り込んで git で push してからマージする
- **Windows で `-filter` を付けた `terraform test` は、0 件で通ってしまう**。付けない
- Terraform は PowerShell から `C:\Users\hayat\AppData\Local\Microsoft\WinGet\Packages\Hashicorp.Terraform_Microsoft.Winget.Source_8wekyb3d8bbwe\terraform.exe` で呼ぶ
- 作業場所（worktree）には `.env` がないので、API の全体は元の作業場所でそのコミットを取り出して流す
- 画面のテスト（Vitest）は PowerShell で `Set-Location 'C:\…\frontend'`（大文字の C:）してから流す。`npx prettier` の前に `npm ci`
- `cd` は単独で呼ぶ。検査の出力は `tmp/` のファイルに書いてから読む
