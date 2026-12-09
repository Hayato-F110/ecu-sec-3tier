# 引き継ぎ

最終更新：2026-12-09 17:36 +0900（Day 18 の `/end-day`）

**スプリント6は 12/9 で終わり。次はスプリント7のプランニング**（オーナーが、バックログから入れる課題を決める。スクラムガイド 2020「Sprint Planning」）。終わらなかった SC3-22・SC3-23 はバックログへ戻る見込み（いつ行うかはプランニングで決める）。

## いまの状態

- **main**：75816a9（[PR #125](https://github.com/Hayato-F110/ecu-sec-3tier/pull/125) をマージしたあと）。AWS のリソースは作っていない
- **SC3-22**（ブランチ `feature/SC3-22-repository`、作業場所 `.claude/worktrees/SC3-22`、3dc1651 まで push 済み。PR はまだ）。作業の一覧（12/9 の終わり）：

| # | 作業 | 状態 | メモ |
| --- | --- | --- | --- |
| 1 | 読み書きの層の切り出し・DynamoDB 用の層・両方の保存先で流す仕組み・`DB_BACKEND`・Lambda の入口・Terraform（`infra/serverless/`） | 済み | |
| 2 | a4f4d05 の DynamoDB の失敗（61件）の仕分けと直し | 済み | 247dab7・3dc1651 |
| 3 | 3dc1651 の PostgreSQL の全部のテスト | **34件が落ちた** | 同時の操作のテスト（`test_api_master.py`・`test_api_users.py`）だけ。どれも `TypeError: Api.__init__() missing 1 required positional argument: 'repo'`。仮説：同時の操作のテストが `Api` を古い形で作っている。確かめ方：その道具の `Api(` の呼び方を `backend/tests/conftest.py` と見比べる。結果 `tmp/sc3-22-all-3dc1651-postgres.txt` |
| 4 | 3dc1651 の DynamoDB の全部のテスト | 実行中（12/9 の終わり） | 結果 `tmp/sc3-22-all-3dc1651-dynamodb.txt` |
| 5 | `/code-review` の1回目 | 済み | 指摘の仕分けは `docs/test-plans/SC3-22.md`「レビュー1回目で残したこと」 |
| 6 | レビュー1回目の直し（確定のときの `TooLarge` → 422、DynamoDB Local の設定 `DYNAMODB_LOCAL`、同じ時刻・版の確かめ（ConditionCheck）、IAM の `ConditionCheckItem`、監査ログの表の権限の検査、S5 の書き直し） | コミット済み（5b8b7c2。push はまだ） | ruff と DB の要らないテスト 27件は通った。`node --test tests/infra/` 130件は通った |
| 7 | CI の DynamoDB の仕事（`.github/workflows/ci.yml`） | まだコミットしていない | 件数 `MIN_DDB` が見本の文字のまま。4 の結果（流した件数）で埋め、`UPDATE_CI_EXPECTED=1` で `tests/ci/ci.expected.json` を作り直す |
| 8 | 6・7 のあと、新しいコミットで両方の保存先の全部のテスト | まだ | |
| 9 | `/code-review` の2回目（上限2回）と PR（仕分け・テストの記録） | まだ | |
| 10 | `/aws-session`、apply（オーナーの承認）、M1〜M5、destroy | まだ | |

- **元の場所**は、テストのために 3dc1651 を取り出したまま（detached）。DynamoDB の全部のテストが流れ終わったら `git switch main` と `git pull --ff-only`（別の呼び出しで）
- **SC3-24**：design-decisions（スプリント6の節）・ふりかえり・devlog・引き継ぎは、この日の `/end-day` の PR でマージする。ふりかえりはオーナーが更新する可能性がある（そのときは文書だけの PR で直す）
- **SC3-83・SC3-84**：オーナーが作り、Claude が中身を書いた（バックログ。親 SC3-65）

## 次にやること

1. SC3-22 の上の表の 3（34件）を直し、4 の結果を読む
2. 表の 7 をコミットし、8 から順に進める
3. ふりかえりの O3（CI の 30 分に入らない）は、別の仕事（上限 45 分）で同時に流す形にした。CI で実際の時間を確かめる
4. `/code-review` を2回（守りに関わる）、PR。そのあと `/aws-session`、apply（承認）、確かめ、destroy
5. SC3-23：比較表を README に

## オーナーにお願いすること

- ふりかえり（`docs/retro/sprint-6.md`）の確認と承認
- `tmp/` の片付けの承認（消す候補 67 件の一覧：`tmp/tmp-delete-list-1209.txt`）
- スプリント7のプランニング（入れる課題を決める）
- SC3-22 の AWS の apply の承認（plan と費用の表を出してから、返事の文で）

## つまずき防止のメモ

- **リンクはプロジェクトの根からの相対で書き、出す前に `test -f` で確かめる**（12/9 に再発。SC3-84）
- **DynamoDB で全部のテストを流すと2〜3時間かかる**。裏で流し、`--durations` で遅いものを見る。DynamoDB Local は `docker compose --profile dynamodb up -d dynamodb`（PC の側は 8001 番）
- **作業場所には環境変数のファイルがない**ので、API のテストは元の場所でそのコミットを取り出して流す
- **作業場所の上流のブランチが origin/main になっていることがある**。push は `git push origin <ブランチ>:refs/heads/<ブランチ>` で送り先を書く
- **作業場所を別の作業場所の中に作らない**（12/9。`git worktree add` は元の場所から呼ぶ）
- **PR を出す前・マージを勧める前に、PR の先頭のコミットが手元で流した版と同じか確かめる**（guard-merge-head が止める）
- **AWS の apply は、オーナーの返事の文で承認を受けてから**。destroy にも plan と同じ `-var` が要る。手順は `/aws-session`
- **Windows で `-filter` を付けた `terraform test` は、0 件で通ってしまう**。付けない。`-chdir` は PowerShell では引用符で囲む
- Terraform は PowerShell から `C:\Users\hayat\AppData\Local\Microsoft\WinGet\Packages\Hashicorp.Terraform_Microsoft.Winget.Source_8wekyb3d8bbwe\terraform.exe` で呼ぶ
- 画面のテスト（Vitest）は PowerShell で `Set-Location 'C:\…\frontend'`（大文字の C:）してから流す
- `cd` は単独で呼ぶ。検査の出力は `tmp/` の新しい名前のファイルに書いてから読む（パイプにつながない）
