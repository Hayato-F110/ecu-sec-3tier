// PreToolUse の Hook（すべての道具）：作業の途中に、答え（表・一覧・説明など）を求めるオーナーのメッセージが届いたら、
// 道具の呼び出しを止め（終了コード 2）、その回の返答を終えて答えるよう伝える。
// 理由：2026-12-09 に「一覧表で示して」に合間の文で答えて作業を続け、合間の文は折りたたまれて見えず、
//       オーナーに3回送らせた。answer-in-final（SC3-78）は回の終わりに答えがあるかを見るが、答えが遅いことは見ない。
//       設計案は docs/test-plans/SC3-83.md（2026-12-10 にオーナーが承認：言葉の一覧で見分ける・すべての道具を止める。
//       同じ日に、答えに要る読み取りは通すように変えた。レビュー1回目の指摘2）。
// 区切り：返答を終えると記録に stop_hook_summary が残り、次の回では数えない（answer-in-final と同じ数え方）。
// 裏の処理は、返答を終えても通知で続きを始められるので、止めても作業は止まらない。
// 見ないもの：サブエージェントの道具（input に agent_id がある。返答を終えて答える相手ではないため。レビュー1回目）、
//             貼り付け・コードブロック・URL の中（ログの「?」などで止めないため。レビュー1回目）。
// 抜け道：一覧にない言い方は止まらない（見つけたら ASK_PATTERNS に足す。plain-terms.json と同じ運用）。

import { readFileSync } from "node:fs";

import { queuedMessagesOfThisTurn } from "./answer-in-final.mjs";

const BLOCK = 2;

// 答えを求める頼み方（承認した言葉：表・一覧・見せて・教えて・説明・どこまで・残り・状況・正しい・？）。
// 言葉だけで見ると「残りも進めて」「一覧を更新して」のような作業の依頼まで止めるので、頼み方の形で見る（レビュー1回目）
const ASK_PATTERNS = [
  /表で|表に(し|まと|出)|一覧表|表を(見せ|出|作)/,
  /一覧(で|に(し|まと)|化|を(見せ|出|教))/,
  /見せて/,
  /教えて/,
  /説明(して|を(して|お願い|ください))/,
  /どこまで/,
  /残り(は|を(見せ|教え|出))/,
  /状況(は|を(見せ|教え))/,
  /正しい[か?]/,
];

/** 貼り付け・コードブロック・URL を除いた、オーナー自身の文 */
const ownWords = (text) =>
  text
    .replace(/<pasted_content[^>]*>[\s\S]*?<\/pasted_content>/g, "\n")
    .replace(/```[\s\S]*?```/g, "\n")
    .replace(/https?:\/\/\S+/g, " ");

/** 答え（表示・一覧・説明）を求めるメッセージか。頼み方の形を含むか、どれかの行が ？ か ? で終わる */
export const asksForAnswer = (text) => {
  if (typeof text !== "string") return false;
  const t = ownWords(text.normalize("NFKC"));
  return ASK_PATTERNS.some((p) => p.test(t)) || t.split(/\r?\n/).some((line) => /\?\s*$/.test(line));
};

// 答えに要る、読むだけの道具（通す）。作業を進める道具（Bash・編集・Jira の書き込み・サブエージェントなど）は止める
// （レビュー1回目の指摘2。2026-12-10 にオーナーが Q2「すべての道具を止める」をこの形に変えた）。
// Bash は git log のように読むだけのこともあるが、中身で見分けると抜け道になるので止める
// 裏の処理の進み具合を読む道具も通す（「CI の状況は?」に答えるため。レビュー2回目の指摘4）
const READ_ONLY = new Set(["Read", "Grep", "Glob", "WebFetch", "WebSearch", "ToolSearch", "TaskOutput", "TaskList", "TaskGet", "BashOutput"]);
// MCP の道具は名前が get・search・list・read で始まるもの（Jira の取得・検索・一覧、read_artifact など。小文字と _ の
// 名前も。レビュー2回目の指摘4）と、汎用の読み取り（executeRead）
const READ_ONLY_MCP = /^mcp__.+__(get|search|list|read)[A-Z_]|^mcp__.+__executeRead$/;
export const isReadOnlyTool = (name) => READ_ONLY.has(String(name ?? "")) || READ_ONLY_MCP.test(String(name ?? ""));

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
  // サブエージェントの道具は止めない（オーナーに答えるのは本体の会話のため）
  if (input.agent_id !== undefined) return;
  if (isReadOnlyTool(input.tool_name)) return;
  const asks = findAnswerRequests(readFileSync(input.transcript_path, "utf8"));
  if (asks.length === 0) return;
  const short = (q) => `- ${q.replace(/\s+/g, " ").slice(0, 80)}`;
  process.stderr.write(
    `止めました（SC3-83）：作業の途中に、答えを求めるオーナーのメッセージが届いています：\n${asks.map(short).join("\n")}\n` +
      "答えに要る読み取り（Read・Grep・Jira の取得など）だけをして、作業を進める道具を呼ばずに、この回の返答を終えて答えてください" +
      "（合間の文はオーナーの画面で折りたたまれて見えないことがある）。" +
      "裏の処理は、終わると通知で続きを始められます。答えは「## 途中のメッセージへの答え」に、直す行だけを書きます。\n",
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
