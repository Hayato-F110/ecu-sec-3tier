# 引き継ぎ

最終更新：2026-12-10 17:12 +0900（スプリント7・1日目の `/end-day`。5時間の使用量が 94% で止めた）

**スプリント7**：12/10〜12/12 23:00（ゴール「サーバーレス版の完成と比較表 (2回目) およびプロジェクトの完了」）。

## いまの状態

- **main**：c23a349（[PR #130](https://github.com/Hayato-F110/ecu-sec-3tier/pull/130) のマージのあと）。AWS のリソースは作っていない
- **元の場所**は、SC3-22 のテストのために eee98b7 を取り出したまま（detached）。**最初に `git switch main` と `git pull --ff-only`**（Hook が古いままのため。SC3-82）
- 完了（12/10）：SC3-84（[PR #129](https://github.com/Hayato-F110/ecu-sec-3tier/pull/129)）・SC3-82（[PR #130](https://github.com/Hayato-F110/ecu-sec-3tier/pull/130)）

| 課題 | ブランチ・作業場所 | 状態 | 次 |
| --- | --- | --- | --- |
| SC3-22 | `feature/SC3-22-repository`（`.claude/worktrees/SC3-22`）。eee98b7 が先頭、push は 3dc1651 まで | eee98b7 で全部のテスト：PostgreSQL 1590・DynamoDB 1540 すべて通過（`tmp/sc3-22-all-eee98b7-*.txt`） | push（`git push origin feature/SC3-22-repository:refs/heads/feature/SC3-22-repository`）→ `/code-review` 2回目 → PR（テストの記録）→ SC3-23 と合わせて `/aws-session` |
| SC3-83 | `feature/SC3-83-answer-first`（`.claude/worktrees/SC3-83`。28188e8 まで push 済み） | レビュー2回で終了。Hook のテスト 305 件通過 | origin/main を取り込む（`hooks.xml` の件数がぶつかる。全体のテストで数え直す）→ PR（最後のレビューのあとに直したので「直しの証拠の表」。マージはオーナー）。直しを戻すと落ちるテストは `tests/hooks/answer-first.test.mjs` の「no-idle-stop：答えを求める…」「読むだけの道具は通す（2回目の指摘4）」・サブエージェントのテスト |
| SC3-75 | `feature/SC3-75-drive-path`（`.claude/worktrees/SC3-75`。95b4ddf push 済み） | 作りとテスト 7 件 | 全体のテスト・`hooks.xml` の件数・`docs/claude-setup.md`・`docs/test-plans/SC3-75.md`・`/code-review`（2回まで）・PR |
| SC3-81 | `feature/SC3-81-review-head`（`.claude/worktrees/SC3-81`） | 12/11 にオーナーが案 C を承認（作りは変えず、テスト B18・B19・B21・B22 を足し、原因を `docs/test-plans/SC3-81.md` に書く）。案 A は採らない。レビュー2回で終了 | PR（最後のレビューのあとにテストを直したので「直しの証拠の表」。マージはオーナー）→ 完了の表 |
| SC3-23 | まだ作っていない | 進行中。Q1＝A（決めた印のヘッダーを API で確かめる）、Q2＝**共通の部品（module）にまとめる**（12/10 オーナー） | 設計案（`tmp/plan-SC3-23.md`）を module の形に直してから作る |

## 次にやること（12/11）

1. 元の場所を main に戻す
2. SC3-83 の PR、SC3-75 の残り、SC3-81
3. SC3-22 の push・レビュー・PR
4. SC3-23（module）→ SC3-22 と合わせて `/aws-session`、apply（オーナーの承認）、確かめ、destroy
5. スプリントの残り（期限 12/11：SC3-67・70・41・28、期限 12/12：SC3-59・62・63・36・51・55・69・56・47・24）

## オーナーにお願いすること

- SC3-83 の PR のマージの判断（直しの証拠の表で）
- AWS の apply の承認（plan と費用の表を出してから、返事の文で）

## つまずき防止のメモ

- **元の場所で古い版を取り出すと、Hook と設定も古い版になる**（12/9 の止められ方の本当の原因。SC3-82）。テストが終わったらすぐ main に戻す
- **答えを求める途中のメッセージには、作業の道具を呼ばずに、その回の返答を終えて答える**（SC3-83 の Hook はまだ main にない）
- リンクはプロジェクトの根からの相対で書く（SC3-84 で、開けないリンクを Hook が止める）
- **DynamoDB で全部のテストを流すと約26分**。裏で流す。DynamoDB Local は `docker compose --profile dynamodb up -d dynamodb`（PC の側は 8001 番）。Docker Desktop が止まっていると全部つながらずに落ちる
- **作業場所には環境変数のファイルがない**ので、API のテストは元の場所でそのコミットを取り出して流す
- 作業場所の上流のブランチが origin/main になっていることがある。push は送り先を書く
- PR を出す前・マージを勧める前に、PR の先頭のコミットが手元で流した版と同じか確かめる
- Windows で `-filter` を付けた `terraform test` は 0 件で通ってしまう。付けない
- Terraform は PowerShell から `C:\Users\hayat\AppData\Local\Microsoft\WinGet\Packages\Hashicorp.Terraform_Microsoft.Winget.Source_8wekyb3d8bbwe\terraform.exe` で呼ぶ
- 画面のテスト（Vitest）は PowerShell で `Set-Location 'C:\…\frontend'`（大文字の C:）してから流す
- `cd` は単独で呼ぶ。検査の出力は `tmp/` の新しい名前のファイルに書いてから読む
