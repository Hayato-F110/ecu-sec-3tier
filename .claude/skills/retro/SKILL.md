---
name: retro
description: スプリントのふりかえりの手順。各スプリントの最終日（Day 3・6・9・12・15・18）、その日の devlog と /design-decisions のあと、次のスプリントの作業に入る前に使う。結果は docs/retro/sprint-N.md と Jira のコメント
---

スプリントのふりかえりを行います（[スクラムガイド 2020](https://scrumguides.org/scrum-guide.html)「Sprint Retrospective」に合わせる）。

- いつ：各スプリントの最終日。その日の devlog と `/design-decisions` のあと、次のスプリントの作業に入る前。30 分以内
- 材料は数値で集める：計画と完了のポイント（Jira）、**計画の時間（15 時間）と実際の作業時間**（devlog）、`docs/schedule.md` の完了条件とのずれ、CI の失敗と原因、オーナーの指摘・やり直しの回数、同じ種類のミスの回数（devlog・メモリー）、AWS の使用量（Phase 3・4）
- 形：**KPT**（2026-11-25 にオーナーが決めた。計画書 第7章の「うまくいったこと／詰まったこと／次に変えること」を、それぞれ Keep・Problem・Try として書く）。見出しは「Keep（続けること）」「Problem（問題と原因）」「Try（次に試すこと）」。Problem には原因（思い込みも）と、どの Try で解決するかを添える
- 節の順番（参考：nori-adventure の `docs/retro/sprint-4.md`）：数値 → そのスプリントのやり取り（日・起きたこと・種類・直し）→ 決まり・Hook の変更 → 前回の Try は効いたか → 前回の Problem・観察の刈り取り（1項目1行で「閉じた／閉じない／課題なし」）→ Keep → Problem → Try → 持ちこす観察（O）
- 項目の ID：K＝Keep、P＝Problem、T＝Try、O＝観察。前のスプリントの項目は「S1-T1」の形で書く（取り違えないため）
- **前回の ID の突き合わせ**：書く前に、前回の `docs/retro/sprint-(N-1).md` の P・T・O の ID をすべて書き出す（例：`grep -oE "^\| [PTO][0-9]+" docs/retro/sprint-1.md`）。書いたあと、その ID が「前回の Try は効いたか」か「刈り取り」に、ID ごとに1行ずつあるかを確かめる。別の項目の行に混ぜない。閉じない O は、今回の「持ちこす観察」に新しい ID で引き継ぎ、元の ID を書く
- 時間は「4時間44分」の形で書く（小数にしない）
- 改善は1〜3件にしぼり、必ず形にする：次のスプリントの Jira の課題、または CLAUDE.md・Hook・スキル・メモリーの決まり。文章だけで終わらせない
- 結果は `docs/retro/sprint-N.md` に書き、同じ内容を Jira のスプリントの最後の課題のコメントに残す。オーナーに見せて承認をもらう。次のふりかえりで、前回の改善が効いたかを数値で確かめる
