# ECU セキュリティ対策状況の管理システム（ecu-sec-3tier）

サプライヤが ECU のセキュリティ対策状況を入力・承認し、メーカー（OEM）が承認済みの内容を一括で確認する業務システム。
同じ3層のアプリ（画面・処理・保存）を、**ローカル → AWS 従来型 → AWS サーバーレス** の3通りで動かし、構成の違いを説明できるようになることを目指す個人の練習プロジェクト。

> 状態：2026-11-22 に開始し、2026-12-21 まで（スプリント10）。完了条件6つはすべて満たした（2026-12-13 に確認）。そのあと、コードと文書の整理（ISO/IEC 25010:2023 の観点）と、次のプロジェクトへの引き継ぎ（[docs/next-project/](docs/next-project/CLAUDE-START.md)）を行った。AWS は無料プランのクレジットの範囲で使い、確かめたら毎回 `terraform destroy` で消した

データはすべて架空（ダミー）。実在の会社・ECU・対策の情報は含まない。

## 報告の資料

| 資料 | 内容 |
| --- | --- |
| [結果報告（PDF、51枚）](docs/slides/sc3-report.pdf) | すぐ読める版。本編33枚：目的と作ったもの・完了条件と結果、スケジュールと Jira・ふりかえり、守るものと脅威・3つの環境の構成図と比較・状態と承認の流れの図、品質保証（要件とテスト・テストが不具合を見つけるかの確かめ・静的解析・部品表と脆弱性）、失敗と対策・Claude の使い方・リファクタリング・次の案。付録18枚：質疑応答、テストと設計の根拠の一覧、技術の目的、構成図の詳細、用語、データの設計の図、テストの件数の伸び、作業項目の累積フロー図、ひな形 |
| [結果報告（PowerPoint）](docs/slides/sc3-report.pptx) | 同じ中身の、編集できる版 |

Claude Design（Claude Code の会話の中）で作った。数字は 2026-12-21 の時点のもの（テストの件数は main の CI の実行の結果、作業項目の数は Jira）。図の元（Mermaid）は [docs/slides/diagrams/](docs/slides/diagrams/)。

## 何を作るか

各 ECU サプライヤが、自社 ECU の対策状況（セキュアブート、メッセージ認証（SecOC）、デバッグポートの無効化、鍵管理、更新ソフトの署名検証、脆弱性の監視など）を入力し、社内で承認する。メーカーは、承認済みの内容だけを全 ECU 分まとめて確認し、確認完了か修正依頼を記録する。

| 所属 | 役割 | できること |
| --- | --- | --- |
| メーカー | システム管理者 | 会社・ECU・対策項目の登録、全社のユーザー管理、監査ログの閲覧 |
| メーカー | 確認者 | 全 ECU の承認済み内容の一括閲覧、確認完了の記録、修正依頼、質問コメント、CSV 出力 |
| サプライヤ | 管理者 | 自社ユーザーの追加・役割変更・無効化 |
| サプライヤ | 入力者 | 自社 ECU の対策状況の入力・更新、承認申請 |
| サプライヤ | 承認者 | 自社の申請の承認・差し戻し、メーカーへの回答コメント |

### 承認フロー

![承認された版だけがメーカーに公開される](docs/images/approval-flow.png)

- 承認済みの版は上書きしない。更新は新しい版を作り、新しい版が承認されるまでメーカーには前の承認版を見せる
- 申請者本人は承認できない（職務分離）。差し戻し・修正依頼には理由が必須
- 状態の変更は画面ではなく API 側で検証し、すべて監査ログに残す

詳しい仕様は [docs/spec.md](docs/spec.md)。

## 3層 × 3つの環境

![同じ3層アプリを3つの環境で動かす。費用が出るのは AWS 従来型だけ](docs/images/three-tier-environments.png)

| 層 | ローカル（Phase 1・2） | AWS 従来型（Phase 3） | AWS サーバーレス（Phase 4） |
| --- | --- | --- | --- |
| 画面（プレゼンテーション層） | React（Vite・TypeScript）＋ nginx | S3 ＋ CloudFront | S3 ＋ CloudFront |
| 処理（アプリケーション層） | Python（FastAPI） | EC2 のコンテナ（ALB の後ろ） | Lambda（FastAPI ＋ Mangum）＋ API Gateway |
| 保存（データ層） | PostgreSQL（Docker） | RDS for PostgreSQL（プライベートサブネット） | DynamoDB |

アプリのコードはほぼそのままで、動かす場所だけを変える。2つの AWS 構成の違いは下の比較表のとおり。

### 2つの AWS 構成の比較

東京（ap-northeast-1）で実際に作って測った値。従来型は 2026-12-05・12-07・12-12、サーバーレスは 2026-12-12。確かめの記録は [SC3-20](docs/test-plans/SC3-20.md)・[SC3-23](docs/test-plans/SC3-23.md)。

| 観点 | 従来型（ALB・EC2・RDS） | サーバーレス（API Gateway・Lambda・DynamoDB） |
| --- | --- | --- |
| 費用 | 動いている時間で課金。使わなくても1時間 約 0.091 ドル、1か月（730時間）動かし続けると約 66 ドル（料金表からの見込み） | 使った分で課金。今日の量は無料の枠の中（S3 は1セント未満の見込み） |
| 作る時間 | 約6分。API が応答するまで、始めから約15分（EC2 の起動と Docker の用意） | 約3分。できたらすぐ応答する |
| 消す時間 | 3〜4分 | 約3分 |
| 応答の速さ：死活確認（2回目以降の中央の値） | 0.02秒 | 0.04秒 |
| 応答の速さ：ログイン（同上） | 1.5秒（サーバーレスより遅い原因は確かめていない） | 1.1秒（パスワードの照合は重い計算で、割り当てた CPU が小さいためと見ている） |
| しばらく使わなかったあとの1回目 | 0.2秒 | 6.4秒（Lambda の起動 約3〜4秒を含む） |
| 混んだとき | EC2 1台の力まで。超えると遅くなる | Lambda は自動で増える。DynamoDB は決めた容量（読み毎秒8）を超えると待たされる。1人の通しの確かめでも5回待たされた（自動の再試行で結果は正常） |
| 設計の難易度 | 難しいのはネットワーク（VPC・サブネット・受け付ける相手の制限）。アプリと SQL は手元のまま動く | 難しいのはデータの設計。読み方を先に全部決めてキーを作る。アプリにも DynamoDB 用の読み書きの層（約1,200行。PostgreSQL 用は約780行）が要った。ネットワークの設計はほぼない |
| 拡張性：利用者が増える | 今は EC2 1台。増やすには自動で台数を変える設定が要る（この練習では作っていない） | Lambda は自動で増える。DynamoDB は容量の設定を上げる（上げると無料の枠を超える） |
| 拡張性：機能が増える | SQL なので、新しい集計・検索を足しやすい | 新しい読み方のたびに、キーか索引の見直しが要ることがある |
| 運用 | OS・Docker・DB の版を自分で見る | OS は AWS が見る。依存とランタイムの版は自分で見る |
| 会社ごとの分離 | SQL の絞り込み | 区画のキーの絞り込み。同じテスト（他社は 404）が両方で通る |
| 監査ログの守り | DB の権限で、書き換えも消すこともできない | 消すことは権限で止まる。同じキーへの上書きはアプリの条件で止める（権限では止まらない） |
| 入口の守り | ALB が CloudFront の出口と秘密のヘッダーを確かめる。違えば API に届かない | API が秘密のヘッダーを確かめる。違えば 403 だが、Lambda は1回動く |
| 同時の操作 | 行のロックで順番を待つ | 条件つきの書き込みで、あとの方を 409 で断る |
| 向いている場面 | いつも使う、SQL で自由に集計したい、最初の1回も待たせたくない | 使う時間が少ない・波がある、読み方が先に決まっている |

### どちらを選ぶか（オーナーの説明）

案は Claude が書き、どちらを選ぶかはオーナーが決めた。

> 選ぶなら、使う時間が少ないシステムはサーバーレス、いつも使い、集計の要望が増えそうなシステムは従来型です。実務なら集計の要望が増えそうなので、私なら従来型を選びます。
>
> 従来型は、使わなくても月に約66ドル（約1万円）かかります。これは技術者の作業 約2時間分です。集計の追加で月に2時間以上の手間が減るなら、従来型の方が得です。

前提：730時間 × 0.091 ドル、1ドル150円、作業1時間5,000円（円の2つは仮の値）。サーバーレスの費用は 0 ドルとみなした。集計の追加で減る時間は測っていない。

## 進み具合

| スプリント | 期間 | Day | ゴール | 結果 |
| --- | --- | --- | --- | --- |
| [1](docs/retro/sprint-1.md) | 11/22〜11/24 | 1〜3 | 準備が終わり、API で対策状況を保存できる | 達成 |
| [2](docs/retro/sprint-2.md) | 11/25〜11/26 | 4〜6 | ローカルで3層が動き、ログインできる | 達成 |
| [3](docs/retro/sprint-3.md) | 11/26〜11/30 | 7〜9 | 会社ごとのデータ分離、承認フロー、メーカーの修正依頼・コメントが動く | 達成 |
| [4](docs/retro/sprint-4.md) | 11/30〜12/03 | 10〜12 | 管理機能と CI が完成。AWS 上に RDS ができる | 達成 |
| [5](docs/retro/sprint-5.md) | 12/04〜12/06 | 13〜15 | AWS 従来型が完成し、DynamoDB のキー設計ができる | 一部（従来型の通しの確かめは 12/07 に完了） |
| [6](docs/retro/sprint-6.md) | 12/07〜12/09 | 16〜18 | サーバーレス版の完成と比較表 | 一部（残りはスプリント7へ） |
| [7](docs/retro/sprint-7.md) | 12/10〜12/12 | 16〜18 | サーバーレス版の完成と比較表（2回目）、プロジェクトの完了 | 達成（品質保証の論証の仕上げは残り） |
| [8](docs/retro/sprint-8.md) | 12/13〜12/15 | 改善 | プロジェクトの完了（2回目） | 一部（完了条件は確認済み。改善の課題が残り） |
| [9](docs/retro/sprint-9.md) | 12/16〜12/18 | 改善 | プロジェクトの完了（3回目） | 一部（報告の資料の仕上げとリファクタリングが残り） |
| [10](docs/retro/sprint-10.md) | 12/19〜12/21 | 改善 | プロジェクトの完了（4回目） | 達成（リファクタリングと報告の資料を完了） |

Day ごとの作業と完了条件は [docs/schedule.md](docs/schedule.md)、毎日の記録は [docs/devlog/](docs/devlog/)。

### 完了条件（すべて満たしたら終了）

2026-12-13 に確認し、6つとも満たした。

| # | 完了条件 | 結果 | 証拠 |
| --- | --- | --- | --- |
| 1 | ローカルの Docker Compose で、画面・API・DB の3層が1コマンドで起動する | 満たした | 下の「動かし方」のコマンド（2026-12-21 にも流して確かめた） |
| 2 | サプライヤの入力 → 承認 → メーカーでの一括確認 → 修正依頼・質問への回答が、画面から一通りできる | 満たした | [SC3-20 の確かめ](docs/test-plans/SC3-20.md)（従来型）・[SC3-23 の確かめ](docs/test-plans/SC3-23.md)（サーバーレス） |
| 3 | サプライヤ A のユーザーが、サプライヤ B のデータを読めないことを自動テストで確認し、GitHub Actions で通る | 満たした | [主張1の論証](docs/assurance/claim-1-company-isolation.md)。CI（`.github/workflows/ci.yml`）が PR ごとに流す |
| 4 | AWS 上の従来型構成（ALB・EC2・RDS）を Terraform で作り、動作確認後に削除できる | 満たした | [PR #149](https://github.com/Hayato-F110/ecu-sec-3tier/pull/149)（50個を作り、確かめて削除。消し残し 0） |
| 5 | 同じ機能をサーバーレス構成でも動かし、2つの構成の違いを自分の言葉で説明できる | 満たした | 上の比較表と「どちらを選ぶか（オーナーの説明）」 |
| 6 | 期間中の AWS 請求額が 0円である | 満たした（オーナーの判断） | 請求書：11月 0.00 ドル（確定）、12月 0.00 ドル（見積もり。2026-12-12 の時点） |

## 動かし方（ローカル）

Docker Desktop が必要。

```powershell
# 環境変数のファイルを作る（Git の対象外）
Copy-Item env.example .env
```

`.env` を開いて、次の値を入れる（作り方は `env.example` の説明）。

| 名前 | 入れる値 |
| --- | --- |
| `POSTGRES_PASSWORD`・`POSTGRES_APP_PASSWORD` | それぞれ別の長い乱数 |
| `JWT_SECRET_KEY` | 32バイト以上の乱数（ログインの証明書にあたるトークンの署名の鍵。空のままでは起動しない） |
| `SEED_USER_PASSWORD` | ダミーの利用者のパスワード（全員共通。空なら全員ログインできない） |

```powershell
# 画面・API・DB の3層を1コマンドで起動する（表の作成とダミーデータも自動で入る）
docker compose up -d --build

# 止める（データは残る。-v を付けるとデータも消える）
docker compose down
```

<http://127.0.0.1:8080> を開き、次のメールアドレスでログインする（パスワードは `SEED_USER_PASSWORD` の値）。

| メールアドレス | 役割 |
| --- | --- |
| `a-editor@example.com` | サプライヤ A の入力者 |
| `a-approver@example.com` | サプライヤ A の承認者 |
| `oem-reviewer@example.com` | メーカーの確認者 |

テストと検査のコマンドは [CLAUDE.md](CLAUDE.md) の「検査のコマンド」。

## 使用技術

| 分野 | 技術 |
| --- | --- |
| 画面 | React、Vite、TypeScript、Vitest、nginx |
| 処理 | Python、FastAPI、SQLAlchemy、Alembic、pytest、ruff、uv |
| 保存 | PostgreSQL 18、Amazon RDS、Amazon DynamoDB |
| 認証 | bcrypt（パスワードのハッシュ化）、JWT |
| コンテナ | Docker、docker compose |
| インフラのコード化 | Terraform |
| AWS（Phase 3） | VPC、セキュリティグループ、EC2、ALB、RDS、Systems Manager、S3、CloudFront、SSM Parameter Store |
| AWS（Phase 4） | Lambda、API Gateway、DynamoDB、S3、CloudFront |
| CI | GitHub Actions、Dependabot |
| 進め方 | Jira（スクラム、3日で1スプリント）、Claude Code |

## セキュリティ

この題材でいちばん大事なのは、**あるサプライヤのユーザーが、別のサプライヤのデータを読めないこと**。

- すべての API で、ログインユーザーの会社でデータを絞り込む（画面で隠すだけにしない）。コメントも同じ
- 他社のデータには 403 ではなく 404 を返し、存在も分からないようにする
- 新しい API を足すときは、他社のユーザーで呼んで 404 になるテストを同じ PR に入れる
- 秘密情報はリポジトリに含めない。ローカルは `.env`（Git の対象外）、AWS では SSM Parameter Store
- RDS はプライベートサブネットに置き、EC2 への接続は SSH ではなく Systems Manager（22番ポートを開けない）
- 脆弱性の報告：[SECURITY.md](SECURITY.md)（GitHub の非公開の報告の仕組みを使う）

主な設計判断と「採らなかったら何が起きるか」は [docs/design-decisions.md](docs/design-decisions.md)。

## 費用ゼロのガードレール

AWS は無料プランのクレジットの範囲で使い、請求を 0円に保つ。

- やらない：NAT Gateway、RDS のマルチ AZ・大きなインスタンス、独自ドメインの購入、使わない Elastic IP、Secrets Manager、有料プランへの切り替え
- AWS を使う日は、始めに残りのクレジットを確かめ、終わりに `terraform destroy` して使用量を確かめる
- Claude Code の Hook（`guard-aws-cost`）が、上の「やらない」を Terraform のファイルと aws CLI の段階で止める

## Claude Code の使い方

コードは Claude Code が書き、オーナーは依頼・動作確認・判断を担当する。練習の目的は「オーナーが説明できるようになること」なので、設計の理由も説明させる。

- 1ストーリーの進め方：Plan モードで設計案 → オーナーが承認 → テストを先に書く（落ちることを確かめる）→ 実装 → 確かめてコミット
- Hook・スキル・サブエージェント・権限の一覧と理由：[docs/claude-setup.md](docs/claude-setup.md)
  - 例：秘密情報のファイルへの操作を止める、費用のかかる AWS の構成を止める、レビューなしの PR を止める、完了条件の証拠なしに Jira の課題を完了にしない
- 決まりの全体：[CLAUDE.md](CLAUDE.md)

## ドキュメント

| ファイル | 内容 |
| --- | --- |
| [3層クライアントサーバー開発 練習計画.docx](<3層クライアントサーバー開発 練習計画.docx>) | 計画書（元） |
| [docs/spec.md](docs/spec.md) | 仕様（役割と権限、画面、テーブル、承認フロー） |
| [docs/schedule.md](docs/schedule.md) | 日割りとスプリント |
| [docs/design-decisions.md](docs/design-decisions.md) | 設計判断と、採らなかった場合に起きること |
| [docs/dynamodb-design.md](docs/dynamodb-design.md) | DynamoDB のキーの設計 |
| [docs/test-plans/](docs/test-plans/) | 課題ごとのテストの一覧 |
| [docs/assurance/](docs/assurance/README.md) | 品質保証の論証（主張と証拠のつながり） |
| [docs/retro/](docs/retro/) | スプリントごとのふりかえり |
| [docs/claude-setup.md](docs/claude-setup.md) | Claude Code の設定（Hook・スキル・サブエージェント・権限） |
| [docs/devlog/](docs/devlog/) | 毎日の記録 |
| [docs/handoff.md](docs/handoff.md) | 次の作業への引き継ぎ |
| [docs/refactoring-2026-12-17.md](docs/refactoring-2026-12-17.md) | コードと文書の整理の観点（ISO/IEC 25010:2023）と結果 |
| [docs/next-project/](docs/next-project/CLAUDE-START.md) | 次のプロジェクトの最初に置く文書と、引き継ぐもの・引き継がないものの表 |
| [docs/slides/](docs/slides/) | 報告の資料（PDF・PowerPoint）と、図の元 |

## ライセンス

[MIT License](LICENSE)。著作権の表示と許諾文を残せば、業務でも使える。ただし、次の表で別のライセンスを書いたものは、そのライセンスに従う。

## 素材の出典

| 素材 | 作者・出典 | ライセンス |
| --- | --- | --- |
| 図（`docs/images/`） | 自作（計画書の図） | – |
| ダミーデータ | 自作（架空の会社名・品番） | – |
| スクラムガイドの写し（[docs/reference/scrum-guide/](docs/reference/scrum-guide/README.md)） | https://scrumguides.org/ | [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) |
| よく使われるパスワードの一覧（[backend/app/data/](backend/app/data/README.md)） | [SecLists](https://github.com/danielmiessler/SecLists) | MIT License（著作権の表示は左のリンク先） |
