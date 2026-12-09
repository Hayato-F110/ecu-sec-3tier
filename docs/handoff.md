# 引き継ぎ

最終更新：2026-12-08 17:52（Day 17 の `/end-day`）

**次は Day 18（12/9。スプリント6の3日目・最終日。ゴール「サーバーレス版の完成と比較表」）**。Day 17 の完了条件「比較表が README にある」（SC3-23）はまだ。最終日なので `/design-decisions` と `/retro` も行う。

## いまの状態

- **main**：79f6115（[PR #123](https://github.com/Hayato-F110/ecu-sec-3tier/pull/123) をマージしたあと）
- **完了（12/8）**：SC3-78（[PR #118](https://github.com/Hayato-F110/ecu-sec-3tier/pull/118)）、SC3-27（[PR #121](https://github.com/Hayato-F110/ecu-sec-3tier/pull/121)）、SC3-80（[PR #122](https://github.com/Hayato-F110/ecu-sec-3tier/pull/122)）、SC3-77（[PR #123](https://github.com/Hayato-F110/ecu-sec-3tier/pull/123)）。AWS のリソースは作っていない
- **SC3-22**（ブランチ `feature/SC3-22-repository`、作業場所 `.claude/worktrees/SC3-22`、cf58c57 まで push 済み。PR はまだ）
  - 進める順番の1（読み書きの層の切り出し）：API のファイルから DB を直に触る行はなくなった。98363ed・4e560b7 は API のテスト 1388 件が通った。**78d88e0 の結果は未確認**（`tmp/sc3-22-api-78d88e0.txt`）
  - DynamoDB Local 3.3.2 を compose に足した（cf58c57。`docker compose --profile dynamodb up -d dynamodb`、PC の側は 8001 番）
  - 順番の2（DynamoDB 用）・3（Lambda の入口と Terraform）・4（AWS での確かめ）は未着手
- **元の場所**は、テストのために 78d88e0 を取り出したまま（detached）
- **SC3-81・SC3-82**：作った（バックログ。最後のふりかえりで扱う）

## 次にやること

1. 78d88e0 のテストの結果を見る。通ったら、元の場所を main に戻して `git pull --ff-only`
2. compose の検査で、確かめていない2通り（`-disableTelemetry`・`-inMemory` を外すと落ちるか）を確かめる（コメントにも同じ文字があるので、置き換える場所を指定する）
3. SC3-22 の順番の2：DynamoDB 用の読み書きの層。読み書きの層は今の入れ物（ECU・版など）を返し、`commit` で変わった中身を条件つきの取引でまとめて書く方針。テストの準備（`tests/api_helpers.py`）は、テストごとに表を作り直す形にする
4. SC3-23：比較表を README に
5. スプリントの最終日の `/design-decisions`・`/retro`

## オーナーにお願いすること

- SC3-22 の AWS の apply の承認（plan と費用の表を出してから、返事の文で）。順番の3が終わってから
- 片付けの承認（`/retro` のとき）：マージ済みの作業場所 SC3-27・SC3-77・SC3-78・SC3-80（`tmp/` の記録があり、`--force` なしでは消せない）と、手元のブランチ `feature/SC3-79-terraform-ask`（`-D` が要る）

## つまずき防止のメモ

- **作業場所には環境変数のファイルがない**ので、API のテストは元の場所でそのコミットを取り出して流す（12/8 にも作業場所で流して落ちた）
- **作業場所の上流のブランチが origin/main になっていることがある**。push は `git push origin HEAD:refs/heads/<ブランチ>` で送り先を書く
- **`docker compose config` は profile を選ばなくても全部のサービスを出す**（`profiles` の値で見分ける）
- **PR を出す前・マージを勧める前に、PR の先頭のコミットが手元で流した版と同じか確かめる**（guard-merge-head が止める。マージは `--match-head-commit`）
- **AWS の apply は、オーナーの返事の文で承認を受けてから**。destroy にも plan と同じ `-var` が要る。手順は `/aws-session`
- **1つのコミットにまとめて取り込んだ PR のブランチは `git branch -d` で消せない**。中身が同じことを確かめ、承認をもらって消す
- **Windows で `-filter` を付けた `terraform test` は、0 件で通ってしまう**。付けない
- Terraform は PowerShell から `C:\Users\hayat\AppData\Local\Microsoft\WinGet\Packages\Hashicorp.Terraform_Microsoft.Winget.Source_8wekyb3d8bbwe\terraform.exe` で呼ぶ
- 画面のテスト（Vitest）は PowerShell で `Set-Location 'C:\…\frontend'`（大文字の C:）してから流す
- `cd` は単独で呼ぶ。検査の出力は `tmp/` の新しい名前のファイルに書いてから読む。コマンドの中に環境変数のファイルの名前を書くと、Hook に止められる
