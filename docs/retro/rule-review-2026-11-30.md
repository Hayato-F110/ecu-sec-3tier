# ルールの見直し（SC3-46、2026-11-30）

`/doctor prompt-audit`・`/doctor`・`/skill-doctor` の結果を入れた（2026-11-30）。「案」は Claude、「決定」はオーナーが書く。

止めた回数は、会話の記録から数えた（2026-11-22〜11-30 17:48）。数えたのは「止めた」回数だけで、確認の画面を出した回数は入らない。「防いだ失敗」は、止めたことで書き直しが起きた失敗を指し、Hook がなかった場合にどうなったかまでは分からない。

## Hook

| Hook | 行数 | 止めた回数 | 防いだ失敗・分かったこと | /doctor の指摘 | 案 | 決定 |
| --- | --- | --- | --- | --- | --- | --- |
| guard-cite-sources | 313 | 23 | 最後の直し（SC3-39、11/27）のあとの10回（11/30 17:52 まで）を、止めた返答の操作らしい行で確かめた。画面の手順があったのは1回、あいまい1回、予定の表や矢印の誤り8回 | なし | **外す**（出典を添える決まりは CLAUDE.md に残す）。直しを3回重ねても誤りが多く、止まるたびに返答を書き直している | |
| wait-needs-next | 53 | 28 | 待つだけの返答を書き直させた。no-idle-stop（11/29）と目的が重なる | なし | **まとめる**：裏の処理があるときだけ見る（ないときは no-idle-stop に任せる）。「待つ」の文字だけで止めない | |
| no-idle-stop | 94 | 1 | 次の課題を残して止まる返答 | なし | 残す | |
| answer-in-final | 108 | 15 | 途中のメッセージへの答えの抜け | なし | 残す | |
| japanese-reply | 153 | 17（終わり12・道具の前5） | 英語だけの行 | なし | 残す | |
| japanese-reminder | 43 | 止めない | 道具のたびに一言を差し込むので、会話の量が増える。あっても japanese-reply は17回止まった | 決まりの繰り返し（P10） | **外す**。外したあとの japanese-reply の回数が増えたら戻す | |
| protect-secrets | 120 | 12 | 環境変数のファイル名・`.key` などの文字での停止。名前だけの誤りを含む | なし | 残す（守りに関わり、誤りの害は小さい） | |
| guard-long-foreground | 185 | 9 | 表で流した pytest・見張りなど。`/code-review` の部分は今は働かない（SC3-50）。11/30 に、検索の文字の「pytest」とパイプで誤って1回止めた（17:48 のあとなので9回に含めない） | 守られない指示（P11） | コマンドの部分は残す。**`/code-review` の部分を外し、SC3-50 を閉じる** | |
| review-before-pr | 285 | 7 | レビューのない PR。ただし2回（11/27・11/30）は、前の会話のレビューを数えない誤り | なし | 残し、**SC3-48 で直す** | |
| guard-inline-backslash | 64 | 3 | 壊れるインラインのコード | なし | 残す | |
| guard-done-evidence | 249 | 1 | 証拠のリンクの抜け | なし | 残す | |
| guard-jira-fields | 151 | 1 | 遷移でのスプリントの指定 | なし | 残す | |
| plain-terms | 65 | 1 | 説明のない用語 | なし | 残す | |
| guard-aws-cost | 115 | 0 | AWS をまだ使っていない | なし | 残す | |
| guard-delete | 113 | 0（確認は別） | 確認を出す Hook。止めた回数では測れない | なし | 残す | |
| guard-no-verify | 81 | 0 | 起きていない | なし | 残す | |
| format-and-lint | 92 | 37（編集のあとの知らせ） | 整形・静的解析の誤り | なし | 残す | |
| save-agent-report | 77 | 止めない | 報告の保存（/start-day で使う） | なし | 残す | |

## スプリント4の Hook の課題

| 課題 | 起きた回数 | 案 | 理由 | 決定 |
| --- | --- | --- | --- | --- |
| SC3-48 前の会話のレビューを数える | 2 | **作る** | 起きるたびにオーナーが PR を作っている | |
| SC3-64 検査とコミットの「;」、`git add -A` | 3（うち1は守れない形） | **作る** | 落ちたコミットが実際に残った | |
| SC3-43 wait-needs-next の理由の確かめ | 1 | **作らず閉じる** | そのあと SC3-60（no-idle-stop）で、止めてよい理由を限った | |
| SC3-44 おすすめにスクラムガイドの節 | 1 | **作らず閉じる** | 文の意味を文字で当てる形で、guard-cite-sources と同じ誤りが起きやすい | |
| SC3-45 パスをリンクに | 2 | **作る** | 実在するファイルかで判定でき、誤りが少ない | |
| SC3-50 知らせなしの `/code-review` | 1 | **作らず閉じる** | 道具を呼ぶ時点の文が記録に入らず、止める場所がない。CLAUDE.md の「仕組み」の書き方だけ直す（SC3-46 の PR） | |
| SC3-61 未投入の課題を「進行中」に | 1 | **作らず閉じる** | Hook から Jira を読めない。`/start-day` で状態を読む手順がある | |

案どおりなら、作るのは3件（SC3-48・64・45）、閉じるのは4件で、スプリント4は31 → 27ポイントになる。

## スキルとサブエージェント

使った回数は、このプロジェクトの会話の記録から数えた。`/doctor` の数える回数は全プロジェクトの合計（commit 17・whats-new 8・review 1・sec-check 1・start-day 42・end-day 44）で、数え方が違う。

| 名前 | 使った回数 | 案 | 決定 |
| --- | --- | --- | --- |
| start-day・end-day | 8・8 | 残す | |
| story | 6 | 残す | |
| design-decisions・retro・away | 2・2・2 | 残す | |
| aws-session・aws-cost-reviewer | 0・0 | 残す（Day 12 から使う） | |
| commit | 0 | **まとめる**：`/story` は「`/commit` でコミット」と書いているが、Claude からは呼べない設定（`disable-model-invocation: true`）なので、一度も使われていない。決まりを `/story` に移す（止めるのは SC3-64） | |
| sec-check | 0 | **残す**：AWS に載せる前（Day 13 より前）に使う。Claude から呼べる設定に変える | |
| review | 0 | **外す**：`/code-review` と security-reviewer で代わりができている | |
| explain・qcd・whats-new | 0・0・0 | **外す候補**：オーナーが手で打つもの。使うつもりがなければ外す | |
| security-reviewer・test-plan-reviewer | 9・7 | 残す | |

## CLAUDE.md

11,371文字（推定2,840トークン）で、警告が出る大きさ（約40,000文字）の3割。大きく削る必要はない。止めた回数は、その決まりを守らせる Hook の表を見る。

| 節 | 防いだ失敗・分かったこと | /doctor の指摘 | 案 | 決定 |
| --- | --- | --- | --- | --- |
| 冒頭（期間・費用） | 「1日5時間」は見直し済み | P2 | 直す | |
| 完了条件・技術の方針・守りの決まり | 計画書の要点。コードから分からない | なし | 残す | |
| 費用ゼロのガードレール | AWS をまだ使っていない（Day 12 から） | なし | 残す | |
| 守ること（承認・安全） | 削除の例外が、CI のない今のマージの決まりと合わない | P8 | 「CI ができるまでは、手元の検査が通って main にマージしたブランチ」を例外に足す（禁止がゆるむので、オーナーが決める） | |
| 進め方 | 経緯の記録が混ざる | P4・P11 | 経緯を短くし、決まりは残す | |
| 検査のコマンド | 長い処理・環境の注意が入っている | なし | 残す | |
| オーナーへの伝え方 | Hook の案（wait-needs-next・guard-cite-sources・SC3-50）に合わせる | P11 | Hook の決定に合わせて直す | |
| 道具 | 一覧2行は見れば分かる | D3 | 消した（オーナーの決定） | 行う |

## メモリー

31ファイル（MEMORY.md を含む）、計48,907バイト。毎回読まれるのは MEMORY.md（3,962バイト）だけで、各ファイルは必要なときに読まれる。CLAUDE.md と重なっていても、食い違わないものは害が小さい。止めた回数は数えられない。

| メモリー | 防いだ失敗・分かったこと | 案 | 決定 |
| --- | --- | --- | --- |
| jira-new-issue-fields | **食い違い**：ポイントは customfield_10034 が正しい・タスクは使わない、と書いている。このプロジェクトは customfield_10016（project.json）で、タスクを使う | 直す（project.json を正とする） | |
| sc3-project | 古い：「課題キーは仮に SC3」 | 直す | |
| jira-issue-lifecycle | 例が前のプロジェクト（NORI） | 直す | |
| watch-ci-then-merge・stay-responsive | 3,000バイト超。CLAUDE.md と重なる。出来事の記録が多い | まとめる：決まりは CLAUDE.md、ここは Hook で守れない注意だけ | |
| always-japanese・plain-terms・recommend-with-decisions・verify-done-criteria・evidence-not-diffs・no-baseless-promises・scrum-guide-basis・recommend-sprint-for-new-issue・claude-may-merge・delete-merged-branches-ok・no-personal-names-in-repo・latest-versions-and-specs・read-error-logs-first | CLAUDE.md と重なるが、食い違いは見つからなかった | 残す | |
| no-inline-scripts・check-before-commit-push・verify-before-asserting・protect-settings-never-stash・no-folders-outside-project・no-placeholders-in-owner-commands・owner-links-clickable・verify-links-before-sharing・owner-profile・time-in-hours-minutes・worktime-from-logs・jira-site-name | CLAUDE.md にない決まり・事実 | 残す | |

## `/doctor prompt-audit` の指摘（2026-11-30）

対象は CLAUDE.md・スキル・サブエージェント・個人の設定のスキル・プラグイン（メモリー・Hook・設定ファイルは対象外）。プロジェクトの分は全文、個人の設定のスキルとプラグインは検索と該当行だけを読んだ。

| # | 場所 | 指摘 | 確度 | 案 | 決定 |
| --- | --- | --- | --- | --- | --- |
| P1 | story:44 | `/commit` は Claude から呼べない設定 | 高 | commit の手順を読む形にする（commit の決まりを `/story` に移すなら不要） | |
| P2 | CLAUDE.md:5、start-day:17 | 「1日5時間」は Day 5 で見直し済み | 高 | schedule.md の見直しの結果に合わせる | |
| P3 | start-day:19、retro:17 | Day 5 だけの指示。もう当てはまらない | 高 | 消す | |
| P4 | CLAUDE.md:74・76・97、start-day:13、away:31、retro:13、end-day:26 | 過去の出来事・課題番号の記録 | 中 | 理由を短く残し、経緯を消す（Git に残る） | |
| P5 | design-decisions:10、explain:17 | 数の上限 | 中 | 読み手に合わせた長さの書き方にする | |
| P6 | 個人の設定 amazon-bedrock 171〜174行 | 強調の繰り返し | 中 | 直さない：このプロジェクトで使わず、更新で上書きされる見込み | |
| P7 | 個人の設定 aws-well-architected-review 122行 | 強調 | 中 | 直さない：P6 と同じ | |
| P8 | CLAUDE.md:55・82、away:14、end-day:21 | 削除の例外が「CI が緑」だけで、CI のない今のマージの決まりと合わない | 高 | CI ができるまでは「手元の検査が通った」も例外に入れるか、オーナーが決める（禁止がゆるむため） | |
| P9 | 個人の設定 aws-deployment 29・87行 | NAT Gateway・Secrets Manager が費用の決まりとぶつかる | 中 | 直さない：`guard-aws-cost` が止める | |
| P10 | Hook japanese-reminder | 決まりの繰り返し | 中 | 外す（Hook の表） | |
| P11 | CLAUDE.md:121・122 | 終わりの行が2種類、働かない仕組みの記載 | 中 | Hook の表の wait-needs-next と SC3-50 の決定に合わせて直す | |
| P12 | 個人の設定 amazon-bedrock 285行 | 古くなる版の名前 | 低 | 直さない | |

## `/doctor` の指摘（2026-11-30）

記録48件（2026-10-28〜11-30、全プロジェクト。このプロジェクトは9件）。トークンは文字数÷4の推定。

| # | 指摘 | 案 | 決定（2026-11-30、オーナー） |
| --- | --- | --- | --- |
| D1 | 個人の設定の AWS スキル27個が毎回約5,600トークン、使用0回。スキルの一覧があふれ、aws-serverless・aws-storage などの説明が消えている | 18個を切り、Day 12 から使う見込みの9個を残す | 行う（個人の設定の skillOverrides に反映済み） |
| D2 | MCP サーバー aws-mcp（道具の読み込みに失敗）・Claude Docs は使用0回 | このプロジェクトで切る | 行う（`/mcp disable` は VS Code の会話では使えず、まだ切れていない。S3） |
| D3 | CLAUDE.md の「道具」の一覧2行は、`.claude/` を見れば分かる | 消す | 行う（この課題の PR） |
| D4 | /usage の指摘1（95%。会話全体の割合）。サブエージェントのうち test-plan-reviewer・security-reviewer は Opus 5.5 で動いている | test-plan-reviewer だけ Sonnet にする。security-reviewer は守りに関わるので変えない | 行う（この課題の PR。次の1回で指摘の質を比べる） |
| D5 | 作業の切り替えで `/clear`（78%） | オーナーの操作 | ― |
| D6 | Hook は速い（japanese-reminder は6,964回、ふつう0.06秒）。時間を理由に外すものはない | なし | ― |
| D7 | 個人の設定の SessionStart の Hook が `aws` を動かす（上限60秒、時間の記録なし） | 起動が遅ければ調べる | ― |
| D8 | インストール・設定・版・自動モード・許可の追加 | 問題なし | ― |

## `/skill-doctor` の指摘（2026-11-30）

`/doctor` の D1 を反映したあとに流した。切った18個は一覧から外れ（「-」）、残した9個は一覧に載っている。

| # | 指摘 | 案 | 決定 |
| --- | --- | --- | --- |
| S1 | 使用0回で一覧に載るスキル9個（Day 12 から使う見込みの AWS） | 残す。スプリント5の終わりに使わなかったものを切る | |
| S2 | chrome-devtools のスキル8個は使用0回（計 約810トークン）。道具の呼び出しは3回で、記録に残る new_page の失敗が3回 | 切る（プラグインごと。画面の確認は今までどおりオーナーのブラウザで行う。要るときに戻す） | |
| S3 | （D2 の続き）aws-mcp・Claude Docs は、VS Code の会話では切れない | 切らない：aws-mcp は一覧の量が0、Claude Docs は小さい。害が出たらターミナルの `claude` で切る | |
| S4 | docx・xlsx は44日・25日使っていない（計 約640トークン） | このプロジェクトで切る（pptx は2日前に使ったので残す） | |
| S5 | プロジェクトのスキルで一覧に載るのは design-decisions・retro・story だけ（計 約140トークン） | 残す | |
