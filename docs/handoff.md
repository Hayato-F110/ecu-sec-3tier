# 引き継ぎ

最終更新：2026-12-12 16:16 +0900（スプリント7・2日目（12/11）の `/end-day`。使用量の上限で止まり、12/12 の始めに仕上げた）

**スプリント7**：12/10〜12/12 23:00（ゴール「サーバーレス版の完成と比較表 (2回目) およびプロジェクトの完了」）。

## いまの状態

- **main**：b4ad183（[PR #135](https://github.com/Hayato-F110/ecu-sec-3tier/pull/135) のマージのあと）。元の場所は main。AWS のリソースは作っていない
- 完了（12/11）：SC3-83（[PR #133](https://github.com/Hayato-F110/ecu-sec-3tier/pull/133)）・SC3-75（[PR #134](https://github.com/Hayato-F110/ecu-sec-3tier/pull/134)）・SC3-81（[PR #135](https://github.com/Hayato-F110/ecu-sec-3tier/pull/135)）
- バックログに置いた：SC3-85（DynamoDB 版の読み取りのくり返し）・SC3-86（偽のプロバイダでは `/api/*` の要求の設定の誤りを見つけられない。SC3-23 が先（Blocks））
- **`.github/dependabot.yml` を Dependabot が読めない**（「YAML aliases are not supported」。`&weekly`・`*weekly`）。main にも同じ書き方がある

| 課題 | ブランチ・作業場所 | 状態 | 次 |
| --- | --- | --- | --- |
| SC3-22 | `feature/SC3-22-repository`（`.claude/worktrees/SC3-22`）。c59dabf が先頭（push 済み） | [PR #136](https://github.com/Hayato-F110/ecu-sec-3tier/pull/136)。API のテストは a34ca96 で PostgreSQL 1603・DynamoDB 1553 件通過。CI の infra の仕事が lock file の h1 不足で落ち、c59dabf で直した。**main とぶつかっている**（[PR #135](https://github.com/Hayato-F110/ecu-sec-3tier/pull/135) で変わった `hooks.xml` の件数の行） | origin/main を取り込む（`hooks.xml` を全体のテストで数え直す）→ CI が緑か確かめる → PR の説明（`tmp/pr-body-sc3-22.md`）に先頭のコミットの行と、c59dabf の直しの証拠の行（戻すと落ちるテスト：`tests/infra/guardrails.test.mjs` の「infra/serverless の lock file に、各プロバイダの h1 が Linux と Windows の分ある」）を足す → マージの判断をオーナーに聞く |
| SC3-23 | `feature/SC3-23-web-front-module`（`.claude/worktrees/SC3-23`） | [PR #137](https://github.com/Hayato-F110/ecu-sec-3tier/pull/137)（1つ目：部品にまとめる）。部品 13・従来型 34・`tests/infra` 125 件通過。直しの証拠の表あり。57f5a9f の CI は ci-ok まで緑、Dependabot の設定の確かめだけ赤 | `.github/dependabot.yml` の `&weekly`・`*weekly` をやめて各項目に書く（使い回しの書き方があれば落ちるテストを先に足す）→ 直しの証拠の表を直す → マージの判断をオーナーに聞く。#136 とあとにマージする方で `ci.yml`・`ci.expected.json` のぶつかりを直す → 2つ目（サーバーレスの `web.tf` が部品を呼ぶ・決めた印を SSM に置く・API で `X-Origin-Verify` を確かめる。テストから）→ `/aws-session` |

## 次にやること（12/12）

1. PR #136 のぶつかりを直し、CI とマージの判断（オーナー）
2. PR #137 の Dependabot の設定の直しと、マージの判断（オーナー）
3. SC3-23 の2つ目 → SC3-22 と合わせて `/aws-session`、apply（オーナーの承認）、確かめ、destroy、比較表
4. スプリントの残り（どれも期限 12/12）：SC3-67・70・41・28・59・62・63・36・51・55・69・56・47・24
5. スプリントの最終日なので、1日の終わりに `/design-decisions` と `/retro`

## オーナーにお願いすること

- [PR #136](https://github.com/Hayato-F110/ecu-sec-3tier/pull/136)・[PR #137](https://github.com/Hayato-F110/ecu-sec-3tier/pull/137) のマージの判断（直しの証拠の表で）
- AWS の apply の承認（plan と費用の表を出してから、返事の文で）

## つまずき防止のメモ

- **lock file は Linux と Windows の両方の h1 を入れる**（`terraform providers lock -platform=linux_amd64 -platform=windows_amd64`）。Windows の分だけだと CI でだけ落ちる
- **偽のプロバイダでは、管理された設定の data の id は空のまま**（`defaults` も効かない）。override_resource も設定の値は変えない
- **元の場所で古い版を取り出すと、Hook と設定も古い版になる**（SC3-82）。テストが終わったらすぐ main に戻す
- リンクはプロジェクトの根からの相対で書く（SC3-84）
- Windows のプログラムには `C:/…` の形で場所を渡す（SC3-75 の Hook が `/c/…` を止める）
- PR のマージの前に、PR の説明の「実施したテスト」の表に先頭のコミットを書く（guard-merge-head）。説明の書き直しとマージは別の呼び出しにする
- **DynamoDB で全部のテストを流すと約26分**。裏で流す。DynamoDB Local は `docker compose --profile dynamodb up -d dynamodb`（PC の側は 8001 番）
- **作業場所には環境変数のファイルがない**ので、API のテストは元の場所でそのコミットを取り出して流す
- 作業場所の上流のブランチが origin/main になっていることがある。push は送り先を書く
- Windows で `-filter` を付けた `terraform test` は 0 件で通ってしまう。付けない
- Terraform は PowerShell から `C:\Users\hayat\AppData\Local\Microsoft\WinGet\Packages\Hashicorp.Terraform_Microsoft.Winget.Source_8wekyb3d8bbwe\terraform.exe` で呼ぶ
- 画面のテスト（Vitest）は PowerShell で `Set-Location 'C:\…\frontend'`（大文字の C:）してから流す
- `cd` は単独で、ほかの道具と並べずに呼ぶ。検査の出力は `tmp/` の新しい名前のファイルに書いてから読む
