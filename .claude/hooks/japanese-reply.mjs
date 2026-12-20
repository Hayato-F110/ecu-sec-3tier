// Stop の Hook：応答を終える前に、この回（最後のオーナーのメッセージのあと）に書いた文章を調べ、
// 英語だけの行があれば止めて、日本語で書き直すよう Claude に伝える（終了コード 2）。
// 理由：返答はすべて日本語の決まり（メモリー always-japanese）なのに、作業の途中の1行の報告が英語になった。
// 調べないもの：コードブロック・インラインのコード・URL・パス・コマンド。日本語の文字が1つでもある行は通す。
// 同じ止め方を続けないよう、止めたあとの再実行（stop_hook_active）では止めない。

import { readFileSync } from "node:fs";

const BLOCK = 2;
const JAPANESE = /[぀-ヿ㐀-鿿！-｠]/;

/** 英語だけの行（英単語が4つ以上あり、日本語の文字がない行）を返す */
export const findEnglishLines = (text) => {
  if (typeof text !== "string") return [];
  const withoutCode = text
    .replace(/```[\s\S]*?```/g, "") // コードブロック
    .replace(/`[^`\n]*`/g, "") // インラインのコード
    .replace(/\]\([^)]*\)/g, "]") // リンクの行き先
    .replace(/https?:\/\/\S+/g, ""); // URL
  return withoutCode
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !JAPANESE.test(line))
    .filter((line) => !/^[|:\-\s]+$/.test(line)) // 表の区切り
    .filter((line) => (line.match(/[A-Za-z]{2,}/g) ?? []).length >= 4);
};

/**
 * transcript（JSONL）から、前回この Hook が動いたあと（記録の stop_hook_summary のあと）に書いた文章を集める。
 * 作業の途中に届いたオーナーのメッセージや、裏の作業の知らせでは区切らない（それで英語の行を見落とした）
 */
export const textsOfThisTurn = (jsonl) => {
  const texts = [];
  for (const line of jsonl.split("\n").reverse()) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      // 壊れた行（書きかけの記録など）は飛ばす
      continue;
    }
    if (entry?.type === "system" && entry?.subtype === "stop_hook_summary") break;
    // 同じ文章が、記録用の写し（api-request-blob）にも入るので、assistant の本体だけを見る
    if (entry?.type !== "assistant") continue;
    const content = entry?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const c of content) if (c?.type === "text" && typeof c.text === "string") texts.push(c.text);
  }
  return texts.reverse();
};

/**
 * 道具を呼ぶ直前（PreToolUse）用：記録の終わりから、最後の user の記録（道具の結果・メッセージ）までに書いた文章を集める。
 * つまり、今の道具の呼び出しの前に書いた1行（「次に〜します」の報告）だけを見る
 */
export const textsBeforeThisTool = (jsonl) => {
  const texts = [];
  for (const line of jsonl.split("\n").reverse()) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      // 壊れた行（書きかけの記録など）は飛ばす
      continue;
    }
    if (entry?.type === "user") break;
    if (entry?.type !== "assistant") continue;
    const content = entry?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const c of content) if (c?.type === "text" && typeof c.text === "string") texts.push(c.text);
  }
  return texts.reverse();
};

/** 道具を呼ぶ直前の Hook が止めたときの知らせの書き出し（下の main と同じ文） */
export const BEFORE_TOOL_MARK = "道具を呼ぶ前に止めました";
/** 応答の終わりで止めたときの知らせの書き出し（tools/dev/count-japanese-blocks.mjs が数える目印） */
export const STOP_MARK = "止めました：この回の文章に";

/**
 * 前回この Hook が動いたあと（stop_hook_summary のあと）に、道具を呼ぶ直前の Hook がもう止めた行を集める。
 * その行は止めた時点で日本語で言い直しているので、応答の終わりでもう一度止めない（同じ行を2回止めた）
 */
export const linesAlreadyFlagged = (jsonl) => {
  const lines = [];
  for (const line of jsonl.split("\n").reverse()) {
    let entry;
    try {
      entry = JSON.parse(line);
    } catch {
      // 壊れた行（書きかけの記録など）は飛ばす
      continue;
    }
    if (entry?.type === "system" && entry?.subtype === "stop_hook_summary") break;
    if (entry?.type !== "user") continue;
    const content = entry?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const c of content) {
      if (c?.type !== "tool_result" || c.is_error !== true || typeof c.content !== "string") continue;
      if (!c.content.includes(BEFORE_TOOL_MARK)) continue;
      for (const l of c.content.split("\n")) if (l.startsWith("- ")) lines.push(l.slice(2).trim());
    }
  }
  return lines;
};

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};

const main = async () => {
  const input = JSON.parse((await readStdin()) || "{}");
  if (input.stop_hook_active) return;
  const beforeTool = input.hook_event_name === "PreToolUse";
  let texts = [];
  let flagged = [];
  if (typeof input.transcript_path === "string") {
    try {
      const jsonl = readFileSync(input.transcript_path, "utf8");
      texts = beforeTool ? textsBeforeThisTool(jsonl) : textsOfThisTurn(jsonl);
      if (!beforeTool) flagged = linesAlreadyFlagged(jsonl);
    } catch {
      // 会話の記録が読めないときは、見るものがないので通す
      texts = [];
    }
  }
  if (!beforeTool && typeof input.last_assistant_message === "string")
    texts.push(input.last_assistant_message);
  // 止めた知らせでは 120 文字で切っているので、行の始まりで比べる
  const already = (l) => flagged.some((f) => l.slice(0, 120) === f.slice(0, 120));
  const found = [...new Set(texts.flatMap(findEnglishLines))].filter((l) => !already(l));
  if (found.length === 0) return;
  const list = found
    .slice(0, 5)
    .map((l) => `- ${l.slice(0, 120)}`)
    .join("\n");
  process.stderr.write(
    beforeTool
      ? `${BEFORE_TOOL_MARK}：直前の文が英語だけです（返答はすべて日本語の決まり）。\n` +
          list +
          "\n同じ内容を日本語で書き直してから、もう一度この道具を呼んでください。\n"
      : `${STOP_MARK}、英語だけの行があります（返答はすべて日本語の決まり）。\n` +
          list +
          "\n上の英語の行だけを、日本語で短く言い直して送ってください（途中の行は直せないため）。直す行だけを書いてください（返答の全文を出し直さない）。\n",
  );
  process.exit(BLOCK);
};

// テストから import したときは動かさない（ほかの Hook と同じ書き方）
if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("japanese-reply.mjs")) {
  main().catch((error) => {
    // 読めないときは通す（応答を止め続けないため）
    console.error(`japanese-reply を実行できませんでした（通します）：${error.message}`);
  });
}
