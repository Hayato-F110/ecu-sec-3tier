# 全部の主張と証拠

計画書 第1章の完了条件（C1〜C6）と、守りの決まり（G1〜G7。[CLAUDE.md](../../CLAUDE.md)）を、すべて主張として並べ、証拠か残るリスクにつなぐ。会社ごとのデータ分離（C3・G1・G2・G7）の詳しい論証は[主張1](claim-1-company-isolation.md)。

テストの名前は `backend/tests/` のもの。ほかの場所のテストは、ファイルへのリンクで示す。

## 完了条件

| # | 主張 | 証拠 | 残るリスク |
| --- | --- | --- | --- |
| C1 | ローカルの Docker Compose で、画面・API・DB の3層が1コマンドで起動する | 2026-12-12 にコミット 29d32ba で `docker compose up -d --build` を1回流し、画面（nginx）・API・DB が起動した。画面は 200、画面の入口を通した死活確認も 200。続けて流した画面のコンテナのテスト（[nginx](../../tests/web/nginx.test.mjs) ほか、`tests/web/` の全部）は 27件中 25件が通過、失敗 0 | 確かめたのは Windows 11 の Docker Desktop だけ。DB は前からのデータがある状態で、空の状態からの起動ではない。画面のコンテナのテストの2件（ログインして呼ぶもの）は、パスワードを渡していないので飛ばした |
| C2 | 入力 → 承認 → 一括確認 → 修正依頼・質問への回答が、画面から一通りできる | `test_api_workflow.py::test_save_submit_approve_shows_in_matrix`・`test_api_review.py::test_change_request_then_new_version_is_approved`・`test_api_comments.py::test_approver_can_answer_question`。画面から通した記録：[SC3-20 の確かめ](../test-plans/SC3-20.md#aws-での確かめの結果2026-12-07)（AWS 従来型、2026-12-07） | 画面をブラウザで自動で操作するテストはない。画面の部品のテスト（Vitest）と、人の操作の記録で補う。人が画面から通したのはコミット aa39598（12-07）で、そのあと API の読み書きの層を作り直した（画面のコードは同じ）。作り直したあとは、自動テストと、API を順に呼ぶ通しの確かめ（[SC3-23](../test-plans/SC3-23.md#aws-での確かめの結果2026-12-12コミット-9942a60)、サーバーレス）だけで、画面からは通していない |
| C3 | サプライヤ A の利用者が B のデータを読めないことを自動テストで確かめ、GitHub Actions で通る | [主張1](claim-1-company-isolation.md)。CI は PostgreSQL と DynamoDB の両方で同じテストを流す。最後の版でも、すべて通った（下の「実施」） | 主張1の「残るリスク」。主張1の詳しい論証（守りを外すと落ちる確かめを含む）は、ローカルの PostgreSQL の構成で、URL に番号を持つ API が9つだったコミット 0ccd171 のもの。いまの11個と DynamoDB では、同じテストが通ることを CI で確かめたが、主張1の守りを外す確かめはやり直していない |
| C4 | 従来型（ALB・EC2・RDS）を Terraform で作り、動作確認後に削除できる | [SC3-20 の確かめ](../test-plans/SC3-20.md#aws-での確かめの結果2026-12-07)（2026-12-07。M0〜M9）、[2026-12-05 の記録](../devlog/2026-12-05.md)（38個を作り、消し残しは13種類すべて0）。画面の入口を共通の部品にしたあと（SC3-23）も、2026-12-12 にコミット 7b92ee3 で50個を作り、API の応答を確かめて50個を削除した（個数と消し残し0は[2026-12-12 の記録](../devlog/2026-12-12.md#aws)、時間は[README の比較表](../../README.md#2つの-aws-構成の比較)） | 12-12 のコミットの番号は、手元の計測の記録から写したもので、リンク先にはない。12-12 に確かめたのは死活確認とログインの応答だけ。画面からの一通りの操作は、共通の部品にする前（12-07）の確かめ。AWS プロバイダを 6.75.0 に上げたあと（#147）は、AWS に作っていない |
| C5 | 同じ機能をサーバーレスでも動かし、2つの違いをオーナーが自分の言葉で説明できる | [SC3-23 の AWS での確かめ](../test-plans/SC3-23.md#aws-での確かめの結果2026-12-12コミット-9942a60)（2026-12-12。通しの確かめ18項目がすべて OK、直に呼ぶと 403、22個を作って消し残しなし）、[README の比較表](../../README.md#2つの-aws-構成の比較)。同じ API のテストを DynamoDB でも流す（CI の `api-dynamodb`） | 「説明できる」は自動では確かめられない。2026-12-12 にオーナーが「満たした」と判断した（説明の文の案は Claude が書き、どちらを選ぶかはオーナーが決めた）。DynamoDB の読みの容量（毎秒8）は、1人の通しの確かめでも足りず5回待たされた（自動の再試行で結果は正常） |
| C6 | 期間中の AWS 請求額が 0円である | [2026-12-12 の記録](../devlog/2026-12-12.md#aws)。途中の値（2026-12-12 18時ごろ、オーナーが請求の画面で確かめた）：残りのクレジット 197.51 ドル、今月の使用 0.11 ドル、月末の予想 0.17 ドル。画面に「クレジットは無料プランの費用をカバーします」とある。11月分の請求書は 0.00 ドル（2026-12-01 に発行済み。オーナーが確かめた）。12月分は見積もりで 0.00 ドル（2026-12-12 18時ごろ、状態は保留中。オーナーが確かめた）。オーナーが「満たした」と判断した（2026-12-12） | 請求の反映は最大24時間遅れるので、12-12 に作った分は途中の値に入っていない可能性がある。12-13 の18時以降にもう一度見て、0 ドルでなければこの判断を見直す。クレジットの残りが、12-12 の始めの 157.51 ドルから 40 ドル増えた理由は、Lambda・DynamoDB の活動の特典（各 20 ドル）と 2026-12-19 に確かめた（[ふりかえり](../retro/sprint-9.md) の O1） |

## 守りの決まり

| # | 主張 | 証拠 | 残るリスク |
| --- | --- | --- | --- |
| G1 | すべての API で、ログインした人の会社でデータを絞り込む（コメントも同じ） | `test_permissions.py::test_list_is_exactly_own_company_ecus`・`test_permissions.py::test_query_parameters_do_not_widen_scope`・`test_api_comments.py::test_other_company_cannot_reach_comments` | 主張1の「残るリスク」と、C3 の範囲の違い |
| G2 | 他社のデータには 404 を返し、あることも分からない。例外：メーカー用の API は、ECU を探す前に、サプライヤを 403 で断る（他社の番号でも、ない番号でも同じ 403） | `test_permissions.py::test_other_company_data_is_404_on_every_route_with_ids`・`test_permissions.py::test_other_company_looks_the_same_as_missing`。例外がメーカー用の API だけ：`test_permissions.py::test_foreign_status_is_403_only_for_oem_routes` | 応答の時間の差は測っていない（主張1） |
| G3 | 状態の変更を API の側で検証する | 申請者本人は承認できない：`test_api_workflow.py::test_submitter_cannot_review_own_submission`。申請中は編集できない：`test_api_ecus.py::test_save_on_pending_is_409_and_changes_nothing`。理由は必須：`test_api_workflow.py::test_missing_reject_reason_is_422`・`test_api_review.py::test_bad_change_request_reason_is_422` | 同時の操作は、PostgreSQL は行の鍵、DynamoDB は条件つきの書き込みで守り、確かめ方が違う |
| G4 | 承認済みの版を上書きせず、新しい版が承認されるまで前の版を見せる | `test_api_ecus.py::test_save_on_approved_creates_new_version_and_keeps_approved`・`test_api_workflow.py::test_new_version_on_change_requested_becomes_approved_and_keeps_v1`・`test_api_review.py::test_review_targets_latest_approved_version_while_new_version_is_open` | 上書きを止めるのはアプリの条件だけ。DB の権限では止まらない（API 用の DB ユーザーは版と値の表を書き換えられ、DynamoDB の本体の表も同じ）。状態の確かめを忘れた処理を足すと、DB は断らない |
| G5 | すべての状態の変更とコメントを監査ログに残す | `test_api_workflow.py::test_workflow_audit_log`・`test_api_review.py::test_review_audit_log`・`test_api_review.py::test_change_request_comment_is_in_audit_log`・`test_api_comments.py::test_comment_audit_log_without_body`・`test_api_ecus.py::test_save_audit_log_records_who_what_and_target`。利用者の管理：`test_api_users.py::test_audit_logs_of_user_management`。書き換えられない：`test_db_roles.py::test_app_user_cannot_change_audit_logs` | 操作ごとのテストなので、書き込みの API を新しく足して記録を忘れても、自動では見つからない。DynamoDB では、消すことは権限で止まるが、同じキーへの上書きは権限で止まらない（アプリの条件で止める） |
| G6 | パスワードは bcrypt でハッシュ化し、認証は JWT で行う | `test_api_auth.py::test_seed_with_password_sets_bcrypt_hash_for_everyone`。利用者の追加とパスワードの変更のあとにログインできる（照合は bcrypt の形の値しか受け付けない）：`test_api_users.py::test_created_user_belongs_to_own_company_and_can_log_in`・`test_api_users.py::test_change_password`。認証：`test_auth.py::test_every_api_rejects_every_bad_token_with_same_401`・`test_auth.py::test_short_secret_key_is_rejected` | 続けて10回の失敗で10分止める（SC3-36）。1人に1日最大1,440回は試せる。多くの利用者に1回ずつ試す攻撃は止まらない（`docs/test-plans/SC3-36.md`） |
| G7 | 新しい API に、他社の利用者で 404 になるテストを同じ PR に入れる | 表にない API があると落ちる：`test_permissions.py::test_every_route_is_in_permission_table`・`test_permissions.py::test_routes_with_ids_say_how_to_reach_other_company_data`。例外（死活確認）：`test_health.py::test_health_does_not_touch_the_db` | 本文に番号を入れる API は自動で数えられない（主張1） |

## 実施

| 項目 | 値 |
| --- | --- |
| コミット | `29d32ba8351da9eeecd3b965fb82380b23cb4f4c`（main。アプリ・インフラのコードの最後の版） |
| `backend` のハッシュ | `7b41b09efdd6a8ffb6b03c1bbe72170d2784ad08`（ほかのフォルダは `git rev-parse <コミット>:<フォルダ>` で求められる） |
| 環境 | Python 3.14.10、PostgreSQL 18.7、DynamoDB Local 3.3.2、Node 26.13.1、Terraform 1.17.3、Docker Compose 2.38.2（CI の結果のファイル `*.env.txt` から。DynamoDB Local は `docker-compose.yml` から） |
| CI の実行 | [48955035395](https://github.com/Hayato-F110/ecu-sec-3tier/actions/runs/48955035395)（main への push、2026-12-12。すべて緑） |
| 結果 | 4,265件、失敗 0、飛ばし 0（下の表） |

| 検査 | 件数 |
| --- | --- |
| API（PostgreSQL） | 1626 |
| API（DynamoDB。同じテストを、保存先を替えて流す） | 1576 |
| 画面 | 298 |
| Hook・compose の設定 | 396・49 |
| CI の決まり・論証の文書 | 99・25 |
| インフラ（従来型・サーバーレス・共通の部品・書き方の検査） | 34・9・14・139 |

API の件数の差の 50件は、PostgreSQL だけの仕組みを確かめるもの。

### 結果のファイル（SHA-256）

`gh run download` で2回取り出し、全部のファイルが同じことを確かめた。名前は「フォルダ名.ファイル名」。CI の記録は最長90日で消えるので、リリースに付けて残した（2026-12-13、オーナーが承認）：[assurance-all-claims-2026-12-12](https://github.com/Hayato-F110/ecu-sec-3tier/releases/tag/assurance-all-claims-2026-12-12)。タグはコミット `29d32ba` に付けた。添付は下の26個と `SHA256SUMS.txt`。公開したあとに取り出し直し、26個すべてが下の表の SHA-256 と同じことを確かめた（2026-12-13）。

| ファイル | SHA-256 |
| --- | --- |
| `results-api-dynamodb.api-dynamodb.txt` | `bdb0d6998ea48ba0cd27c1e3677ebe9b3bd67ca5d72e90ca44453f1446a7d26d` |
| `results-api-dynamodb.api-dynamodb.xml` | `882e86456ae862ecb6f47af0db01fe05f3eb1c8bbe26a3becc204d7ee641811f` |
| `results-api.api.txt` | `1bdfbdc04307964b0db3c1fe9f5444da0c91239909658f984d74d2cff05203ca` |
| `results-api.api.xml` | `40d9d70d533312689a207d893d5429dae6225cb73a551ee65745cac395832de4` |
| `results-api.ci.txt` | `68b5d9885b50f71650484287f6e85fc8655b36cff40d024dfafe62ab79b71741` |
| `results-api.ci.xml` | `d48dde2dabf1942572230b7a999aee871296832adbe05575cbea198300f88924` |
| `results-api.docs.txt` | `fbb2218ba187d71fb424169d46573369c140e0b14b3e314b58ca1e113450dbd8` |
| `results-api.docs.xml` | `a88c8650697f5051183cadc133905e6993867ac445679524266d72cfaacc03ab` |
| `results-api.env.txt` | `1307479ab30510821ea4a566a1a9190678b0e46f08af27a4d9fcc2bb3b30847b` |
| `results-hooks.compose.txt` | `9aa8e8a91363af2dd8353a0c52a9fd1cfb706a16b1cdf3de102c79aa9bb6b945` |
| `results-hooks.compose.xml` | `7e6fd288f34515c0b5e6316ef10c97ef6cb25973ff6915c9fae247d6c81df995` |
| `results-hooks.env.txt` | `0e9ba410ecd135548bf18372907ebf5c6aceca2cf23c8e985417f75d1ba3aa96` |
| `results-hooks.hooks.txt` | `68a66ea1224dd4626f28deec8cfee466942a6cd8809536f3f6d4a08b4736c0cf` |
| `results-hooks.hooks.xml` | `53eb037a087e329548cebbeda2c1819c8077f965fa96bf00ca7f51910ba85dfd` |
| `results-infra.env.txt` | `0949c0251eda9b3f878e8c433aef9ae8176c73492f1ba39bccdf900206700651` |
| `results-infra.infra.txt` | `3bfba3969dd4682547b4f20948b34bb42f079e5a38319990186fa71be7c7974b` |
| `results-infra.infra.xml` | `a936cdfaff057cb547b984d29e9ea5757eb6dbb2cc10e4e5126245d222a5c37a` |
| `results-infra.terraform-serverless.txt` | `c0643ede11b0f39c64994b8d0092706587c7cd973e11720550383fddd544e08b` |
| `results-infra.terraform-serverless.xml` | `892c0d5360a4b6df55c23cc9b3d45afdb9d943555f0a06e46039af1dfc51a949` |
| `results-infra.terraform-web-front.txt` | `1309ad9413c9069b79ba215718d0e5d9c51f60c018d4c090c238436dc484ab59` |
| `results-infra.terraform-web-front.xml` | `991c0186eaff15126c45fb3791db4fa94b016dcda9726f7b63433718002fa9fd` |
| `results-infra.terraform.txt` | `e242e34df3bdca1351aa1aa846f6b625987cea4240ffb4c70051f8d89d806309` |
| `results-infra.terraform.xml` | `52b93632c8a6fe056b429112c45fc30c998cc4d4ecbc75f323fbdaa5a07d7446` |
| `results-web.env.txt` | `15c5ab02e029b2bfda537c81be9e9e8507e6fc6b5976a16b979e9893c60dc22c` |
| `results-web.web.txt` | `379d1c6b314fe73f6711f45c41a0453a97a89b95b9f0b79f0f50a1163ba69521` |
| `results-web.web.xml` | `3c0b5d501e2149ca4d4746d44ee9bc84430fd64eb14be897637de34222c86e82` |
