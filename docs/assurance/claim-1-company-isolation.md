# 主張1：会社ごとのデータ分離

## 主張

サプライヤ A の利用者は、サプライヤ B のデータを、どの API からも読めず、変えられず、あることも分からない。

範囲：ローカルの3層（FastAPI ＋ PostgreSQL）の API。AWS の構成（Phase 3・4）は、その構成で同じテストを流してから、この文書に足す。

## 要求

| # | 要求 | 出典 |
| --- | --- | --- |
| R1 | すべての API で、ログインした人の会社でデータを絞り込む（コメントも同じ） | [CLAUDE.md](../../CLAUDE.md) 守りの決まり1、[仕様](../spec.md)「会社ごとのデータ分離」 |
| R2 | 他社のデータには 404 を返し、存在しない番号と区別できない。例外：メーカー用で URL に ECU の番号がある API（確認完了・修正依頼の1つ）は、サプライヤを ECU を探す前に 403 で断る（他社でも存在しない番号でも同じ 403） | 守りの決まり2、例外は[仕様](../spec.md)「会社ごとのデータ分離」（2026-11-28 にオーナーが決めた） |
| R3 | 新しい API には、他社の利用者で 404（上の例外の API だけは 403）になるテストを同じ PR に入れる | 守りの決まり7 |

## 要求とテスト

| 要求 | テスト（`backend/tests/`） | 確かめること |
| --- | --- | --- |
| R1 | `test_permissions.py::test_list_is_exactly_own_company_ecus` | 一覧が自社の分とちょうど同じ |
| R1 | `test_permissions.py::test_query_parameters_do_not_widen_scope` | 問い合わせに他社の番号を付けても範囲が広がらない |
| R1 | `test_permissions.py::test_extra_headers_do_not_change_anything` | ヘッダーの書き換えで変わらない |
| R1 | `test_permissions.py::test_extra_claims_in_token_are_ignored` | トークンに足した会社・役割を使わない |
| R1 | `test_permissions.py::test_extra_fields_in_draft_body_are_422_and_change_nothing` | 下書きの保存の本文に他社の番号を入れると 422 で、何も変わらない |
| R1 | `test_permissions.py::test_extra_fields_in_other_write_bodies_are_422` | 下書き以外の書き込み（申請・承認・差し戻し・確認・コメント・既読）でも同じ |
| R1 | `test_api_comments.py::test_other_company_cannot_reach_comments` | コメントも会社で分ける |
| R1・R2 | `test_api_comments.py::test_foreign_parent_looks_the_same_as_missing` | 本文に番号（回答する質問の番号）を入れる API で、他社の質問と存在しない番号が同じ応答になる |
| R1・R2 | `test_permissions.py::test_other_company_data_is_404_on_every_route_with_ids` | URL に番号を持つ全部の API（9つ）で、他社は 404（8つ）か、例外の 403（1つ）。DB は変わらない |
| R2 | `test_permissions.py::test_foreign_status_is_403_only_for_oem_routes` | 403 の例外が、メーカー用の API だけ |
| R2 | `test_permissions.py::test_other_company_looks_the_same_as_missing` | 他社と存在しない番号で、状態・本文が同じ |
| R2 | `test_api_ecus.py::test_other_company_any_role_any_state_is_404` | 対策状況の取得と下書きの保存の2つの API で、役割と版の状態によらず 404 |
| R3 | `test_permissions.py::test_every_route_is_in_permission_table` | 権限の表にない API があると落ちる |
| R3 | `test_permissions.py::test_routes_with_ids_say_how_to_reach_other_company_data` | URL に番号を持つ API に、他社で試す方法がないと落ちる |

## テスト自体の妥当性

残す実行と同じ中身の `backend`（下の「実施」のハッシュ）で、守りを1つずつ外して、狙ったテストが落ちることを確かめた（2026-12-01、手元。PostgreSQL 18、Python 3.14。外す前は、下のテストを含む12種類71件が通った）。13通りすべてで落ちた。

| 外した守り | 落ちたテスト | 落ちた件数 |
| --- | --- | --- |
| 1つの ECU を取る所の会社の条件 | `test_other_company_data_is_404_on_every_route_with_ids` | 9件中5件 |
| 同上 | `test_other_company_looks_the_same_as_missing` | 9件中5件 |
| 同上 | `test_other_company_any_role_any_state_is_404` | 12件中12件 |
| コメントの会社の条件 | `test_other_company_cannot_reach_comments` | 12件中12件 |
| 同上 | `test_other_company_data_is_404_on_every_route_with_ids` | 9件中3件 |
| 一覧の会社の条件 | `test_list_is_exactly_own_company_ecus` | 6件中6件 |
| 同上 | `test_query_parameters_do_not_widen_scope` | 4件中1件（一覧の API。ほかの3件は番号を指定する API なので、この守りでは落ちない） |
| 下書きの余計な欄を断る設定 | `test_extra_fields_in_draft_body_are_422_and_change_nothing` | 1件中1件 |
| 申請・承認の余計な欄を断る設定 | `test_extra_fields_in_other_write_bodies_are_422` | 6件中2件 |
| 差し戻し・修正依頼・質問・既読の余計な欄を断る設定（4通り） | 同上 | 6件中1件ずつ |
| 回答する質問は同じ版だけ | `test_foreign_parent_looks_the_same_as_missing` | 1件中1件 |
| 権限の表の1行を消す | `test_every_route_is_in_permission_table` | 1件中1件 |
| サプライヤも呼ぶ API を 403 にする | `test_foreign_status_is_403_only_for_oem_routes` | 1件中1件 |
| 他社で試す方法を消す | `test_routes_with_ids_say_how_to_reach_other_company_data` | 9件中1件 |

（「13通り」は、余計な欄の4通りを1行にまとめる前の数。）

実装の前に落ちたこと（当時の版）：コメントの API は77件のうち76件が落ちた。「他社の親と、ない番号で同じ応答」は、API がないとどちらも同じ 404 になり、はじめ落ちなかったので、状態の番号（422）も比べる形に直して落ちることを確かめた（[PR #51](https://github.com/Hayato-F110/ecu-sec-3tier/pull/51)）。一覧の問い合わせの書き換えのテストも、はじめは全社の一覧どうしを比べていて落ちず、直した（[PR #31](https://github.com/Hayato-F110/ecu-sec-3tier/pull/31) の `c64acd3`）。

`test_extra_headers_do_not_change_anything`・`test_extra_claims_in_token_are_ignored` は、実装がその値を読まないので、守りを外しても落ちない（今後、読む実装が足されたときの見張り）。

## 実施

| 項目 | 値 |
| --- | --- |
| コミット | `0ccd1719990cdb662d7ba02a777bd97c5a8298ef`（main） |
| `backend` のハッシュ | `0c5ac3837a7b834cc63c4561e02b62bff8feaf23` |
| 環境 | ubuntu-24.04、Python 3.14.10、PostgreSQL 18.7 |
| 件数と結果 | API 全体 752件、上の表の14種類は77件。失敗0、飛ばし0 |
| CI の実行 | [46608656086](https://github.com/Hayato-F110/ecu-sec-3tier/actions/runs/46608656086) |
| 結果のファイルの SHA-256 | 下の「結果のファイル」（13個） |
| 取り直して同じだったか | 同じ（2026-12-01。13個の全ファイルが一致） |

リリースに付けて残した（2026-12-02、オーナーが承認）：[assurance-claim1-2026-12-01](https://github.com/Hayato-F110/ecu-sec-3tier/releases/tag/assurance-claim1-2026-12-01)。タグはコミット `0ccd171` に付けた。添付は下の13個を、中身を変えずに「フォルダ名.ファイル名」に名前を変えたもの（`env.txt` が3つあるため）と、`SHA256SUMS.txt`。添付を取り出し直し、13個すべてが下の表の SHA-256 と同じことを確かめた（2026-12-02）。

### 結果のファイル

| ファイル | SHA-256 |
| --- | --- |
| `results-api/api.txt` | `3f67c4e6b866228b319f7c153ee3f8fa98e830a80e3b88598a45b2158b72b3d7` |
| `results-api/api.xml` | `0150867826848baf7eaa0b494863027c52a85755c1acd3580553912f8f7bbb22` |
| `results-api/ci.txt` | `05711f95021d2008ace6ee4eafd6d75b9cd8b6f958686d6eb39348a0bad5cca7` |
| `results-api/ci.xml` | `6c6380b6dd2deaa771dcc4c598c7d13bc38a8392f72b21aeccf36b1bb9860ef3` |
| `results-api/env.txt` | `eb8d9b4d124bf2b84352fe1b521bfbcb5f3306ecb2e01512af41a018c4f2b2d6` |
| `results-hooks/compose.txt` | `61c7801f433ba35ba574e50c3a3eba52fe62f2f867de17483c7e2ae34de450ae` |
| `results-hooks/compose.xml` | `4b3acc089c1123b094059702f6651d4358668f7b4089bcdf14dca882e147216b` |
| `results-hooks/env.txt` | `c3cefdfb66fa82306368f01236ddc6bab5137a51e7b699d354c946629383da34` |
| `results-hooks/hooks.txt` | `af562c87e34f801f100354c413245f90ee7e12ea5bac9134b262a5d63af51e16` |
| `results-hooks/hooks.xml` | `ae7657c307a3798e24247473716f5bc13742bb4da6ec71f19f11287c5233bebe` |
| `results-web/env.txt` | `73ab0e577806c9ea7516ba68f2855e9fcb75e06fa887aea4f4c0535635d2f5c5` |
| `results-web/web.txt` | `c490cbe0b72c59f4ee3c13e6eecf9d41a20d206d67028430e656290102635226` |
| `results-web/web.xml` | `b3c3aba19760b775fc6e7626c93ba0dc9a0c538e7749095311baf04e45468d58` |

### NG から OK まで

| NG になったもの | NG の実行 | 原因 | 直したコミット | OK の実行 |
| --- | --- | --- | --- | --- |
| CI の検査が、失敗・飛ばし・秘密の値の出力を赤にすること | [46606469328](https://github.com/Hayato-F110/ecu-sec-3tier/actions/runs/46606469328) | わざと落とした（[PR #68](https://github.com/Hayato-F110/ecu-sec-3tier/pull/68)） | `8ad5f74`（戻した） | [46607353791](https://github.com/Hayato-F110/ecu-sec-3tier/actions/runs/46607353791)（`873a1fb`） |
| 秘密の値の断片が、記録と結果のファイルに残った（使い捨ての値） | [46606469328](https://github.com/Hayato-F110/ecu-sec-3tier/actions/runs/46606469328) | 本物の不具合：縮めて出た値の断片（先頭12文字・末尾13文字）を見つけられなかった。上のわざと落とした実行で見つけ、`tests/ci/` のテスト3件で再現した | `873a1fb` | [46607353791](https://github.com/Hayato-F110/ecu-sec-3tier/actions/runs/46607353791)（`873a1fb`） |

データ分離のテストそのものは、この実行では NG になっていない。開発のときの NG と直しは、上の PR の表にある。

## AI の見落としへの対策

- 別の AI のレビュー：守りに関わる PR は `/code-review` を2回まで行い、security-reviewer が読むだけで確かめる。指摘の仕分けは PR に残す（[PR #31](https://github.com/Hayato-F110/ecu-sec-3tier/pull/31)・[PR #49](https://github.com/Hayato-F110/ecu-sec-3tier/pull/49)・[PR #51](https://github.com/Hayato-F110/ecu-sec-3tier/pull/51)・[PR #68](https://github.com/Hayato-F110/ecu-sec-3tier/pull/68)）
- 独立した実行：CI は、書いた AI の手元とは別の機械で、コミットした版だけを流す。結果の件数・飛ばしたテスト・上の表のうち2つ（URL に番号を持つ API の2つ）と、権限の表のテストの件数を `tools/ci/report.py` が確かめる
- オーナーの承認：テストの一覧と、最後のレビューのあとの直しは、オーナーが決める

## 残るリスク

| リスク | 受け入れた理由 | 見直すとき |
| --- | --- | --- |
| 応答の時間の差から他社のデータの有無が分かるかは、測っていない | 揺れが大きく、判定が安定しない | AWS の構成でテストを流すとき |
| データ分離を DB の側（行ごとの権限）では守っていない。API に穴があると、DB では止まらない | 計画書の範囲は API での絞り込み。権限の表の突き合わせで、API の足し忘れを見つける。ただし、DB のユーザーの権限は SC3-27 で絞る | 計画書の範囲を変えるとき、AWS の構成でテストを流すとき |
| ヘッダー・トークンの書き換えのテスト2つは、守りを外しても落ちない（上の「テスト自体の妥当性」） | 実装がその値を読まないので、外す守りがない | その値を読む実装を足すとき |
| URL の番号でない番号（本文の番号）を全部の API で自動で数える仕組みはない | いまは回答する質問の番号と対策項目（全社共通）の番号だけ | 番号を受け取る API を足すとき（[仕様](../spec.md)「会社ごとのデータ分離」） |
| Day 1〜8 は、1件ごとの結果と NG の経過が残っていない | 当時の環境を再現しても「当時流した」証拠にならない（[枠の文書](README.md)） | 見直さない（2026-12-01 にオーナーが決めた） |
