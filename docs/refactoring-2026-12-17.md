# リファクタリングの観点と結果（SC3-47）

状態：観点と D1〜D5 をオーナーが承認（2026-12-17）。直しは終わった（結果は「## 結果」の表）

動きを変えずに、コードと文書を整理する。ねらいは、公開しているソースコードと文書を、ほかの人が業務で参照・流用できる状態にすること。

## 対象

| 分け方 | ファイル |
| --- | --- |
| 対象（参照・流用される） | `backend/`・`frontend/`・`infra/`・`tests/`・`tools/`・`.github/`・`.claude/`（Hook・スキル・サブエージェント）・`CLAUDE.md`・`README.md`・`SECURITY.md`・`docker-compose.yml`・`env.example`、`docs/` の `spec.md`・`dynamodb-design.md`・`claude-setup.md`・`design-decisions.md`・`assurance/` |
| 対象外（その時の記録なので、あとから直さない） | `docs/devlog/`・`docs/retro/`・`docs/test-plans/`・`docs/schedule.md`・`docs/handoff.md`、外の資料の写し `docs/reference/`、道具が作るファイル（`uv.lock`・`package-lock.json`・`.terraform.lock.hcl`・`frontend/src/fixtures/`） |

## 今の状態（main の a560487 で数えた）

| 見たもの | 結果 |
| --- | --- |
| 先頭に説明がないファイル | Python・Hook は 0。画面（`frontend/`）は 34（アプリ 17、テスト 17） |
| 課題番号（SC3-xx）がある行 | 対象のコードでは、`tests/` 268、`backend/` 187、`frontend/` 136、`.claude/` 99、`infra/` 96 |
| 日付がある行 | `tests/` 114、`.claude/` 76、`backend/` 30、`frontend/` 15、`infra/` 11 |
| 分かれ道の数（McCabe の複雑さ）が10を超える Python の関数 | 5つ。`problems`（`tests/ci/test_workflow.py`）31、`build_items`（`backend/app/dynamo_copy.py`）13、`rewrite`（`tools/ci/counts.py`）13、`pull`（`backend/tests/dynamo_sync.py`）12、`main`（`tools/ci/report.py`）11 |
| 長いファイル（テストを除く上位） | `backend/app/dynamo_repository.py` 1115行、`docs/design-decisions.md` 759行、`backend/app/repository.py` 754行、`frontend/src/AssessmentForm.tsx` 647行、`frontend/src/api.ts` 600行 |
| 長いファイル（テストの上位） | `tests/hooks/hooks.test.mjs` 1854行、`backend/tests/test_api_users.py` 1276行 |
| 8行以上同じ並びが別のファイルにもある | 少ない。主なものは Terraform のテストの前置き（3ファイル）、PostgreSQL と DynamoDB の写し（`dynamo_copy.py`・`dynamo_sync.py`） |
| 使っていない import・変数、コメントにしたコード（Python） | 0 |
| 古い記述（見つけた分） | `frontend/src/api.ts`（「API が3つだけ」「Day 7 以降に見直す」）、`frontend/src/index.css`（「Day 5 以降」）、`backend/app/repository.py`（「今は PostgreSQL 用だけ」） |

課題番号・日付の行は、先頭の表の「対象外」を含まない。複雑さは ruff の C901、行数は改行の数で数えた。

## 品質特性と副特性の一覧（ISO/IEC 25010:2023 の製品品質モデル。9特性・40副特性）

扱いの意味：**直す**＝この課題で見つけて直す（番号は次の節の具体的な観点）。**守る**＝動きに関わるので変えず、直す前と後のテストで同じことを確かめる。不足が見つかったら別の課題にする。**対象外**＝このシステムに当てはまるものがない。

意味は要約で、規格の文ではない。日本語の名前はこのファイルでの訳。

| 品質特性 | 副特性 | 意味 | このプロジェクトで見ること | 扱い |
| --- | --- | --- | --- | --- |
| 1 機能適合性 Functional suitability | 機能完全性 Functional completeness | 必要な機能がそろっている | `docs/spec.md` の操作が全部ある | 守る |
| | 機能正確性 Functional correctness | 結果が正しい | 状態の変更・版・一覧・CSV の値 | 守る |
| | 機能適切性 Functional appropriateness | 機能が目的の達成に役立つ | 入力 → 承認 → 一括確認の流れ | 守る |
| 2 性能効率性 Performance efficiency | 時間効率性 Time behaviour | 応答・処理の速さ | 一覧の読み取りの回数（1件ずつ読む形に戻さない） | 守る |
| | 資源効率性 Resource utilization | 使う資源の量 | DynamoDB の読み取りの量、Lambda のメモリ | 守る |
| | 容量満足性 Capacity | 扱える量の上限 | まとめ読み・取引の100件の上限 | 守る |
| 3 互換性 Compatibility | 共存性 Co-existence | 同じ環境のほかの製品に悪影響がない | 使うポート、開発用とテスト用の DB の分離 | 守る |
| | 相互運用性 Interoperability | ほかの製品と情報をやり取りできる | API の応答の形、CSV の形 | 守る |
| 4 インタラクション能力 Interaction capability | 適切度認識性 Appropriateness recognizability | 自分の目的に合うと分かる | `README.md` で、何のためのものかが分かる | 直す：6・12 |
| | 習得性 Learnability | 使い方を学べる | 初めての人が、起動から画面を開くまでたどれる | 直す：1・12 |
| | 運用操作性 Operability | 操作しやすい | 画面の操作、コマンドの使い方 | 守る |
| | ユーザーエラー防止性 User error protection | 間違った操作を防ぐ | 書きかけの保護、上書きの防止 | 守る |
| | ユーザーエンゲージメント User engagement | 使い続けたくなる見せ方 | 業務の画面なので、凝った見せ方はしない | 対象外 |
| | 包摂性 Inclusivity | さまざまな人が使える | 読み上げで欄を区別できる | 守る |
| | 利用者支援性 User assistance | さまざまな人への手助けがある | 誤りの知らせに、次の操作が書いてある | 守る |
| | 自己記述性 Self-descriptiveness | 説明書がなくても分かる | 画面の言葉、設定の見本 `env.example` の説明 | 直す：1・6 |
| 5 信頼性 Reliability | 無欠陥性 Faultlessness | ふつうの使い方で欠陥なく動く | 全部のテストの件数と結果が、直す前と同じ | 守る |
| | 可用性 Availability | 必要なときに使える | 死活確認、ログインの止めと解除 | 守る |
| | 障害許容性 Fault tolerance | 一部が壊れても動く | 混雑のときの読み直し、エラーを黙って見逃していないか | 直す：11（動きを変えるものは別の課題） |
| | 回復性 Recoverability | 壊れたあとに元へ戻せる | 取引の取り消し、Alembic で戻す手順 | 守る |
| 6 セキュリティ Security | 機密性 Confidentiality | 見てよい人だけが見られる | 会社ごとの絞り込み、他社は 404 | 守る |
| | 完全性 Integrity | 許可なく変えられない | 承認済みの版を上書きしない、状態の変更の検証 | 守る |
| | 否認防止性 Non-repudiation | したことを後から否定できない | 監査ログに、した人・日時が残る | 守る |
| | 責任追跡性 Accountability | だれがしたかをたどれる | 監査ログの対象と操作の名前 | 守る |
| | 真正性 Authenticity | 本人・本物だと確かめられる | JWT、パスワードの照合、CloudFront を通った印 | 守る |
| | 抵抗性 Resistance | 攻撃を受けても動き続ける | ログインの回数の制限 | 守る |
| 7 保守性 Maintainability | モジュール性 Modularity | 1か所の変更が、ほかに響きにくい | 長いファイル、DB の読み書きの層の分け方 | 直す：4・5 |
| | 再利用性 Reusability | ほかのシステムでも使える | 課題番号・日付・このプロジェクトだけの値、ライセンス | 直す：2・10・12・13 |
| | 解析性 Analysability | 影響・原因・直す場所が分かる | 先頭の説明、理由のコメント、名前、古い記述 | 直す：1・3・6・7・8 |
| | 修正性 Modifiability | 欠陥を入れずに直せる | 片方だけ直すと壊れる重なり、使っていないもの | 直す：5・9 |
| | 試験性 Testability | 確かめやすい | 複雑な関数、長いテスト | 直す：4・7 |
| 8 柔軟性 Flexibility | 適応性 Adaptability | 違う環境に合わせられる | ローカル・EC2・Lambda で同じコードが動く。環境で変わる値の置き場所 | 直す：10 |
| | 拡張性 Scalability | 量の増減に合わせられる | 利用者・ECU・対策項目が増えたとき | 守る |
| | 設置性 Installability | 入れる・外すが簡単 | `docker compose up` の1コマンド、`terraform destroy` | 直す：10・12（手順の文書だけ） |
| | 置換性 Replaceability | 同じ目的のほかの製品と置き換えられる | PostgreSQL と DynamoDB を、同じ窓口（`Repository`）で入れ替えられる | 直す：5・6（窓口の説明） |
| 9 安全性 Safety | 運用制約性 Operational constraint | 危険な状態にならない範囲で動く | 人の生命・環境に関わる制御をしない | 対象外 |
| | リスク識別性 Risk identification | 危険につながる事象を見つける | 同上 | 対象外 |
| | フェールセーフ性 Fail safe | 失敗したとき安全な側に倒れる | 同上。似た考えの「分からなければ止める」は、Hook・認可で守る | 対象外（考え方は6・11で見る） |
| | 危険警告性 Hazard warning | 危険を知らせる | 同上 | 対象外 |
| | 安全統合性 Safe integration | ほかと組み合わせても安全 | 同上 | 対象外 |

## 中心の7観点：今の状態と終わりの条件

次の節の1〜7と同じ番号。数は、付表の233ファイルを main の a560487 で数えた。「行数」は空の行を除く。

| # | 観点 | 今の状態 | 特に悪い所 | 直し方 | 終わりの条件 |
| --- | --- | --- | --- | --- | --- |
| 1 | 各プログラムの先頭に、初見の人でも分かる説明があるか | Python・Hook は全部にある（中身が空の `__init__.py` を除く）。画面は34ファイルにない | `App.tsx`・`AssessmentForm.tsx` など画面の部品のほぼ全部 | 先頭に「何をするか・いつ使われるか・ほかのどのファイルとつながるか」を3〜5行で書く。すでにあるものも、初見で分かる言葉かを読んで直す | 説明のないプログラムが0。検査を足して、戻らないようにする |
| 2 | コメントや文書に、作業項目・指摘・日時が残り、流用後に困らないか | 233ファイルのうち198に、合わせて1518行 | `hooks.test.mjs` 295行、`design-decisions.md` 76行、`guardrails.test.mjs` 51行、`review-before-pr.mjs` 48行 | 番号・日付・「だれが決めたか」を消し、理由だけを残す。例：「SC3-36 のレビュー2回目の指摘で、…」→「…（同時に数えると、止めを消してしまうため）」 | 残すと決めたもの（D2）のほかは0。検査を足して、戻らないようにする |
| 3 | 理解を助けるコメントが多用されているか | コメントの割合：インフラ・CI 26%、API 21%、Hook 21%、**画面 9%、テスト 8%**。コメントなしで40行以上続く所が141（テスト以外は39） | `AssessmentForm.tsx` 461行目から140行、`repository.py` 322行目から135行、`Master.tsx` 115行目から96行 | 処理のまとまりごとに「何のための処理か」を1行足す。守り・順番・同時の操作は「なぜか」も書く | テスト以外で、40行以上コメントなしの所が0（並べただけの表・定義は、理由を書いて外す） |
| 4 | 長過ぎるプログラムや文書はないか | 500行を超えるファイルが20（テスト以外は7）。40行を超える Python の関数が26（テスト以外は14） | `AssessmentForm.tsx` は1つの部品が約500行。`db_roles.py` の `verify` 86行・`set_role` 85行、`design-decisions.md` 758行 | 役割ごとにファイル・関数を分ける。長い文書は、章ごとに分けて目次からリンクする | 目安を超えて残すものに、理由がある |
| 5 | 似たロジックが複数のプログラムにないか | 8行以上同じ並びが別のファイルにあるのは15組で、多くはテストの前置き | PostgreSQL と DynamoDB の写し（`dynamo_copy.py`・`dynamo_sync.py`・`repository.py`）、`master.py` と `users.py`、Hook どうし | 片方だけ直すと壊れるものを、1つの関数・部品に寄せる。書き方が違うだけの似た処理は、読んで探す | 見つけた組ごとに、寄せた／残した理由がある |
| 6 | 古くて無効な記載はないか | 3か所を見つけた（言葉で探した分だけ） | `api.ts`「API が3つだけ」、`index.css`「Day 5 以降」、`repository.py`「今は PostgreSQL 用だけ」 | 対象の文書を、今のコードと1つずつ突き合わせて読む。コマンドは実際に流す | 文書ごとに、突き合わせた記録がある |
| 7 | 複雑性が高くないか | 分かれ道（McCabe の複雑さ）が10を超える Python の関数が5つ（アプリは1つ）。画面・Hook はまだ測っていない | `test_workflow.py` の `problems` 31、`build_items` 13、`rewrite` 13 | 条件ごとに関数を分ける。表で書けるものは表にする | 10を超えるものが0、または理由がある。ruff（Python）と ESLint（画面）の検査に足す |

## 具体的な観点（何を見つけたら直すか）

優先は、ねらい（流用できること）への効きと、今の状態の悪さで決めた。「直さない目安」は、直しすぎて読みにくくしないための線。

| # | 観点 | 直す目安 | 直さない目安 | 優先 | 品質特性（ISO/IEC 25010:2023） | 出典 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 先頭の説明：初めて見る人が、そのファイルの役割・使い方・ほかとの関係を分かるか（オーナーの観点1） | 説明がない、または役割が分からない | 設定だけの短いファイルは1行でよい | 高 | 保守性（解析性） | [1] |
| 2 | 流用の妨げ：課題番号・日付・レビューの指摘の経緯が、コメントや文書に残っていないか（観点2） | 「SC3-xx のレビューで…」などの経緯は消し、**今もそうしている理由**だけを残す。経緯は Git の履歴と `docs/test-plans/` で追える | 期限・出典の日付など、意味がある日付 | 高 | 保守性（再利用性） | [2][3] |
| 3 | 理解を助けるコメント：初見の人が追えるだけ、多く書いてあるか（観点3） | コメントなしで40行以上続く。守り・順番・同時の操作の理由がない | 1行ごとの言いかえ（`i += 1` に「1を足す」など）は足さない | 高 | 保守性（解析性） | [2][3] |
| 4 | 長さ：1つのファイル・関数・文書が長すぎないか（観点4） | 関数は約40行、ファイルは約500行を超えたら、**役割が2つ以上あるか**を見て分ける | 役割が1つなら、長くても分けない。テストは、1つの対象なら分けない | 中 | 保守性（モジュール性） | [4] |
| 5 | 重なり：似た処理が複数の場所にないか（観点5） | 片方だけ直すと不具合になるもの | たまたま似ているだけのもの。テストは、読みやすさを優先して重なりを残してよい | 中 | 保守性（モジュール性・修正性） | [5] |
| 6 | 古い記述：今の動きと違うコメント・文書・リンクがないか（観点6） | 見つけたら全部 | なし | 高 | 保守性（解析性）・インタラクション能力（自己記述性） | [2] |
| 7 | 複雑さ：分かれ道が多すぎないか（観点7） | McCabe の複雑さが10を超える関数。直したら、ruff の C901 を CI の検査に足して戻らないようにする | 分けると、かえって流れを追いにくいもの（理由を書いて外す） | 中 | 保守性（解析性・試験性） | [5][6] |
| 8 | 名前：役割が名前から分かるか。同じものを違う名前で呼んでいないか | 略しすぎ、画面・API・DB で呼び名が違う | 公開している API の欄の名前（変えると動きが変わる） | 中 | 保守性（解析性） | [5] |
| 9 | 使っていないもの：呼ばれない関数・設定・依存・ファイル | 見つけたら全部 | 手で流す道具（`app.unlock_login` など） | 中 | 保守性（修正性） | [5] |
| 10 | 環境ごとに変わる値：場所・名前・上限が、コードの中に散らばっていないか | 同じ値が2か所以上、または流用するときに必ず変える値 | 意味が変わらない定数 | 中 | 柔軟性（適応性・設置性） | [7] |
| 11 | エラーの扱い：失敗を黙って見逃していないか、次に何をすればよいか分かるか | 例外を捨てている所に理由がない | 動きを変える直しは別の課題にする | 中 | 信頼性（障害許容性）・セキュリティ | [8] |
| 12 | 文書の分け方：同じ決まりが2か所以上にないか。使い方・仕様・理由が混ざっていないか | 重なりは1か所に寄せ、ほかはリンクにする。`CLAUDE.md` は、どのプロジェクトにも使える決まりと、このプロジェクトだけの決まりを分ける | 守りの決まりは、Hook の文と重なってもよい | 高 | 保守性（再利用性）・インタラクション能力（習得性） | [9] |
| 13 | 流用の条件：使ってよい条件（ライセンス）が書いてあるか | `LICENSE` がない（今の状態） | — | 高 | 保守性（再利用性） | [10] |

### 出典

1. PEP 257（先頭の説明）：https://peps.python.org/pep-0257/
2. PEP 8「Comments」（コードと矛盾するコメントは、ないより悪い）：https://peps.python.org/pep-0008/
3. Google Engineering Practices「Comments」（何をするかより、なぜあるかを書く）：https://google.github.io/eng-practices/review/reviewer/looking-for.html
4. Google Python Style Guide「Function length」（約40行を超えたら分けられないか考える）：https://google.github.io/styleguide/pyguide.html 。ファイルの約500行は、このプロジェクトの目安で、出典はない
5. Refactoring Catalog（Extract Function・Rename Variable・Remove Dead Code・Decompose Conditional など）：https://refactoring.com/catalog/
6. ruff C901（McCabe の複雑さ）：https://docs.astral.sh/ruff/rules/complex-structure/
7. The Twelve-Factor App「Config」：https://12factor.net/config
8. PEP 20（The Zen of Python。エラーを黙って見逃さない）：https://peps.python.org/pep-0020/
9. Diátaxis（文書を、学習・手順・参照・説明に分ける）：https://diataxis.fr/
10. Choose a License「No License」：https://choosealicense.com/no-permission/

品質特性の名前は https://iso25000.com/index.php/en/iso-25000-standards/iso-25010 で確かめた（規格の本文は有料なので読んでいない。日本語の名前は、このファイルでの訳）。

## 進め方

1つの PR に全部を入れず、次の順に分ける。どの PR でも、直す前と後で関係する全部のテストを流し、件数と結果が同じことを確かめる。動きを変える直しが見つかったら、別の課題にする。

| PR | 範囲 | 主な観点 |
| --- | --- | --- |
| 1 | `README.md`・`CLAUDE.md`・`docs/`（対象のもの） | 2・6・12・13 |
| 2 | `backend/app/`・`backend/alembic/` | 2・3・4・5・6・7 |
| 3 | `frontend/src/`（テストを除く） | 1・2・3・4・6 |
| 4 | `infra/`・`.github/`・`docker-compose.yml`・`tools/` | 2・5・7・10 |
| 5 | `.claude/`（Hook・スキル） | 2・4・12 |
| 6 | `tests/`・`backend/tests/`・画面のテスト | 1・2・5・7 |

## 決めること

| # | 決めること | おすすめ | 理由 |
| --- | --- | --- | --- |
| D1 | 対象の範囲 | 上の「対象」の表のとおり。日々の記録は直さない | 記録は、書き直すと当時の証拠でなくなる。流用されるのは、コードと仕様・設計の文書 |
| D2 | コメントの課題番号 | コードのコメントからは消す。テストの先頭の1行だけ、テストの一覧（`docs/test-plans/SC3-xx.md`）へのリンクとして残す | 流用した先には Jira がないので、番号だけでは意味が通じない。テストと一覧の対応は、品質保証の論証（`docs/assurance/`）で使う |
| D3 | 長さと複雑さの目安 | 関数 約40行、ファイル 約500行、複雑さ 10。超えたら見直すが、必ず分けるわけではない | 行数だけで分けると、1つの流れが複数のファイルに散って読みにくくなる |
| D4 | ライセンス | MIT License を付ける | 今は書いていないので、法律上、ほかの人は流用できない。MIT は短く、業務でも使いやすい。著作権の表示に書く名前は、オーナーが決める（人の名前を書かない決まりがあるため、GitHub のアカウント名がおすすめ） |
| D5 | 今のスプリントで行う範囲 | 承認のあと PR 1 から順に進める。終わらない分は、スプリントの終わりにバックログへ戻る | 範囲を削らずに、優先の高い観点を含む PR から終える |

## 付表：対象のファイル（233。main の a560487）

### PR 1：文書（10）

| ファイル | 行数 |
| --- | --- |
| `CLAUDE.md` | 148 |
| `README.md` | 201 |
| `SECURITY.md` | 38 |
| `docs/assurance/README.md` | 39 |
| `docs/assurance/all-claims.md` | 82 |
| `docs/assurance/claim-1-company-isolation.md` | 118 |
| `docs/claude-setup.md` | 66 |
| `docs/design-decisions.md` | 758 |
| `docs/dynamodb-design.md` | 84 |
| `docs/spec.md` | 137 |

### PR 2：API（36）

| ファイル | 行数 |
| --- | --- |
| `backend/.dockerignore` | 10 |
| `backend/Dockerfile` | 39 |
| `backend/alembic.ini` | 160 |
| `backend/alembic/env.py` | 58 |
| `backend/app/__init__.py` | 0 |
| `backend/app/api/__init__.py` | 1 |
| `backend/app/api/audit.py` | 50 |
| `backend/app/api/auth.py` | 62 |
| `backend/app/api/comments.py` | 170 |
| `backend/app/api/ecus.py` | 421 |
| `backend/app/api/health.py` | 14 |
| `backend/app/api/master.py` | 171 |
| `backend/app/api/matrix.py` | 258 |
| `backend/app/api/users.py` | 198 |
| `backend/app/cache_control.py` | 53 |
| `backend/app/config.py` | 175 |
| `backend/app/data/README.md` | 32 |
| `backend/app/db.py` | 18 |
| `backend/app/db_roles.py` | 374 |
| `backend/app/deps.py` | 263 |
| `backend/app/dynamo_copy.py` | 157 |
| `backend/app/dynamo_repository.py` | 1114 |
| `backend/app/dynamo_tables.py` | 102 |
| `backend/app/lambda_handler.py` | 53 |
| `backend/app/login_limit.py` | 16 |
| `backend/app/main.py` | 108 |
| `backend/app/models.py` | 314 |
| `backend/app/origin_verify.py` | 47 |
| `backend/app/password_policy.py` | 63 |
| `backend/app/repository.py` | 753 |
| `backend/app/schemas.py` | 432 |
| `backend/app/security.py` | 103 |
| `backend/app/seed.py` | 383 |
| `backend/app/unread.py` | 15 |
| `backend/pyproject.toml` | 57 |
| `backend/tools/make_common_passwords.py` | 29 |

### PR 3：画面（27）

| ファイル | 行数 |
| --- | --- |
| `frontend/.dockerignore` | 6 |
| `frontend/Dockerfile` | 21 |
| `frontend/eslint.config.js` | 25 |
| `frontend/index.html` | 12 |
| `frontend/nginx.conf` | 75 |
| `frontend/package.json` | 36 |
| `frontend/src/App.tsx` | 396 |
| `frontend/src/AssessmentForm.tsx` | 646 |
| `frontend/src/AuditLog.tsx` | 130 |
| `frontend/src/Comments.tsx` | 354 |
| `frontend/src/EcuList.tsx` | 71 |
| `frontend/src/ErrorMessage.tsx` | 23 |
| `frontend/src/LeftTexts.tsx` | 50 |
| `frontend/src/Login.tsx` | 77 |
| `frontend/src/Master.tsx` | 388 |
| `frontend/src/Matrix.tsx` | 309 |
| `frontend/src/PasswordForm.tsx` | 79 |
| `frontend/src/ReviewCell.tsx` | 100 |
| `frontend/src/Users.tsx` | 293 |
| `frontend/src/VersionDiff.tsx` | 132 |
| `frontend/src/api.ts` | 599 |
| `frontend/src/index.css` | 46 |
| `frontend/src/like.ts` | 19 |
| `frontend/src/main.tsx` | 18 |
| `frontend/src/pendingTexts.ts` | 61 |
| `frontend/tsconfig.json` | 18 |
| `frontend/vite.config.ts` | 23 |

### PR 4：インフラ・CI・道具（37）

| ファイル | 行数 |
| --- | --- |
| `.github/dependabot.yml` | 101 |
| `.github/workflows/audit.yml` | 93 |
| `.github/workflows/ci.yml` | 344 |
| `docker-compose.yml` | 145 |
| `env.example` | 44 |
| `infra/classic/alb.tf` | 75 |
| `infra/classic/cloudfront.tf` | 57 |
| `infra/classic/ec2.tf` | 77 |
| `infra/classic/iam.tf` | 47 |
| `infra/classic/network.tf` | 96 |
| `infra/classic/outputs.tf` | 63 |
| `infra/classic/providers.tf` | 19 |
| `infra/classic/rds.tf` | 114 |
| `infra/classic/security.tf` | 116 |
| `infra/classic/user_data.sh.tftpl` | 61 |
| `infra/classic/variables.tf` | 114 |
| `infra/classic/versions.tf` | 17 |
| `infra/modules/web_front/functions/api-viewer.js` | 21 |
| `infra/modules/web_front/functions/web-viewer.js` | 22 |
| `infra/modules/web_front/main.tf` | 207 |
| `infra/modules/web_front/outputs.tf` | 50 |
| `infra/modules/web_front/variables.tf` | 62 |
| `infra/modules/web_front/versions.tf` | 16 |
| `infra/serverless/apigateway.tf` | 45 |
| `infra/serverless/build.py` | 66 |
| `infra/serverless/dynamodb.tf` | 75 |
| `infra/serverless/lambda.tf` | 120 |
| `infra/serverless/outputs.tf` | 21 |
| `infra/serverless/providers.tf` | 19 |
| `infra/serverless/ssm.tf` | 30 |
| `infra/serverless/variables.tf` | 34 |
| `infra/serverless/versions.tf` | 21 |
| `infra/serverless/web.tf` | 17 |
| `ruff.toml` | 13 |
| `tools/ci/counts.py` | 245 |
| `tools/ci/report.py` | 127 |
| `tools/ci/trivyignore.yaml` | 8 |

### PR 5：Claude の道具（37）

| ファイル | 行数 |
| --- | --- |
| `.claude/agents/aws-cost-reviewer.md` | 48 |
| `.claude/agents/security-reviewer.md` | 52 |
| `.claude/agents/test-plan-reviewer.md` | 35 |
| `.claude/hooks/answer-first.mjs` | 90 |
| `.claude/hooks/answer-in-final.mjs` | 277 |
| `.claude/hooks/format-and-lint.mjs` | 92 |
| `.claude/hooks/guard-aws-cost.mjs` | 560 |
| `.claude/hooks/guard-commit.mjs` | 318 |
| `.claude/hooks/guard-delete.mjs` | 113 |
| `.claude/hooks/guard-done-evidence.mjs` | 249 |
| `.claude/hooks/guard-inline-backslash.mjs` | 225 |
| `.claude/hooks/guard-jira-fields.mjs` | 264 |
| `.claude/hooks/guard-long-foreground.mjs` | 197 |
| `.claude/hooks/guard-merge-head.mjs` | 404 |
| `.claude/hooks/guard-no-verify.mjs` | 81 |
| `.claude/hooks/guard-settings-stash.mjs` | 129 |
| `.claude/hooks/japanese-reply.mjs` | 153 |
| `.claude/hooks/link-paths.mjs` | 122 |
| `.claude/hooks/main-checkout-stale.mjs` | 97 |
| `.claude/hooks/no-idle-stop.mjs` | 130 |
| `.claude/hooks/plain-terms.json` | 7 |
| `.claude/hooks/plain-terms.mjs` | 65 |
| `.claude/hooks/project.json` | 11 |
| `.claude/hooks/protect-secrets.mjs` | 345 |
| `.claude/hooks/review-before-pr.mjs` | 562 |
| `.claude/hooks/save-agent-report.mjs` | 77 |
| `.claude/hooks/wait-needs-next.mjs` | 67 |
| `.claude/settings.json` | 393 |
| `.claude/skills/away/SKILL.md` | 41 |
| `.claude/skills/aws-session/SKILL.md` | 38 |
| `.claude/skills/design-decisions/SKILL.md` | 18 |
| `.claude/skills/end-day/SKILL.md` | 31 |
| `.claude/skills/retro/SKILL.md` | 17 |
| `.claude/skills/sec-check/SKILL.md` | 29 |
| `.claude/skills/start-day/SKILL.md` | 25 |
| `.claude/skills/story/SKILL.md` | 53 |
| `.claude/skills/whats-new/SKILL.md` | 18 |

### PR 6：テスト（86）

| ファイル | 行数 |
| --- | --- |
| `backend/tests/__init__.py` | 0 |
| `backend/tests/api_helpers.py` | 142 |
| `backend/tests/conftest.py` | 137 |
| `backend/tests/dynamo_helpers.py` | 47 |
| `backend/tests/dynamo_sync.py` | 247 |
| `backend/tests/permissions_table.py` | 460 |
| `backend/tests/test_api_audit.py` | 256 |
| `backend/tests/test_api_auth.py` | 436 |
| `backend/tests/test_api_comments.py` | 662 |
| `backend/tests/test_api_ecus.py` | 665 |
| `backend/tests/test_api_items_increased.py` | 193 |
| `backend/tests/test_api_master.py` | 558 |
| `backend/tests/test_api_matrix.py` | 424 |
| `backend/tests/test_api_matrix_csv.py` | 312 |
| `backend/tests/test_api_review.py` | 400 |
| `backend/tests/test_api_save_conflict.py` | 238 |
| `backend/tests/test_api_users.py` | 1275 |
| `backend/tests/test_api_versions.py` | 185 |
| `backend/tests/test_api_workflow.py` | 568 |
| `backend/tests/test_app.py` | 11 |
| `backend/tests/test_auth.py` | 284 |
| `backend/tests/test_cache_control.py` | 157 |
| `backend/tests/test_concurrent_approval.py` | 314 |
| `backend/tests/test_config.py` | 126 |
| `backend/tests/test_config_backend.py` | 100 |
| `backend/tests/test_conflict_409.py` | 80 |
| `backend/tests/test_constraints.py` | 490 |
| `backend/tests/test_cors.py` | 134 |
| `backend/tests/test_db_roles.py` | 644 |
| `backend/tests/test_dynamo_reads.py` | 267 |
| `backend/tests/test_dynamo_repository.py` | 374 |
| `backend/tests/test_dynamo_tables.py` | 47 |
| `backend/tests/test_fixtures_export.py` | 244 |
| `backend/tests/test_health.py` | 50 |
| `backend/tests/test_lambda_build.py` | 73 |
| `backend/tests/test_lambda_handler.py` | 101 |
| `backend/tests/test_migrations.py` | 235 |
| `backend/tests/test_origin_verify.py` | 151 |
| `backend/tests/test_permissions.py` | 395 |
| `backend/tests/test_seed.py` | 230 |
| `frontend/src/App.test.tsx` | 1074 |
| `frontend/src/AssessmentForm.conflict.test.tsx` | 362 |
| `frontend/src/AssessmentForm.test.tsx` | 1043 |
| `frontend/src/AuditLog.test.tsx` | 255 |
| `frontend/src/Comments.test.tsx` | 428 |
| `frontend/src/EcuList.test.tsx` | 119 |
| `frontend/src/Login.test.tsx` | 107 |
| `frontend/src/Master.test.tsx` | 344 |
| `frontend/src/Matrix.test.tsx` | 527 |
| `frontend/src/PasswordForm.test.tsx` | 111 |
| `frontend/src/ReviewCell.test.tsx` | 299 |
| `frontend/src/Users.test.tsx` | 579 |
| `frontend/src/VersionDiff.test.tsx` | 365 |
| `frontend/src/api.test.ts` | 179 |
| `frontend/src/dockerignore.test.ts` | 18 |
| `frontend/src/fixtures.test.tsx` | 273 |
| `frontend/src/no-raw-html.test.ts` | 72 |
| `frontend/src/pendingTexts.test.tsx` | 552 |
| `frontend/src/test-setup.ts` | 7 |
| `frontend/src/vite-config.test.ts` | 9 |
| `infra/classic/tests/app_alb.tftest.hcl` | 443 |
| `infra/classic/tests/cloudfront.tftest.hcl` | 163 |
| `infra/classic/tests/network_db.tftest.hcl` | 156 |
| `infra/modules/web_front/tests/web_front.tftest.hcl` | 383 |
| `infra/serverless/tests/serverless.tftest.hcl` | 295 |
| `tests/ci/test_audit.py` | 220 |
| `tests/ci/test_counts.py` | 405 |
| `tests/ci/test_dependabot.py` | 142 |
| `tests/ci/test_report.py` | 258 |
| `tests/ci/test_workflow.py` | 368 |
| `tests/compose/compose.test.mjs` | 250 |
| `tests/compose/config.mjs` | 116 |
| `tests/docs/test_assurance.py` | 351 |
| `tests/hooks/answer-first.test.mjs` | 169 |
| `tests/hooks/fix-only-and-sleep-loop.test.mjs` | 194 |
| `tests/hooks/guard-aws-cost-ask.test.mjs` | 280 |
| `tests/hooks/guard-commit.test.mjs` | 289 |
| `tests/hooks/guard-drive-path.test.mjs` | 151 |
| `tests/hooks/guard-jira-execute.test.mjs` | 187 |
| `tests/hooks/guard-merge-head.test.mjs` | 282 |
| `tests/hooks/hooks.test.mjs` | 1853 |
| `tests/hooks/link-paths.test.mjs` | 169 |
| `tests/infra/functions.test.mjs` | 89 |
| `tests/infra/guardrails.test.mjs` | 897 |
| `tests/infra/web-front-module.test.mjs` | 71 |
| `tests/web/nginx.test.mjs` | 440 |

## 結果

| PR | 観点 | 直したファイル | 直さなかったファイルと理由 |
| --- | --- | --- | --- |
| 1-1 | 13（ライセンス） | `LICENSE`（新しく作った）、`README.md`（ライセンスの節と、外から持ってきたものの条件） | 外から持ってきたもの（スクラムガイドの写し、パスワードの一覧）は、元のライセンスのまま |
| 1 | 2（経緯）・4（長さ） | `docs/design-decisions.md`（758行）を、目次とテーマ別の6ファイル（`docs/design/`）に分けた。`docs/claude-setup.md`・`SECURITY.md`・`docs/assurance/` の見出しと説明から経緯を外した（[PR #193](https://github.com/Hayato-F110/ecu-sec-3tier/pull/193)） | `docs/assurance/` の証拠の日付・コミットは、記録そのものなので残した。`docs/spec.md`・`docs/dynamodb-design.md` は未着手 |
| 1 | 2（経緯） | `CLAUDE.md`（28か所）。決めた日と課題番号を外し、理由だけを残した。決まりを変えるときにオーナーの承認が要ることは、先頭の1文にまとめた | エピック・ストーリーのキーと、キーの書き方の例（このプロジェクトの作業で使う） |
| 1 | 2（経緯）・6（古い記述） | `docs/spec.md`：日付・決めた人・課題番号を消し、今の仕様と理由だけを残した。API の入口・表の列・監査ログの操作名・上限の値をコードと突き合わせ、抜けていた CSV の出力の記録を足し、決める前の書き方のまま残っていた所（API の説明のページ）を直した | テストの一覧（`docs/test-plans/`）へのリンクは、根拠をたどるために残す |
| 1 | 2（経緯）・6（古い記述） | `docs/dynamodb-design.md`：読み方・項目の中身・取引に入れるものをコードと突き合わせ、設計のときのまま実装と違っていた所を書き直した | 表の番号（K1 など）は、コードのコメントが指すので残す |
| 1 | 6（古い記述） | `README.md`：スプリント8・9の行、DynamoDB 用の読み書きの行数。`env.example`・`docs/design/state-and-audit.md` は、課題番号・日付を外した | `README.md` の、AWS で値を測った日（いつの値かが要るため）。起動のコマンドは、この見直しでは流し直していない |
| 2 | 2（経緯） | `backend/app/` の28ファイルと `backend/Dockerfile`・`backend/pyproject.toml`。課題番号・レビューの回・決めた日・守りの決まりの番号を消し、理由だけを残した | `backend/alembic/versions/` は、DB に適用した順の記録なので変えない。`dynamo_*.py` の K1〜K7 は、`docs/dynamodb-design.md` の表を指すので残し、そのことを先頭に書いた |
| 2 | 3（コメント） | `repository.py`・`dynamo_repository.py`・`seed.py`・`schemas.py`・`api/master.py` に、区切りの見出しと「なぜか」を足した | 名前だけで意味が分かる短い関数・入れ物の定義が並ぶ所には足さない |
| 2 | 4（長さ） | なし | `db_roles.py` の `verify`・`set_role`、`seed.py` の `seed` などは、上から順に1回だけ流す手順なので分けない。`repository.py`・`dynamo_repository.py` は、同じ関数の組を1つのファイルで見比べるので分けない |
| 2・4 | 4（長さ）：40行を超える Python の関数13（テスト以外）の理由の記録 | なし（`tmp/s47/long_funcs.py` で測り直して13。どれも役割は1つで、複雑さは ruff C901 の上限10以内） | 名前つきの記録。`verify`（86行）・`set_role`（84行）・`apply`（55行）：権限を外してから付ける順番そのものが守りなので、分けると順番が散る。`seed`（59行）・`add_history`（67行）：版の履歴を出来事の時刻の順に作る1本の流れ。`add_comment`（64行）・`review`（60行）・`save_draft`（44行）：行のロック → 再確認 → 入力の誤り（422）→ 状態（409）→ 書き込み → 確定、の順番が守りの決まり3・4で、分けると順番の確かめが散る。`create_user`（42行）：会社・役割・メール・パスワードの検査を、決めた順に並べた1本。`export_matrix_csv`（56行）：条件の読み取り → CSV → 監査ログ → 応答の1本の流れ。`create_app`（48行）：設定に応じて保存先・入口・守りの部品を、組み立てる順に並べる。`build_items`（48行）：PostgreSQL の表を1つずつ DynamoDB の項目に写す並びで、表を足すと1ブロック増えるだけ。`tools/ci/report.py` の `main`（45行）：件数・失敗・飛ばしを、結果のまとめに出す順に確かめる1本 |
| 2 | 5（重なり） | `repository.py`：「ECU ごとの最新の版」の問い合わせ4か所を、1つの関数（`_newest`）に寄せた | `repository.py` と `dynamo_repository.py` は DB の仕組みが違うので寄せない。同じ動きであることは、同じテストを両方で流して確かめる |
| 2 | 6（古い記述） | `repository.py`（「今は PostgreSQL 用だけ」）、`models.py`（「Day 6 から」）、`config.py`・`origin_verify.py`（「今までどおり」） | — |
| 3 | 2（経緯）・4（長さ） | `frontend/src/` の経緯の記述を消した。`AssessmentForm.tsx`（645行）を、`AssessmentForm.tsx`（流れ）・`AssessmentParts.tsx`（入力の表と知らせ）・`assessmentRows.ts`（画面を含まない計算）に分けた（[PR #207](https://github.com/Hayato-F110/ecu-sec-3tier/pull/207)） | `api.ts`（約600行）は分けない。API を呼ぶ関数と応答の型を、`backend/app/schemas.py` と1対1で見比べるため |
| 3・6 | 1（先頭の説明） | 画面のアプリ16ファイルと、テスト・テストの準備18ファイルの先頭に、何をするか・どのファイルとつながるかを書いた。検査 `frontend/src/file-headers.test.ts` を足し、説明のないファイルがあれば落ちるようにした | 検査は、説明があるかだけを見る。中身が役に立つかは、読んで確かめる |
| 3 | 3（コメント） | `App.tsx`・`Master.tsx`・`Matrix.tsx`・`Users.tsx` など11ファイルの、説明のない長い所に「なぜか」の1行を足した | 表の見出し・入力の欄が並ぶだけの所は、見れば分かるので足さない |
| 2・3・5 | 3（コメント）：テスト以外で、コメントなしが40行以上続く所（2026-12-21 に `tmp/s47/measure_now.py` で数え直して17） | 11か所に「何のため・なぜか」の1行を足した：`repository.py`（行のロック、DB の時計、回答の親の質問の探し方）、`dynamo_repository.py`（ロックの代わり、ECU ごとに読む理由、コメントの置き場所）、`AssessmentForm.tsx`（承認を止める所、ボタンの決まり）、Hook 6つ（`guard-merge-head`・`guard-aws-cost`・`guard-commit`・`protect-secrets`・`guard-done-evidence`・`link-paths` の入口と読み取りの分かれ目）。直したあとは6か所 | 残した6か所：`Matrix.tsx` 276行目（絞り込みの選ぶ欄3つ）、`Master.tsx` 140行目・220行目（登録の入力の欄）、`Users.tsx` 80行目（追加の入力の欄）は、入力の欄が並ぶだけで、見出しの文字が説明になっている。`infra/classic/variables.tf`・`infra/modules/web_front/variables.tf` の先頭は、変数の定義の並びで、どれにも `description`（説明）があり、値に決まりのある変数には、理由を書いた `error_message` がある |
| 3 | 6（古い記述） | `api.ts`（「API が3つだけ」）・`index.css`（「Day 5 以降」）は、経緯を消したときに直した。「今は」「まだ」「Day」「見直す」で画面のコードを探し、ほかになかった | — |
| 3・6 | 7（複雑さ） | ESLint の `complexity`（10まで）を検査に足し、超えていた8つの関数を分けた。`AssessmentForm.tsx` の部品は43から10以下にした（できることの判断と、保存を断られたあとの計算は `assessmentRows.ts`、見た目は `AssessmentParts.tsx`）。ほかは `Comments.tsx`・`Matrix.tsx`・`VersionDiff.tsx` と、テストの部品 `like.ts`・`pendingTexts.test.tsx` | — |
| 3 | 5（重なり） | `AssessmentForm.tsx`：保存と、申請・承認・差し戻しが別々に持っていた「409 のあとの読み直し」を1つの関数に寄せた | 見本（`fixtures/`）を使うテストの前置きは、テストごとに読めるように残す |
| 4 | 2（経緯） | `infra/` の `.tf`・テスト・`user_data.sh.tftpl`、`.github/workflows/`・`tools/ci/`・`docker-compose.yml` の説明の文。CI の手順の名前2つ（`tests/ci/ci.expected.json` に写した）（[PR #206](https://github.com/Hayato-F110/ecu-sec-3tier/pull/206)） | セキュリティグループの `description`（変えると AWS 上で作り直しになる）、`dependabot.yml` の課題番号（PR の題名に使う） |
| 5 | 2（経緯） | Hook のうち、`answer-in-final`・`guard-aws-cost`・`guard-commit`・`guard-done-evidence`・`guard-jira-fields`・`guard-long-foreground`・`guard-merge-head`・`protect-secrets`・`main-checkout-stale`・`review-before-pr` のコメントと説明の文。`main-checkout-stale`・`guard-done-evidence` は、画面に出す文の課題番号も消した | 残した課題番号：`answer-first`（テストの一覧へのリンク）、`no-idle-stop`（受け入れた残るリスクの記録の場所と、キーの形の例）、`guard-aws-cost`（設計案へのリンク）、`guard-done-evidence`・`review-before-pr`・`protect-secrets`（キーやフォルダ名の例） |
| 5 | 2（経緯） | スキル7本（`.claude/skills/` の42か所）。決めた日・課題番号・過去の出来事を外し、一般的な理由に言いかえた。手順の中身は変えていない | `story` の、課題キーとフォルダ名の書き方の例（2か所） |
| 6 | 2（経緯） | `backend/tests/`・`frontend/src/` のテスト・`tests/`（hooks・ci・compose・infra・docs・web）のコメントから、課題番号・レビューの回・決めた日を外した。テストの中身（期待する値）は変えていない | テストの先頭の1行（D2）。`tests/` と画面のテストの題名にある番号（172件）は、D2 の対象がコメントなので残した。題名を変えると、前の CI の記録と名前で比べられなくなる。Hook に渡す見本の入力の課題キーも残した |
| 2・4・6 | 7（複雑さ） | ruff の C901（10まで）を検査に足し、超えていた Python の6つの関数を分けた（`dynamo_copy.py`・`dynamo_repository.py`、`tools/ci/` の `counts.py`・`report.py`、テストの `dynamo_sync.py`・`test_workflow.py`） | — |
| 5・6 | 6（古い記述） | `format-and-lint.mjs`・`guard-long-foreground.mjs`、`tests/compose/config.mjs`、`test_api_ecus.py`・`test_constraints.py` の、日程（Day）やその時の出来事で書いた説明 | `infra/classic/security.tf` の `description`（変えると AWS 上で作り直しになる） |
| 5・6 | 7（複雑さ） | `tests/infra/guardrails.test.mjs` の `problems`（83。いちばん複雑だった関数）を、決まり1つずつの関数と、種類ごとの割り当ての表に分けた。分ける前後の答えを、実際の `.tf` をランダムに壊した入力で突き合わせた | Hook とその他の `tests/*.mjs` の、10を超える44の関数。多くは、文字を1つずつ読んで引用・かっこを見分ける処理（`guard-commit.mjs` の74など）と、条件を1行に1つずつ並べて止める・通すを決める処理。分けると条件の順番が見えにくくなり、順番を誤ると守りが外れる。ESLint は `?.`・`??` も分かれ道に数えるので、数ほど入り組んではいない |
| 5 | 4（長さ） | なし | `review-before-pr.mjs`・`guard-aws-cost.mjs`（どちらも約560行）は、1つの判断のための部品だけで、ほかのファイルから使う所が少ない。1ファイルで写せるほうが流用しやすいので分けない |
| 4 | 5（重なり） | なし | Terraform のテストの前置き（偽の AWS の値）は3ファイルで似ているが、どの値を見ているかが1ファイルで分かるように残す。テストは重なりを残してよい（観点5の「直さない目安」） |
| 4 | 7（複雑さ） | なし（`tools/ci/` は上の Python の行） | Terraform の文は条件の分かれ道がほとんどないので、測る対象にしない |
| 全部 | 8（名前） | なし。Python は ruff の N で調べた | 例外の名前3つ（`Conflict`・`TooLarge`・`Stop`）は、Error を付けなくても意味が分かる。日本語のテストの名前は、確かめることをそのまま書くため |
| 全部 | 9（使っていないもの） | なし。Python（ruff の F・ERA）、画面（ESLint と型の検査）、Hook と `tests/*.mjs`（ESLint の `no-unused-vars`）で調べ、0件 | — |
| 全部 | 10（環境で変わる値） | なし。場所・リージョン・ポートを探した | アプリの値は `config.py`、Terraform は `variables.tf` にまとまっている。ポート番号（5432・8000）は、Terraform と compose に直に書いてあるほうが、受け付けの規則として読める。ずれはテストで見つかる |
| 5 | 11（エラーの扱い） | Hook の、失敗を受け止めて先へ進む21か所に、見逃してよい理由（止める側か、通す側か）を書いた | Python は、広すぎる受け止め（`except Exception` など）が0件 |
| 5・6 | 2（経緯。探し直し） | 前は課題キー（`SC3-`）を中心に探し、別のプロジェクトの番号・名前と「11/15 に」の形の日付を見落としていた。Hook 16本とテスト3本を、理由だけの文に直した。画面に出す文の番号も消した | 用語の一覧（`plain-terms.json`）の `since` は、いつ足した言葉かの値なので残す |
| 4・5 | 2（経緯。残り） | `dependabot.yml` の説明の課題番号2つ（いつ決めたかの番号）と、`retro` の手順にあった別のプロジェクトの名前を外した | `dependabot.yml` の `prefix` の課題キー（PR の題名に付ける値） |
| 2・5 | 5（重なり。API） | なし。`master.py` は、`users.py` の確かめ直し・記録・断りの3つの関数（`lock_company_and_recheck`・`log`・`unprocessable`）を呼んでいて、重なりはすでに1か所に寄っている | — |
| 5 | 5（重なり。Hook） | なし。同じ名前の関数が7組ある（`isAbsolute`・`joinDir`・`stripHeredocs`・`cellsOf`・`bare`・`toSlash`・`normalize`）が、中身と判断はそれぞれ違う。例：`stripHeredocs` は、`guard-delete` ではシェルに渡す heredoc の中身を残して調べ、`guard-merge-head` では消す | 1つにまとめると、片方の Hook の判断を変えたときにもう片方の守りが変わる。Hook は1ファイルずつ写して流用できるほうがよい（観点4の行と同じ理由） |
| 6 | 5（重なり。テスト） | なし。API のテストでは `last_log`（4ファイル）と `login`（2ファイル）が同じ中身、`tests/hooks/` では Hook を呼ぶ部品（`runHook` など）がファイルごとにある | 観点5の「直さない目安」（テストは、読みやすさを優先して重なりを残してよい）。片方だけ変えても、本番の動きは変わらず、テストが落ちて気付く |
| 1 | 12（文書の分け方） | `docs/claude-setup.md` に「`CLAUDE.md` を写すとき（節ごと）」の表を足した。`CLAUDE.md` の10の節ごとに、どのプロジェクトでもそのまま使えるか・書き直すか・何を直すかを書いた | `CLAUDE.md` は分けない。Claude Code が毎回読むのは1つのファイルなので、2つに分けると片方を読まずに動くおそれがある。分け方は表で示す |
| 5 | 12（文書の分け方） | なし。スキル（`.claude/skills/`）を `マージ`・`code-review`・`完了条件` などの語で全部調べ、`CLAUDE.md` の決まりを写さず、節の名前で指していることを確かめた | Hook の画面に出す文が `CLAUDE.md` の決まりと重なる所は、観点12の「直さない目安」（守りの決まりは、Hook の文と重なってもよい） |
| 全部 | 6（古い記述。突き合わせ） | なし。2026-12-21 に main（7ad876d の前後）で突き合わせ、すべて今の状態と合っていた。README：起動のコマンド（`docker compose up -d --build`）を流して終了コード 0・画面 200・`/api/health` が ok、見本の利用者3人が DB にあること、環境変数の名前4つが `env.example` にあること、リンク先のファイルがあること。`SECURITY.md`：非公開の報告・Secret scanning・Push protection が有効（GitHub の API で確かめた）、毎週の検査の時刻（日本時間の指定あり）。`docs/assurance/`：検査 31件が成功。`docs/design/`：書いてあるテストの名前68とファイルが、すべて今のコードにある | 画面からのログインは、パスワードのファイルを読まない決まりのため、Claude は流していない。ログインの仕組みは API のテスト（`backend/tests/test_api_auth.py`）が CI で確かめている |
