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
const NO_TEXT = "（文字なし。画像など）";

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
    messages.unshift(text.trim() === "" ? NO_TEXT : text);
  }
  return messages;
};

/**
 * 見出しの下の中身（次の同じか上の見出しまで）。見出しが複数あれば（書き直しの回に前の返答と合わせたとき）
 * つなげる。見出しがなければ null（コードブロックの中・引用は数えない）
 */
const answerSectionBody = (text) => {
  if (typeof text !== "string") return null;
  // 見出しのあとの付け足し（（2件）など）も通す。Windows の改行（CRLF）は、m フラグの ^ と $ が \r の前後でも
  // 合うので、そのままでよい（テストで確かめた）
  const plain = text.replace(/```[\s\S]*?```/g, "");
  const bodies = [...plain.matchAll(/^ {0,3}## 途中のメッセージへの答え(?:[ \t]*|[（(][^\n]*)$/gm)].map(
    (m) => plain.slice(m.index + m[0].length).split(/^#{1,2} /m)[0],
  );
  return bodies.length === 0 ? null : bodies.join("\n");
};

/** 行の始めの見出しがあり、その下に中身があるか */
const hasAnswerSection = (text) => {
  const body = answerSectionBody(text);
  return body !== null && body.trim() !== "";
};

// ---- SC3-78：一つひとつに答えたか（設計案 Q1〜Q4。docs/test-plans/SC3-78.md） ----

const HEAD_CHARS = 8;
// 比べる前に、文字の形をそろえ（NFKC：全角の？と半角の?、全角の英字と半角の英字を同じにする）、
// 空白と記号を除く（「」で引く・？を付けるなどの違いで、正しい答えを止めないため。レビュー1回目）。
// 英字の大文字・小文字も区別しない（レビュー2回目）
const squash = (text) => text.normalize("NFKC").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, "");

/**
 * メッセージの頭の言葉（空白と記号を除いた先頭の8文字）。貼り付け（<pasted_content>）は中の最初の言葉。
 * URL と画像の札（[Image #1]）は頭の言葉にしない（答えに引く言葉ではないため。レビュー1回目）。文字なしは null
 */
const headOf = (message) => {
  if (message === NO_TEXT) return null;
  const inner = message
    .replace(/<\/?pasted_content[^>]*>/g, "\n")
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/\[Image #\d+\]/g, " ");
  const line = inner.split(/\r?\n/).find((l) => squash(l) !== "");
  return line === undefined ? null : squash(line).slice(0, HEAD_CHARS);
};

// 1件の答えと数える行：字下げのない箇条書き（- ・* ・1. ）、### の小見出し、表の中身の行。
// 表の区切りの行・表の見出しの行（区切りの直前の行）・横線（- - -・* * *）は数えない（レビュー2回目）
const ANSWER_LINE = /^(?:[-*]|\d+\.)\s+\S|^###\s+\S|^\|/;
const TABLE_DIVIDER = /^\|\s*:?-{3,}/;
const RULE_LINE = /^([-*])(?:\s*\1){2,}\s*$/;
const countAnswerLines = (body) => {
  const lines = body.split(/\r?\n/);
  return lines.filter(
    (l, i) =>
      ANSWER_LINE.test(l) && !TABLE_DIVIDER.test(l) && !RULE_LINE.test(l) && !TABLE_DIVIDER.test(lines[i + 1] ?? ""),
  ).length;
};

/**
 * 答えていないメッセージの一覧（空なら全部に答えた）。見出しがない回は findMissingAnswerSection が止める。
 * Q1：見出しの下の答えの行（ANSWER_LINE）を数え、届いた数より少なければ、足りない分を、頭の言葉が見つかった
 *     もののうしろから足す（文字なしのメッセージは、数だけで見る）。
 * Q2：各メッセージの頭の言葉が、見出しの下のどこかに含まれているか。
 * 同じ文のメッセージが重なっても、何番目かで数える（レビュー1回目）。
 */
export const findUnansweredMessages = (queued, lastMessage) => {
  if (queued.length === 0) return [];
  const body = answerSectionBody(lastMessage);
  if (body === null) return [...queued];
  const flat = squash(body);
  const missing = new Set(
    queued
      .map((q, i) => [headOf(q), i])
      .filter(([head]) => head !== null && head !== "" && !flat.includes(head))
      .map(([, i]) => i),
  );
  const answers = countAnswerLines(body);
  for (let i = queued.length - 1; i >= 0 && missing.size < queued.length - answers; i -= 1) missing.add(i);
  return queued.filter((_, i) => missing.has(i));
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
    for (const text of textsOf(entry)) {
      // コードブロックとインラインのコード（`…`。レビュー2回目）の中は見ない。
      // かっこを1組含むリンク先（…_(Y)）と、題つき（](url "題")）も読む
      const plain = text.replace(/```[\s\S]*?```/g, "").replace(/`[^`\n]*`/g, "");
      for (const m of plain.matchAll(/\]\(((?:[^()\s]|\([^()\s]*\))+)(?:\s+"[^"]*")?\)/g)) links.push(m[1]);
    }
  }
  // リンク先の文字が最後の返答のどこかにあればよい（<url> や題つきで書き直しても通す。レビュー1回目）
  return [...new Set(links)].filter((link) => !last.includes(link));
};

const textsOf = (entry) => {
  const content = entry?.message?.content;
  if (typeof content === "string") return [content];
  return Array.isArray(content) ? content.filter((c) => c?.type === "text").map((c) => String(c.text)) : [];
};

/**
 * オーナーに見える返答の文：この回で Hook に止められた前の返答（stop_hook_summary の直前の assistant の文）と、
 * 最後の返答をつなげたもの。止めたあとに「直す行だけ」を書いても、前の返答と合わせて見る（レビュー1回目）。
 * 止められた返答のあとに道具を使ったら、その返答は合間の文になり見えないことがあるので合わせない。
 * 道具を使った記録の前の文も、止められた返答として拾わない（レビュー2回目）。
 * 前の返答に見出しがあり、最後の返答に見出しがなければ、最後の返答の行を答えの節の続きとして見る
 * （前の返答の答えの節のあとに別の見出しがあっても、書き直しの行を数えるため。レビュー2回目）。
 */
export const visibleReplies = (jsonl, lastMessage, options = {}) => {
  let previous = [];
  let lastText = null;
  for (const entry of entriesOfThisTurn(jsonl, options)) {
    if (entry?.type === "assistant") {
      const texts = textsOf(entry).filter((t) => t.trim() !== "");
      if (texts.length > 0) lastText = texts.join("\n");
      const content = entry?.message?.content;
      if (Array.isArray(content) && content.some((c) => c?.type === "tool_use")) {
        previous = [];
        lastText = null;
      }
    }
    if (entry?.type === "system" && entry?.subtype === "stop_hook_summary" && lastText !== null) {
      previous.push(lastText);
      lastText = null;
    }
  }
  const last = typeof lastMessage === "string" ? lastMessage : "";
  const continues = previous.some((p) => answerSectionBody(p) !== null) && answerSectionBody(last) === null;
  return [...previous, continues ? `${HEADING}\n${last}` : last].join("\n\n");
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
  const jsonl = readFileSync(input.transcript_path, "utf8");
  const options = { acrossStops: input.stop_hook_active === true };
  const queued = queuedMessagesOfThisTurn(jsonl, options);
  // 書き直しの回は、止められた前の返答（オーナーに見えている）と合わせて見る（SC3-78 のレビュー1回目）
  const replies = visibleReplies(jsonl, input.last_assistant_message, options);
  const reason = findMissingAnswerSection(queued, replies);
  const short = (q) => `- ${q.replace(/\s+/g, " ").slice(0, 80)}`;
  if (reason !== null) {
    process.stderr.write(
      `止めました：${reason}（作業の合間の文は、オーナーの画面で折りたたまれて見えないことがある。2026-11-25 のオーナーの指示）。\n` +
        `届いたメッセージ：\n${queued.map(short).join("\n")}\n` +
        `「${HEADING}」の見出しを付け、それぞれへの答え（表や説明を含めて全部）を書きます。見出しと答えの行だけでよく、直す行だけを書いてください（返答の全文を出し直さない）。\n`,
    );
    process.exit(BLOCK);
  }
  // SC3-78：一つひとつに答えたか（Q1・Q2）と、合間に書いたリンクを書き直したか（Q3）
  const unanswered = findUnansweredMessages(queued, replies);
  const links = findMissingInterimLinks(jsonl, replies, options);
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
