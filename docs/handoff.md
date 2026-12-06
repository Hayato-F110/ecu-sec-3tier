# 引き継ぎ

最終更新：2026-12-05 17:31（5時間の使用量が 94% になったため、`/end-day` で区切った）

**明日（12/6）はスプリント5の最終日**。作業のあと `/design-decisions` と `/retro` を行う（スプリントは 12/6 23:00 まで）

## いまの状態

- スプリント5（12/4 07:08〜12/6 23:00）。ゴール「AWS 従来型が完成し、DynamoDB のキー設計ができる」。12/5 に終わらなかった課題の期限は、オーナーの指示で 12/6 にした（SC3-5・17・20・27・33・36・41・67・69）
- **完了（12/5）**：SC3-19・SC3-21・SC3-71・SC3-72。AWS は 16:54〜16:57 に destroy し、消し残しは 13 種類すべて 0
- **SC3-20**：[PR #102](https://github.com/Hayato-F110/ecu-sec-3tier/pull/102)（`feature/SC3-20-cloudfront`、`.claude/worktrees/SC3-20`）。オーナーの許可で 12/5 にマージ済み（a74e88c）。残り：AWS での確かめ M0〜M9（apply の承認が要る。`app_git_ref` は SC3-33 のマージのあとの main のコミット）。Jira は「進行中」のまま
- **SC3-33**：`feature/SC3-33-no-store`（`.claude/worktrees/SC3-33`、push 済み）。設計案 [docs/test-plans/SC3-33.md](test-plans/SC3-33.md) はオーナーが承認済み（ブランチの中）。次はテストを先に書く（`backend/tests/test_cache_control.py`）→ 赤を確かめる → pure ASGI の middleware → `/code-review`（API の守りなので2回まで）→ PR。**SC3-20 の apply の前にマージする**
- **SC3-17**：`feature/SC3-17-csv`（`.claude/worktrees/SC3-17`）。CI の件数（api.xml=1367・test_permission_table=120）の変更がコミットされていない。`tests/ci` の検査は、出力先の `tmp/` がその作業場所になく失敗した（中身は未確認）。次は検査を流し直す → コミット → `/code-review`（2回まで）→ PR の説明の下書き `tmp/pr-body-sc3-17c-1205.md` の API の欄を埋める → PR
- **SC3-27**：`feature/SC3-27-db-roles`（`.claude/worktrees/SC3-27`、12/2 の途中のコミット 49d83e1）。`.env` の2行（`POSTGRES_APP_USER=ecu_sec_api`・`POSTGRES_APP_PASSWORD`）は 12/4 にオーナーが足し、件数の確かめも済んでいる。残りは Claude の作業：main の取り込み → 守りを外す確かめ・全体の検査 → `/code-review`（2回まで）→ PR。説明の「RDS でも同じ分け方」も残る

## 次にやること

1. `/aws-session 開始`（クレジットの確認。12/5 の請求は $0.00、月末の予想 $0.08。反映が最大 24 時間遅れるので、もう一度見る）
2. SC3-17 の CI の件数を、検査を流し直してからコミット（SC3-33 の前でも後でもよい）
3. SC3-33 を実装して PR・マージ
4. SC3-20 の M0〜M9（apply の承認 → 確かめ → destroy）。M6 で CloudFront を通した API の応答に `Cache-Control: no-store` があることも見る
5. SC3-17 の PR
6. スプリントの最後：`/design-decisions` → `/retro`
7. 承認をもらって片付け：SC3-19 の作業場所、マージ済みのブランチ（`feature/SC3-19-infra`・SC3-21・`feature/SC3-19-aws-results`・`feature/SC3-20-cloudfront`・`feature/SC3-20-handoff-1205`・`feature/SC3-20-handoff-main-1205`）と作業場所 `.claude/worktrees/SC3-20`、`tmp/plan-1205-1625.bin`

## オーナーにお願いすること

- AWS の請求とクレジットの確認（`/aws-session` の始め）
- SC3-20 の apply の承認

## つまずき防止のメモ

- **destroy にも plan と同じ `-var` が要る**（`allowed_cidr` は文書用の 192.0.2.1/32 でよい）。手順は `/aws-session`
- **`ci.yml` を変える PR を gh でマージできない**（workflow の権限がない）ときは、main をブランチに取り込んで git で push してからマージする
- **lock file は Linux と Windows の両方のハッシュを持つ**。プロバイダを変えたら `terraform providers lock -platform=linux_amd64 -platform=windows_amd64`
- **Windows で `-filter` を付けた `terraform test` は、0 件で通ってしまう**。付けない
- Terraform は PowerShell から `C:\Users\hayat\AppData\Local\Microsoft\WinGet\Packages\Hashicorp.Terraform_Microsoft.Winget.Source_8wekyb3d8bbwe\terraform.exe` で呼ぶ
- 守りを外す確かめで、プロバイダが先に止める書き換え（同時に書けない引数など）は、テストの確かめにならない。テストの条件だけが落ちる書き換えにする（12/5）
- **止めた pytest が動き続けることがある**。止めたら `Get-CimInstance Win32_Process` で残りを確かめてから流し直す。DB を使うテストを2つ同時に流さない
- `python3` は Windows ではストアの入口。`uv run python` を使う
- コマンド・コミットのメッセージに状態ファイル・`.env` の文字があると、Hook `protect-secrets` が止める
- 画面のテスト（Vitest）は、ドライブ名が小文字の `c:` だと全部落ちる。PowerShell で `Set-Location 'C:\…\frontend'` してから流す
- `sed` は `\u` を大文字の指示と読む。文字の置き換えは編集の道具で
- `cd` は単独で呼ぶ。検査の出力は `tmp/` のファイルに書いてから読む（作業場所ごとに `tmp/` があるか確かめる）
