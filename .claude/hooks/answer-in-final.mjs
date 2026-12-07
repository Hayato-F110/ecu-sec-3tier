// Stop の Hook：作業の途中にオーナーのメッセージが届いた回は、最後の返答に「## 途中のメッセージへの答え」の
// 見出しがなければ止める（終了コード 2）。
// 理由：作業の合間（道具を呼ぶあいだ）に書いた文は、オーナーの画面では折りたたまれて見えないことがある。
//       2026-11-25 に、React と nginx の質問への答え（表）を合間に書き、オーナーには見えず、2回聞き直させた。
//       オーナーが対策を求めた。最後の返答は折りたたまれないので、答えはそこに書き直す。
// 範囲：前回の返答の終わり（記録の stop_hook_summary）のあとに届いたメッセージ（記録の queued_command のうち
//       origin.kind が human のもの。2026-11-25 の会話の記録で確かめた）。
// 止めたあとの書き直しの回（stop_hook_active）は、Hook が止めた区切りを越えて、回の始まり（オーナーが送った
// メッセージ）までさかのぼって数える。ほかの Hook に止められた書き直しで、答えを落とさないため（2回目の /code-review）。
// SC3-78：見出しがあっても、届いたメッセージ1件ごとの答え（箇条書きの行か ### の小見出しで、頭の言葉を引く）と、
// 合間の文に書いたリンクの書き直しがなければ止める（2026-12-06 に、1件にしか答えずに通ったため）。
// 抜け道（直していない。2026-11-25）：
// - 作業の途中に手元のコマンド（/context など）を使うと、その出力を回の始まりと見て、前のメッセージを数えない
// - Esc で止めたあとに画像つきで送ったメッセージは回の始まりと見ず、前の回のメッセージも数える（止めすぎる側）
// - この Hook が止めた書き直しの回は、ほかの Stop の Hook（日本語・用語・出典）が stop_hook_active で検査しない

import { readFileSync } from "node:fs";

const BLOCK = 2;
export const HEADING = "## 途中のメッセージへの答え";

/** オーナーが新しく送ったメッセージ（回の始まり）。道具の結果や、Claude Code が足す文（isMeta）は除く */
const isOwnerPrompt = (entry) => {
  if (entry?.type !== "user" || entry.isMeta) return false;
  const c = entry.message?.content;
  if (typeof c === "string") return true;
  return Array.isArray(c) && c.length > 0 && c.every((x) => x?.type === "text");
};

/** この回に、作業の途中で届いたオーナーのメッセージの文章。
 *  区切り：前回の返答の終わり（stop_hook_summary。Hook が止めたときにも残る）か、
 *  オーナーが新しく送ったメッセージ（Esc で止めた回は stop_hook_summary が残らないため）のどちらか近いほう */
export const queuedMessagesOfThisTurn = (jsonl, { acrossStops = false } = {}) => {
  const messages = [];
  for (const line of jsonl.split("\n").reverse()) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!acrossStops && entry?.type === "system" && entry?.subtype === "stop_hook_summary") break;
    if (isOwnerPrompt(entry)) break;
    if (entry?.attachment?.type !== "queued_command") continue;
    // 裏の作業の終わりの知らせ（origin.kind = task-notification）も同じ種類で残るので、人のものだけ数える
    if (entry.attachment.origin?.kind !== "human") continue;
    // 命令（! の bash など）は答えが要らないので、ふつうのメッセージ（commandMode = prompt）だけ数える
    const mode = entry.attachment.commandMode;
    if (mode !== undefined && mode !== "prompt") continue;
    const prompt = entry.attachment.prompt;
    const text = Array.isArray(prompt)
      ? prompt.map((p) => (typeof p?.text === "string" ? p.text : "")).join("")
      : typeof prompt === "string"
        ? prompt
        : "";
    messages.unshift(text.trim() === "" ? "（文字なし。画像など）" : text);
  }
  return messages;
};

/** 見出しの下の中身（次の同じか上の見出しまで）。見出しがなければ null（コードブロックの中・引用は数えない） */
const answerSectionBody = (text) => {
  if (typeof text !== "string") return null;
  // 見出しのあとの付け足し（（2件）など）も通す。Windows の改行（CRLF）は、m フラグの ^ と $ が \r の前後でも
  // 合うので、そのままでよい（テストで確かめた）
  const plain = text.replace(/```[\s\S]*?```/g, "");
  const m = plain.match(/^ {0,3}## 途中のメッセージへの答え(?:[ \t]*|[（(][^\n]*)$/m);
  if (m === null) return null;
  const after = plain.slice(m.index + m[0].length);
  return after.split(/^#{1,2} /m)[0];
};

/** 行の始めの見出しがあり、その下に中身があるか */
const hasAnswerSection = (text) => {
  const body = answerSectionBody(text);
  return body !== null && body.trim() !== "";
};

// ---- SC3-78：一つひとつに答えたか（設計案 Q1〜Q4。docs/test-plans/SC3-78.md） ----

const NO_TEXT = "（文字なし。画像など）";
const HEAD_CHARS = 8;
const squash = (text) => text.replace(/\s+/g, "");

/** メッセージの頭の言葉（空白を除いた先頭の8文字）。貼り付け（<pasted_content>）は中の最初の言葉。文字なしは null */
const headOf = (message) => {
  if (message === NO_TEXT) return null;
  const inner = message.replace(/<\/?pasted_content[^>]*>/g, "\n");
  const line = inner.split(/\r?\n/).find((l) => squash(l) !== "");
  return line === undefined ? null : squash(line).slice(0, HEAD_CHARS);
};

/**
 * 答えていないメッセージの一覧（空なら全部に答えた）。見出しがない回は findMissingAnswerSection が止める。
 * Q1：見出しの下の箇条書きの行（- ・* ・1. ）と ### の小見出しを1件の答えと数え、届いた数より少なければ、
 *     頭の言葉が見つからないものを返す（見つかっても数が足りなければ、うしろから足りない分を返す）。
 * Q2：各メッセージの頭の言葉が、見出しの下のどこかに含まれているか（空白の有無は区別しない）。
 */
export const findUnansweredMessages = (queued, lastMessage) => {
  if (queued.length === 0) return [];
  const body = answerSectionBody(lastMessage);
  if (body === null) return [...queued];
  const flat = squash(body);
  const missing = queued.filter((q) => {
    const head = headOf(q);
    return head !== null && !flat.includes(head);
  });
  const answers = body.split(/\r?\n/).filter((l) => /^\s*(?:[-*]|\d+\.)\s+\S|^###\s+\S/.test(l)).length;
  if (answers < queued.length) {
    for (const q of [...queued].reverse()) {
      if (missing.length >= queued.length - answers) break;
      if (!missing.includes(q)) missing.unshift(q);
    }
  }
  return queued.filter((q) => missing.includes(q));
};

/** この回の記録の行（前から順）。区切りは queuedMessagesOfThisTurn と同じ */
const entriesOfThisTurn = (jsonl, { acrossStops = false } = {}) => {
  const entries = [];
  for (const line of jsonl.split("\n").reverse()) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!acrossStops && entry?.type === "system" && entry?.subtype === "stop_hook_summary") break;
    if (isOwnerPrompt(entry)) break;
    entries.unshift(entry);
  }
  return entries;
};

const isHumanQueued = (entry) =>
  entry?.attachment?.type === "queued_command" &&
  entry.attachment.origin?.kind === "human" &&
  (entry.attachment.commandMode === undefined || entry.attachment.commandMode === "prompt");

/**
 * Q3：途中のメッセージが届いたあとに、合間の文（assistant の text）に書いたリンク（](…)）のうち、
 * 最後の返答にないものの一覧。合間の文はオーナーの画面で折りたたまれて見えないことがあるため（2026-12-06）。
 */
export const findMissingInterimLinks = (jsonl, lastMessage, options = {}) => {
  const last = typeof lastMessage === "string" ? lastMessage : "";
  const links = [];
  let arrived = false;
  for (const entry of entriesOfThisTurn(jsonl, options)) {
    if (isHumanQueued(entry)) arrived = true;
    if (!arrived || entry?.type !== "assistant") continue;
    const content = entry.message?.content;
    const texts = Array.isArray(content) ? content.filter((c) => c?.type === "text").map((c) => c.text) : [];
    for (const text of texts) {
      for (const m of String(text).matchAll(/\]\(([^)\s]+)\)/g)) links.push(m[1]);
    }
  }
  return [...new Set(links)].filter((link) => !last.includes(`](${link})`));
};

/** 止める理由（文字列）か、止めないなら null */
export const findMissingAnswerSection = (queued, lastMessage) => {
  if (queued.length === 0) return null;
  if (hasAnswerSection(lastMessage)) return null;
  return `作業の途中にオーナーのメッセージが ${queued.length} 件届いたのに、最後の返答に「${HEADING}」の見出しと答えがない`;
};

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};

const main = async () => {
  const input = JSON.parse((await readStdin()) || "{}");
  if (typeof input.transcript_path !== "string") return;
  const queued = queuedMessagesOfThisTurn(readFileSync(input.transcript_path, "utf8"), {
    acrossStops: input.stop_hook_active === true,
  });
  const reason = findMissingAnswerSection(queued, input.last_assistant_message);
  const short = (q) => `- ${q.replace(/\s+/g, " ").slice(0, 80)}`;
  if (reason !== null) {
    process.stderr.write(
      `止めました：${reason}（作業の合間の文は、オーナーの画面で折りたたまれて見えないことがある。2026-11-25 のオーナーの指示）。\n` +
        `届いたメッセージ：\n${queued.map(short).join("\n")}\n` +
        `「${HEADING}」の見出しを付け、それぞれへの答え（表や説明を含めて全部）を、この最後の返答に書き直してください。\n`,
    );
    process.exit(BLOCK);
  }
  // SC3-78：一つひとつに答えたか（Q1・Q2）と、合間に書いたリンクを書き直したか（Q3）
  const unanswered = findUnansweredMessages(queued, input.last_assistant_message);
  const links = findMissingInterimLinks(readFileSync(input.transcript_path, "utf8"), input.last_assistant_message, {
    acrossStops: input.stop_hook_active === true,
  });
  if (unanswered.length === 0 && links.length === 0) return;
  const parts = [];
  if (unanswered.length > 0) {
    parts.push(
      `「${HEADING}」に、次のメッセージへの答えがない（1件ごとに「- 」の行で、メッセージの頭の言葉を「」で引いて答える）：\n${unanswered.map(short).join("\n")}`,
    );
  }
  if (links.length > 0) {
    parts.push(`作業の合間に書いたリンクが、最後の返答にない（合間の文は見えないことがある）：\n${links.map((l) => `- ${l}`).join("\n")}`);
  }
  // Q4：直す行だけを書かせる（返答の全文を出し直させない）
  process.stderr.write(`止めました（SC3-78）：\n${parts.join("\n")}\n直す行だけを書いてください（返答の全文を出し直さない）。\n`);
  process.exit(BLOCK);
};

// テストから import したときは動かさない（ほかの Hook と同じ書き方）
if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("answer-in-final.mjs")) {
  main().catch((error) => {
    // 読めないときは通す（応答を止め続けないため）
    console.error(`answer-in-final を実行できませんでした（通します）：${error.message}`);
  });
}
