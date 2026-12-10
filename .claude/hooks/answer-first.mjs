// PreToolUse の Hook（すべての道具）：作業の途中に、答え（表・一覧・説明など）を求めるオーナーのメッセージが届いたら、
// 道具の呼び出しを止め（終了コード 2）、その回の返答を終えて答えるよう伝える。
// 理由：2026-12-09 に「一覧表で示して」に合間の文で答えて作業を続け、合間の文は折りたたまれて見えず、
//       オーナーに3回送らせた。answer-in-final（SC3-78）は回の終わりに答えがあるかを見るが、答えが遅いことは見ない。
//       設計案は docs/test-plans/SC3-83.md（2026-12-10 にオーナーが承認：言葉の一覧で見分ける・すべての道具を止める）。
// 区切り：返答を終えると記録に stop_hook_summary が残り、次の回では数えない（answer-in-final と同じ数え方）。
// 裏の処理は、返答を終えても通知で続きを始められるので、止めても作業は止まらない。
// 抜け道：一覧にない言い方は止まらない（見つけたら ASK_WORDS に足す。plain-terms.json と同じ運用）。

import { readFileSync } from "node:fs";

import { queuedMessagesOfThisTurn } from "./answer-in-final.mjs";

const BLOCK = 2;

// 答えを求める言葉（12/9・12/10 に作業を続けて待たせた実際のメッセージから）
const ASK_WORDS = ["表", "一覧", "見せて", "教えて", "説明", "どこまで", "残り", "状況", "正しい", "未実施", "なぜ"];

/** 答え（表示・一覧・説明）を求めるメッセージか。言葉を含むか、どれかの行が ？ か ? で終わる */
export const asksForAnswer = (text) => {
  if (typeof text !== "string") return false;
  const t = text.normalize("NFKC");
  return ASK_WORDS.some((w) => t.includes(w)) || t.split(/\r?\n/).some((line) => /\?\s*$/.test(line));
};

/** この回に届いた、答えを求めるメッセージの一覧 */
export const findAnswerRequests = (jsonl) => queuedMessagesOfThisTurn(jsonl).filter(asksForAnswer);

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};

const main = async () => {
  const input = JSON.parse((await readStdin()) || "{}");
  if (typeof input.transcript_path !== "string") return;
  const asks = findAnswerRequests(readFileSync(input.transcript_path, "utf8"));
  if (asks.length === 0) return;
  const short = (q) => `- ${q.replace(/\s+/g, " ").slice(0, 80)}`;
  process.stderr.write(
    `止めました（SC3-83）：作業の途中に、答えを求めるオーナーのメッセージが届いています：\n${asks.map(short).join("\n")}\n` +
      "道具を呼ばずに、この回の返答を終えて答えてください（合間の文はオーナーの画面で折りたたまれて見えないことがある）。" +
      "裏の処理は、終わると通知で続きを始められます。答えは「## 途中のメッセージへの答え」に書きます。\n",
  );
  process.exit(BLOCK);
};

// テストから import したときは動かさない（ほかの Hook と同じ書き方）
if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("answer-first.mjs")) {
  main().catch((error) => {
    // 読めないときは通す（応答を止め続けないため）
    console.error(`answer-first を実行できませんでした（通します）：${error.message}`);
  });
}
