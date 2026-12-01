# 主張1：会社ごとのデータ分離

## 主張

サプライヤ A の利用者は、サプライヤ B のデータを、どの API からも読めず、変えられず、あることも分からない。

範囲：ローカルの3層（FastAPI ＋ PostgreSQL）の API。AWS の構成（Phase 3・4）は、その構成で同じテストを流してから、この文書に足す。

## 要求

| # | 要求 | 出典 |
| --- | --- | --- |
| R1 | すべての API で、ログインした人の会社でデータを絞り込む（コメントも同じ） | [CLAUDE.md](../../CLAUDE.md) 守りの決まり1、[仕様](../spec.md)「会社ごとのデータ分離」 |
| R2 | 他社のデータには 404 を返し、存在しない番号と区別できない | 守りの決まり2 |
| R3 | 新しい API には、他社の利用者で 404 になるテストを同じ PR に入れる | 守りの決まり7 |

## 要求とテスト

| 要求 | テスト（`backend/tests/`） | 確かめること |
| --- | --- | --- |
| R1 | `test_permissions.py::test_list_is_exactly_own_company_ecus` | 一覧が自社の分とちょうど同じ |
| R1 | `test_permissions.py::test_query_parameters_do_not_widen_scope` | 問い合わせに他社の番号を付けても範囲が広がらない |
| R1 | `test_permissions.py::test_extra_headers_do_not_change_anything` | ヘッダーの書き換えで変わらない |
| R1 | `test_permissions.py::test_extra_claims_in_token_are_ignored` | トークンに足した会社・役割を使わない |
| R1 | `test_permissions.py::test_extra_fields_in_draft_body_are_422_and_change_nothing` | 本文に他社の番号を入れると 422 で、何も変わらない |
| R1 | `test_api_comments.py::test_other_company_cannot_reach_comments` | コメントも会社で分ける |
| R1・R2 | `test_permissions.py::test_other_company_data_is_404_on_every_route_with_ids` | 番号を受け取る全部の API で、他社は 404。DB は変わらない |
| R2 | `test_permissions.py::test_other_company_looks_the_same_as_missing` | 他社と存在しない番号で、状態・本文が同じ |
| R2 | `test_api_ecus.py::test_other_company_any_role_any_state_is_404` | 役割と版の状態によらず 404 |
| R3 | `test_permissions.py::test_every_route_is_in_permission_table` | 権限の表にない API があると落ちる |
| R3 | `test_permissions.py::test_routes_with_ids_say_how_to_reach_other_company_data` | 番号を受け取る API に、他社で試す方法がないと落ちる |

## テスト自体の妥当性

| 確かめ | 結果 | 記録 |
| --- | --- | --- |
| 会社の条件を外す（1つの ECU を取る所） | `test_other_company_data_is_404_on_every_route_with_ids`・`test_other_company_looks_the_same_as_missing` の4件が落ちた | [PR #31](https://github.com/Hayato-F110/ecu-sec-3tier/pull/31) |
| 会社の条件を外す（一覧） | `test_list_is_exactly_own_company_ecus` の6件が落ちた | [PR #31](https://github.com/Hayato-F110/ecu-sec-3tier/pull/31) |
| 本文の余計な欄を断る設定を外す | `test_extra_fields_in_draft_body_are_422_and_change_nothing` が落ちた | [PR #31](https://github.com/Hayato-F110/ecu-sec-3tier/pull/31) |
| コメントの会社の絞り込みを外す | テストが落ちた（守りを18種類外し、すべてで落ちた） | [PR #51](https://github.com/Hayato-F110/ecu-sec-3tier/pull/51) |
| 実装の前に落ちる | コメントの API は77件のうち76件が落ちた | [PR #51](https://github.com/Hayato-F110/ecu-sec-3tier/pull/51) |
| 最初の赤で落ちなかったもの | 「他社の親と、ない番号で同じ応答」は、API がないとどちらも同じ 404 になり落ちなかった。状態の番号（422）も比べる形に直して落ちることを確かめた | [PR #51](https://github.com/Hayato-F110/ecu-sec-3tier/pull/51) |

`test_query_parameters_do_not_widen_scope`・`test_extra_headers_do_not_change_anything`・`test_extra_claims_in_token_are_ignored` は、実装がその値を読まないので、守りを外しても落ちない（今後、読む実装が足されたときの見張り）。

## 実施

| 項目 | 値 |
| --- | --- |
| コミット | `0ccd1719990cdb662d7ba02a777bd97c5a8298ef`（main） |
| `backend` のハッシュ | `0c5ac3837a7b834cc63c4561e02b62bff8feaf23` |
| 環境 | ubuntu-24.04、Python 3.14.10、PostgreSQL 18.7 |
| 件数と結果 | API 全体 752件、上の表の11種類は69件。失敗0、飛ばし0 |
| CI の実行 | [46608656086](https://github.com/Hayato-F110/ecu-sec-3tier/actions/runs/46608656086) |
| 結果のファイル（`api.xml`）の SHA-256 | `0150867826848baf7eaa0b494863027c52a85755c1acd3580553912f8f7bbb22` |
| 取り直して同じだったか | 同じ（2026-12-01。13個の全ファイルが一致） |

リリースへの添付はまだ行っていない（公開の操作なので、オーナーの承認をもらってから）。

### NG から OK まで

| NG になったもの | 実行 | 原因 | 直したコミット |
| --- | --- | --- | --- |
| CI の検査が、失敗・飛ばし・秘密の値の出力を赤にすること | [46606469328](https://github.com/Hayato-F110/ecu-sec-3tier/actions/runs/46606469328) | わざと落とした（[PR #68](https://github.com/Hayato-F110/ecu-sec-3tier/pull/68)） | `8ad5f74` |

データ分離のテストそのものは、この実行では NG になっていない。開発のときの NG と直しは、上の PR の表にある。

## AI の見落としへの対策

- 別の AI のレビュー：守りに関わる PR は `/code-review` を2回まで行い、security-reviewer が読むだけで確かめる。指摘の仕分けは PR に残す
- 独立した実行：CI は、書いた AI の手元とは別の機械で、コミットした版だけを流す。結果の件数・飛ばしたテスト・上の表のうち3つのテストの件数を `tools/ci/report.py` が確かめる
- オーナーの承認：テストの一覧と、最後のレビューのあとの直しは、オーナーが決める

## 残るリスク

- 応答の時間の差から他社のデータの有無が分かるかは、測っていない（揺れが大きいため）
- データ分離を DB の側（行ごとの権限）では守っていない。API に穴があると、DB では止まらない
- Day 1〜8 は、1件ごとの結果と NG の経過が残っていない（[枠の文書](README.md)）
