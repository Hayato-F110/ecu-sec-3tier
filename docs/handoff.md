# 引き継ぎ

最終更新：2026-12-07 21:30（Day 16 の `/end-day`）

**次は Day 17（12/8。スプリント6の2日目。ゴール「サーバーレス版の完成と比較表」）**。Day 17 の完了条件は「比較表が README にある」（`docs/schedule.md`）。

## いまの状態

- **main**：a804e28（[PR #117](https://github.com/Hayato-F110/ecu-sec-3tier/pull/117) をマージしたあと）
- **完了（12/7）**：SC3-20（[PR #115](https://github.com/Hayato-F110/ecu-sec-3tier/pull/115)）、SC3-79（[PR #117](https://github.com/Hayato-F110/ecu-sec-3tier/pull/117)）。AWS は destroy 済み
- **SC3-78**（[PR #118](https://github.com/Hayato-F110/ecu-sec-3tier/pull/118)、作業場所 `.claude/worktrees/SC3-78`）：テストだけの版 9bbb117 の CI は NG（実行 47785639665。落ちたことを確かめた）。直しの版 bdc68c7 は未 push。PR の本文の下書きは `tmp/sc3-27-1207/pr-sc3-78.md`（NG_URL・OK_URL が仮の文字のまま）
- **SC3-27**（作業場所 `.claude/worktrees/SC3-27`、未 push 4343588）：レビュー2回目（最後）の指摘9件が未着手。元の作業場所は f03aa61 を取り出したまま（DB のテスト用）
- **SC3-22**：設計案はマージ済み（[PR #114](https://github.com/Hayato-F110/ecu-sec-3tier/pull/114)）。実装は未着手

## 次にやること

1. SC3-78：main（#117 を含む）を取り込み、`hooks.xml` の最低件数を JUnit で数え直す → push → OK の実行 → PR の本文の NG_URL・OK_URL を埋めて `gh pr edit --body-file` → 直しの証拠の表でオーナーにマージを聞く
2. SC3-27：レビュー2回目の指摘9件を直す（仕分けの案は下）。守りを外す確かめの m3（`NOINHERIT` の文が2か所）の文を直して流し直す → push → PR。最後のレビューのあとの直しなので、直しの証拠の表を書き、マージはオーナーが決める
3. SC3-22：サーバーレス版の実装（Day 16 の続き）
4. Day 17：画面の接続と、Phase 3 との比較表（README）

### SC3-27 のレビュー2回目の指摘（すべて「直す」の案）

1. CI の api の仕事に `POSTGRES_APP_USER`・`POSTGRES_APP_PASSWORD` がない（DB が起動しない。必須）
2. verify が PUBLIC・列・シーケンス・DB の権限を見ない → `has_*_privilege` で実際の権限を見る。PUBLIC から REVOKE
3. ALTER ROLE で CONNECTION LIMIT・VALID UNTIL・SET が戻らない
4. RoleError に SQLSTATE と主な文を入れる
5. パスワードが印字できる ASCII 以外なら止める（SCRAM が合わないため）
6. `test_apply_refuses_admin_or_owner_roles` の前に `DROP ROLE IF EXISTS`
7. パスワードを隠すテストが SQL の失敗の道を通らない → 予約の名前 `pg_…` を使う
8. compose の検査が `${POSTGRES_APP_PASSWORD:-${POSTGRES_PASSWORD}}` や `env_file` を通す
9. CLAUDE.md の DB のコマンドに `uv run python -m app.db_roles` を足す

## オーナーにお願いすること

- 手元のブランチ `feature/SC3-79-terraform-ask` の削除の承認（PR #117 は1つのコミットにまとめて取り込まれたので、`git branch -d` では「取り込まれていない」と断られる。中身は main と同じことを確かめた。`-D` は承認が要る）
- SC3-78・SC3-27 の PR のマージの判断（出したときに聞く）

## つまずき防止のメモ

- **1つのコミットにまとめて取り込んだ PR のブランチは `git branch -d` で消せない**。中身が同じことを確かめ、承認をもらって消す
- **PR を出す前・マージを勧める前に、PR の先頭のコミットが手元で流した版と同じか確かめる**（`gh pr view N --json headRefOid`、マージは `--match-head-commit`）
- **AWS の apply は、オーナーの返事の文で承認を受けてから**（12/7 に承認の前に始めた）
- **destroy にも plan と同じ `-var` が要る**。手順は `/aws-session`
- **`ci.yml` を変える PR を gh でマージできない**ときは、main をブランチに取り込んで git で push してからマージする
- **Windows で `-filter` を付けた `terraform test` は、0 件で通ってしまう**。付けない
- Terraform は PowerShell から `C:\Users\hayat\AppData\Local\Microsoft\WinGet\Packages\Hashicorp.Terraform_Microsoft.Winget.Source_8wekyb3d8bbwe\terraform.exe` で呼ぶ
- 作業場所（worktree）には `.env` がないので、API の全体は元の作業場所でそのコミットを取り出して流す
- 画面のテスト（Vitest）は PowerShell で `Set-Location 'C:\…\frontend'`（大文字の C:）してから流す
- `cd` は単独で呼ぶ。検査の出力は `tmp/` の新しい名前のファイルに書いてから読む
- 守りを外す確かめの道具は、ヒアドキュメントで書かずファイルにする（バックスラッシュがつぶれる）
