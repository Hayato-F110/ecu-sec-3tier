# 状態の変更・版・監査ログ

[設計判断の目次](../design-decisions.md)に戻る。

## 承認済みの版は上書きせず、新しい版を作る

- **判断**：承認済みの版に保存すると、その版は変えずに「版＋1」の下書きを作り、承認済みの入力を写す
- **実際のコード**：`backend/app/api/ecus.py` の `new_version`

  ```python
  draft = repo.create_version(ecu_id, (repo.max_version(ecu_id) or 0) + 1)
  ```

  DB でも、作業中の版は1つの ECU に1つまで（`backend/app/models.py` の `uq_assessments_one_open_per_ecu`）
- **採らなかったら何が起きるか**：サプライヤが承認済みの版を書き換えると、メーカーが確認した内容が、黙って変わる。監査で「先月、何を確認したか」を問われても、もう答えられない
- **外すと落ちるテスト**：`tests/test_api_ecus.py::test_save_on_approved_creates_new_version_and_keeps_approved`、`tests/test_constraints.py::test_only_one_open_version_per_ecu`
- **車載ソフト開発に例えると**：リリースしたソフトの版は書き換えず、直しは新しい版番号で出す
- **ISO/SAE 21434**：サイバーセキュリティの証拠（作業成果物）を、変えられない形で残す

## 状態の変更を API 側で検証する

- **判断**：申請できるのは下書き、承認・差し戻しできるのは承認待ちの版だけ。ECU の行をロックしてから状態を確かめる
- **実際のコード**：`backend/app/api/ecus.py`（`locked_open_version`）

  ```python
  repo.lock_ecu(ecu.id)
  ...
  current = open_version(repo, ecu.id, lock=True)
  if current is None or current.status != expected:
  ```

- **採らなかったら何が起きるか**：画面のボタンを隠すだけだと、`POST /approve` を直接呼んで、申請していない下書きを承認済みにできる。承認待ちの版の中身を、承認者が見たあとに書き換えることもできる
- **外すと落ちるテスト**：`backend/tests/test_api_workflow.py` の `test_submit_other_than_draft_is_409`・`test_approve_or_reject_other_than_pending_is_409`（計4件）。承認待ちの編集を許すと `backend/tests/test_api_ecus.py::test_save_on_pending_is_409_and_changes_nothing`
- **守れていないこと**：版の行のロックだけを外しても、落ちるテストはない（ECU の行のロックが守るため）。ECU のロックと、両方を外したときは `backend/tests/test_concurrent_approval.py` が落ちる
- **車載ソフト開発に例えると**：診断セッションの状態遷移を、テスタの画面ではなく ECU 側で確かめる（テスタは何でも送れる）
- **ISO/SAE 21434・TARA**：改ざん（Tampering）・権限の昇格への管理策

## 申請者本人は承認できない（職務分離）

- **判断**：役割が承認者でも、その版を申請した本人なら 403。差し戻しのあとの再申請では、申請者を必ず今の人に書き直す
- **実際のコード**：`backend/app/api/ecus.py`（`if assessment.submitted_by == user.id:`）と、`submit` の `current.submitted_by = user.id`
- **採らなかったら何が起きるか**：
  - 役割が入力者から承認者に変わった人が、自分の申請を自分で承認できる
  - 申請者を書き直さないと、前の申請者の番号が残る。再申請した本人が「申請者ではない」とみなされ、自分の申請を承認できる
- **外すと落ちるテスト**：`backend/tests/test_api_workflow.py` の `test_submitter_cannot_review_own_submission`・`test_self_review_is_403_even_when_incomplete`・`test_resubmit_rewrites_submitter`（計4件）。再申請で書き直さないと `test_resubmit_rewrites_submitter`
- **車載ソフト開発に例えると**：設計者とレビューアの分離。改訂のたびに、その改訂の作成者を記録し直す
- **ISO/SAE 21434・TARA**：否認（だれが認めたか）への管理策。独立した確認の証拠

## 職務分離などの決まりを、API だけでなく DB の制約でも守る

- **判断**：「申請者本人は承認できない」「差し戻しには理由が必須」を、DB の CHECK 制約にも書く
- **実際のコード**：`backend/app/models.py`

  ```python
  CheckConstraint("approved_by <> submitted_by", name="separation_of_duties"),
  ```

- **採らなかったら何が起きるか**：API の確かめだけだと、あとで足す API で確かめを書き忘れたとき、1人で入力して承認できてしまう。DB の制約があれば、書き忘れても保存の時点で止まる
- **外すと落ちるテスト**：`tests/test_constraints.py::test_submitter_cannot_approve_own_version`、`test_submitter_cannot_approve_own_version_by_update`、`test_reject_requires_reason`
- **車載ソフト開発に例えると**：ソフトの確かめに加えて、ハードの保護（書き込み禁止の領域）でも守る多重の防御
- **ISO/SAE 21434**：多層防御（1つの管理策が抜けても、次で止める）

## 承認・差し戻し・確認は、ECU の行をロックして1つずつ通す

- **判断**：同じ ECU への承認・差し戻し・メーカーの確認は、先に ECU の行をロックしてから状態を読む。DB の「状態がこうなら書く」という条件付きの更新にはしない（ロックで足りることを、同時に呼ぶテストで確かめている）
- **実際のコード**：`backend/app/repository.py`

  ```python
  def lock_ecu(self, ecu_id: int) -> None:
      self.session.execute(select(Ecu.id).where(Ecu.id == ecu_id).with_for_update())
  ```

- **採らなかったら何が起きるか**：2人の確認者が同じ瞬間に「確認完了」と「修正依頼」を押すと、どちらも「未確認」を読んで両方が通る。修正依頼のコメントと監査ログが2件残り、確認の結果はあとの人の値で上書きされる。承認と差し戻しでも、1つの版に結果が2つ付く
- **外すと落ちるテスト**：`backend/tests/test_concurrent_approval.py` の `test_承認と差し戻しは1つだけが通る`・`test_メーカーの確認は1つだけが通る`（ロックを外すと、2つとも 200 になるものがあった）。DynamoDB は `test_DynamoDB_でも承認は1つだけが通る` など
- **残るリスク**：版の行のロックだけを外す変更は、ECU のロックが守るので、このテストでは見つからない
- **車載ソフト開発に例えると**：2つのタスクが同じ共有の値を書き換えるときに、割り込みを禁止して（排他して）から読み書きする
- **ISO/SAE 21434・TARA**：完全性（状態と監査の記録が食い違わないこと）

## 承認・差し戻しは、承認者が見ていた中身と比べてから通す

- **判断**：承認・差し戻しの要求に、承認者が見ていた応答の「中身の印」（版の番号・状態・入力の全部から計算したチェックサム）を必ず入れる。ECU をロックしたあとに今の印と比べ、違えば 409 で断る。2026-12-14 には「差し戻しと再申請をはさまない限り同じなので付けない」と決めていたが、はさんだときに抜けるので 2026-12-19 に見直した（[設計案](../test-plans/SC3-99.md)）
- **実際のコード**：`backend/app/api/ecus.py`

  ```python
  if revision != revision_of(assessment.ecu_id, assessment, repo.entries(assessment.id)):
      raise HTTPException(status.HTTP_409_CONFLICT, detail="版の中身が変わりました。…")
  ```

- **採らなかったら何が起きるか**：承認者 A が画面を開いている間に、承認者 B が差し戻し、入力者が根拠を書き換えて再申請する。版の番号も「承認待ち」の状態も同じなので、A が古い画面で「承認」を押すと通り、A が読んでいない中身が承認済みとしてメーカーに見える。上のロックでは防げない（2つの操作は同時ではなく、順番に来るため）
- **外すと落ちるテスト**：`backend/tests/test_api_approve_conflict.py` の `test_unseen_content_is_409_and_changes_nothing`
- **残るリスク**：断られたあと、今の中身を読まずにもう一度押すことは止められない。入力者の申請では比べない（そのあと承認者が中身を確かめるため）
- **車載ソフト開発に例えると**：署名の前に、レビューしたファイルのハッシュ値と、これから署名するファイルのハッシュ値を比べる
- **ISO/SAE 21434・TARA**：完全性（確かめた成果物と、承認した成果物が同じこと）

## 同時の書き換えは「読んだ時の書き換えの回数」を条件にして、ぶつかったら 409 にする

- **判断**：DynamoDB の各項目に、書き換えた回数（`rev`）を持たせる。書くときは「読んだ時の回数のままなら書く」という条件つきの取引（TransactWriteItems。全部が通るか、全部が断られるかのまとめた書き込み）にし、断られたら 409 を返す
- **実際のコード**：`backend/app/dynamo_repository.py`

  ```python
  put["ConditionExpression"] = "rev = :rev"
  ...
  if error["Code"] == "TransactionCanceledException":
      raise _canceled(exc, ops) from exc
  ```

- **採らなかったら何が起きるか**：2人が同じ版を同時に承認・差し戻しすると、あとから書いた方が先の結果を黙って上書きする。承認済みの版が書き換わったり、監査ログと版の状態が食い違ったりする（守りの決まり4・5）
- **外すと落ちるテスト**：`backend/tests/test_concurrent_approval.py` の `test_DynamoDB_でも承認は1つだけが通る` など（読んだあとに別の書き込みがあると断られる）
- **守れていないこと**：DynamoDB Local では、2つの取引が同じ瞬間に重なったときの取り消しが起きない。その場合は、条件に外れた取り消しと同じ処理を通ることだけを確かめている
- **車載ソフト開発に例えると**：共有のデータを書く前に、読んだ時のシーケンス番号が変わっていないかを見る（ロックを取らない排他。CAS 命令）
- **ISO/SAE 21434・TARA**：完全性（承認済みの内容が黙って変わらない）

## 確認・質問は「見ていた版の番号」を一緒に送らせる

- **判断**：メーカーの確認完了・修正依頼・質問に版の番号を必須にし、最新の承認済みの版と違えば 409
- **実際のコード**：`backend/app/api/matrix.py`（`if body.version < current.version:`）、`backend/app/api/comments.py`
- **採らなかったら何が起きるか**：確認者が版1を読んでいる間に版2が承認されると、押した「確認完了」が、一度も見ていない版2に付く。メーカーは見ていない内容を認めたことになる
- **外すと落ちるテスト**：`backend/tests/test_api_review.py::test_review_of_older_version_than_latest_approved_is_409`（2件）、`backend/tests/test_api_comments.py` の `test_question_about_version_not_seen_is_409`
- **車載ソフト開発に例えると**：書き換えの指示に、対象のソフトの版番号を入れさせ、今の版と違えば断る

## 既読は「画面で見た番号まで」にする

- **判断**：「全部既読」ではなく、画面に出した一番大きい番号を送り、そこまでを自分だけ既読にする
- **実際のコード**：`backend/app/api/comments.py`（`Comment.id <= body.up_to_id`）
- **採らなかったら何が起きるか**：画面を開いた直後に届いた質問が、見ないうちに既読になり、回答されないまま残る
- **外すと落ちるテスト**：`backend/tests/test_api_comments.py` の `test_comment_after_seen_one_stays_unread`
- **車載ソフト開発に例えると**：受信した連番までだけを確認応答する

## 本文の知らない欄は断る

- **判断**：API が知らない欄（`company_id`・`submitted_by` など）が本文にあれば 422
- **実際のコード**：`backend/app/schemas.py` の `ConfigDict(extra="forbid")`
- **採らなかったら何が起きるか**：余計な欄を黙って捨てると、あとで欄を足したときに、本文から会社や申請者を書き換えられる穴（一括代入）に気づけない
- **外すと落ちるテスト**：`backend/tests/test_permissions.py` の `test_extra_fields_in_draft_body_are_422_and_change_nothing`・`test_extra_fields_in_other_write_bodies_are_422`（全部の本文で許すと7件）
- **車載ソフト開発に例えると**：長さや項目の合わない診断要求は、読める部分だけ処理せず、要求ごと断る

## 監査ログはシステム管理者だけが読め、書き換えの API を作らない

- **判断**：監査ログを読む API はシステム管理者だけ。番号の大きい順に100件ずつ。書き換え・削除の API は作らない
- **実際のコード**：`backend/app/api/audit.py`

  ```python
      _admin: SysAdminUser,
  ...
          .order_by(AuditLog.id.desc())
  ```

- **採らなかったら何が起きるか**：サプライヤの人が読めると、他社の操作の記録（だれがいつ承認したか）が漏れる。書き換えの API があれば、不正な承認のあとに記録を消せ、監査ログの意味がなくなる
- **外すと落ちるテスト**：権限の表（`backend/tests/test_permissions.py`。システム管理者以外は 403）、`backend/tests/test_api_audit.py` の `test_each_operation_appears_newest_first`・`test_following_pages_cover_everything_once`
- **車載ソフト開発に例えると**：セキュリティのイベントログは、専用の権限でだけ読み出せ、ECU の外からは消せない
- **ISO/SAE 21434・TARA**：否認（Repudiation）への管理策。インシデントの調べの証拠

## 監査ログは別の表に置き、Lambda には「足す」と「読む」だけを許す

- **判断**：監査ログは本体とは別の DynamoDB の表（`ecu-sec-audit`）にする。Lambda の役割（IAM。AWS の中の身分と権限）には、その表への PutItem（足す）と Query（読む）だけを許し、書き換え・消す権限を付けない
- **実際のコード**：`infra/serverless/lambda.tf`

  ```hcl
  Sid      = "AuditAppendOnly"
  Effect   = "Allow"
  Action   = ["dynamodb:PutItem", "dynamodb:Query"]
  Resource = [aws_dynamodb_table.audit.arn]
  ```

- **採らなかったら何が起きるか**：1つの表の中に監査ログを置くと、本体の書き換えの権限で監査ログも書き換え・消せる。API に弱点があって乗っ取られたとき、攻撃の跡を消せる
- **外すと落ちるテスト**：`infra/serverless/tests/serverless.tftest.hcl` の `lambda_role_least_privilege`（監査ログの表に UpdateItem を足すと落ちることを確かめた）。`tests/infra/guardrails.test.mjs`（消す・全件読む・「*」の権限を見つける）
- **車載ソフト開発に例えると**：故障の記録（DTC・イベントのログ）を、追記だけできる領域に置き、アプリからは消せないようにする
- **ISO/SAE 21434・TARA**：否認（Repudiation）と記録の改ざんへの管理策
