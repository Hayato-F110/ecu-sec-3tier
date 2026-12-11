---
name: whats-new
description: Claude Code の最近の新機能を公式の変更履歴で調べ、このプロジェクトで役立ちそうなものを最大3つ紹介する（/start-day の手順にも入っている）
disable-model-invocation: true
---

Claude Code の最近の新機能を調べてください。

1. 今の版を確かめる。`claude --version` はターミナルの CLI の版で、VS Code の会話は拡張機能の版で動く（別の版のことがある）。`echo $CLAUDE_CODE_ENTRYPOINT` が `claude-vscode` なら、`ls -d ~/.vscode/extensions/anthropic.claude-code-*` の版も見て、両方を書く（2026-12-03 に、CLI の版だけを見て「更新するまで使えない」と誤って書いたため）
2. 公式の変更履歴（https://code.claude.com/docs/en/changelog）を読み、`docs/devlog/` の「Claude Code の新機能メモ」に記録した版より新しい変更を把握する（`grep -rn "新機能メモ" docs/devlog` で前回の記録を探す。記録がなければ、最近2週間の変更を見る）。新しい変更がなければ「新しいものなし」と伝えて終える
   - `/changelog`（2.1.345 で `/release-notes` から名前が変わった）はオーナーが実行する組み込みコマンドなので、必要なら実行と結果の貼り付けを頼む
3. 次の観点で **最大3つ** 選ぶ（役立つものが少なければ、数を合わせずに減らす）
   - このプロジェクト（FastAPI・React・Docker・Terraform・AWS、Jira・GitHub の連携、Hook・スキル・サブエージェント）で今週試せるもの
   - オーナーの仕事（車載ソフト開発、C言語、セキュリティ分析）で役立ちそうなもの
4. それぞれ：何ができるか（1〜2行）／QCD のどれに効くか／試し方（手順・コマンド）／注意点（費用、今の版で使えるか、会社で使うときの注意）
5. 今日の devlog に「Claude Code の新機能メモ（版 x.y.z、日付）」として追記する（変更履歴で読んだ最も新しい版と、選んだものを書く。選んだものがなくても版は書く）。devlog がまだなければ、この節だけで作る。**書いたらすぐにコミットする**：`origin/main` から文書だけのブランチ（`feature/SC3-xx-whats-new-MMDD`。xx はその日のストーリー）を作ってコミットし、PR を出して、CI が緑になったらマージする（文書だけの PR なので Claude が決める）。`/end-day` の devlog の書き足しは、別の PR にする（2026-12-02 にオーナーが決めた。コミットを `/end-day` まで待つと、main の作業場所に未コミットの変更が1日中残るため）。`/start-day 確認だけ` のときは、書かずに示すだけ

変更履歴に書かれていない機能を推測で紹介しない。今の版にない機能は、その旨と更新の方法を伝える。出典の URL を添える。
