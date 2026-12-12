// Stop の Hook：返答を終えるとき、起こしてくれるもの（裏の処理・予約）がなければ止める（終了コード 2）。
// 理由：返答を終えると、裏の処理の通知かオーナーのメッセージが来るまで動けない。2026-11-29 に、裏の処理が
//       ないのに「次：〜」と書いて終え、オーナーが応答するまで止まる状態を何度も作った（SC3-60）。
// 入力の background_tasks・session_crons は公式の資料にある欄（https://code.claude.com/docs/en/hooks の Stop）。
// 本当に進められる作業がないときは、行の頭に「進められる作業：なし（SC3-xx：理由、SC3-yy：理由）」と書けば通す
// （「待つ間に進める課題：なし（…）」でもよい。理由には、課題のキーが要る）。
// 課題のキーごとの理由を求めるのは、残りの課題を確かめずに「なし」と書かせないため。
// 止めたあとの再実行（stop_hook_active）でも止める。行を書けば必ず通れる（Claude Code の連続8回の上限は、
// 道具を呼ぶたびに数え直すので、当てにしない）。
// background_tasks・session_crons の欄がない入力は「分からない」ので、止めない（公式の資料：一覧を読めるときだけ入る）。
// 見ないもの：理由が本当か、裏の処理が終わるものか（ずっと動くサーバーでも通る）、裏の処理の間に実際に進めたか。
// 弱い点：この Hook が止めたあとの返答は stop_hook_active が真になり、japanese-reply・plain-terms・
//         wait-needs-next・link-paths が調べない（それらは止めたあとの再実行を通す作り）。SC3-46 で受け入れた残るリスク（表の Hook の節）。

import { readFileSync } from "node:fs";

const BLOCK = 2;

const ENDED = new Set(["completed", "failed", "killed", "stopped", "cancelled"]);
// 行の頭（見出し・箇条書きの印は許す）の「なし（」。理由は、かっこの対応を数えて取り出す
const NONE = /^[ \t]*(?:#+[ \t]+|[-*][ \t]+)?(?:進められる作業|待つ間に進める課題)[：:]\s*なし\s*(?=[（(])/gm;
// 作業を終えてよい場面（理由の全体が一致するときだけ）
const CLOSED = new Set(["オーナーが止めた", "使用量の上限", "1日の終わり", "確認だけの依頼", "残りの課題なし", "承認が要る問題で止めた"]);

/** 先頭の開きかっこに対応する閉じかっこまでの中身。閉じていなければ空 */
const insideParens = (text) => {
  let depth = 0;
  for (let i = 0; i < text.length; i += 1) {
    if ("（(".includes(text[i])) depth += 1;
    else if ("）)".includes(text[i])) depth -= 1;
    if (depth === 0) return text.slice(1, i).trim();
  }
  return "";
};

// 課題のキーのまとまり（SC3-15・SC3-30）と、項目の始まり。「SC3-15：答え待ち、SC3-16 のあと」の SC3-16 のように、
// 文が続くキーは項目の始まりと数えない
const KEYS = String.raw`SC3-\d+(?:\s*[・と/]\s*SC3-\d+)*`;
const ITEM_START = new RegExp(String.raw`(?:^|[、,\n])\s*(?:[-*]\s*|\d+[.)]\s*)?(?=${KEYS}\s*(?:[：:、,\n]|$))`);
const ITEM = new RegExp(String.raw`^${KEYS}\s*[：:]([\s\S]*)$`);

/** 課題のキーごとに、文字のある理由があるか。リンクと URL は理由と数えない */
const everyIssueHasReason = (reason) => {
  const items = reason
    .replace(/\[([^\]]*)\]\([^)\s]*\)/g, "$1")
    .replace(/https?:\/\/[!-~]+/g, "")
    .split(ITEM_START)
    .map((s) => s.trim())
    .filter((s) => s !== "");
  return items.length > 0 && items.every((s) => /[\p{L}\p{N}]{2,}/u.test(s.match(ITEM)?.[1] ?? ""));
};

/** 終わっていない裏の処理があるか */
export const hasRunningTask = (tasks) =>
  tasks.some((t) => !ENDED.has(String(t?.status ?? "").toLowerCase()));

/** 止める理由（文字列）か、止めないなら null */
export const idleStopReason = (input) => {
  const tasks = input?.background_tasks;
  const crons = input?.session_crons;
  if (!Array.isArray(tasks) || !Array.isArray(crons)) return null;
  if (hasRunningTask(tasks) || crons.length > 0) return null;
  const text = String(input?.last_assistant_message ?? "")
    .replace(/```[\s\S]*?```/g, "")
    .replaceAll("**", "");
  for (const m of text.matchAll(NONE)) {
    const reason = insideParens(text.slice(m.index + m[0].length));
    if (CLOSED.has(reason) || everyIssueHasReason(reason)) return null;
  }
  return "裏で動いている処理がないのに返答を終えようとしている（オーナーが応答するまで作業が止まる）";
};

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};

/**
 * この回に、答えを求めるオーナーのメッセージが届いているか（answer-first が作業の道具を止め、返答を終えて答えさせる回）。
 * そのときは返答を終えるのを止めない（2つの Hook が逆を言わないように。SC3-83 のレビュー2回目の指摘1）。読めなければ false
 */
const answeringOwner = async (transcriptPath) => {
  if (typeof transcriptPath !== "string") return false;
  try {
    const { findAnswerRequests } = await import("./answer-first.mjs");
    return findAnswerRequests(readFileSync(transcriptPath, "utf8")).length > 0;
  } catch {
    return false;
  }
};

/**
 * ほかの Hook に止められて「直す行だけ」を書いた回は、止められた前の返答（オーナーに見えている）と合わせて見る。
 * 前の返答に「進められる作業：なし（…）」があれば、書き直させない（SC3-67 のレビュー1回目の1）。読めなければ最後の返答だけ
 */
const withStoppedReplies = async (input) => {
  if (input.stop_hook_active !== true || typeof input.transcript_path !== "string") return input;
  try {
    const { visibleReplies } = await import("./answer-in-final.mjs");
    const jsonl = readFileSync(input.transcript_path, "utf8");
    const text = visibleReplies(jsonl, input.last_assistant_message, { acrossStops: true });
    return { ...input, last_assistant_message: text };
  } catch {
    return input;
  }
};

const main = async () => {
  const input = await withStoppedReplies(JSON.parse((await readStdin()) || "{}"));
  const reason = idleStopReason(input);
  if (reason === null) return;
  if (await answeringOwner(input.transcript_path)) return;
  process.stderr.write(
    `止めました：${reason}（CLAUDE.md「承認を待たずに進める」「応答を遅くしない」）。` +
      "返答を終えずに、次の課題を今すぐ進めてください（オーナーの承認が要る作業は始めない）。" +
      "スプリントの残りの課題を確かめても本当に進められないときだけ、課題ごとの理由を付けて、行の頭に" +
      "「進められる作業：なし（SC3-xx：理由、SC3-yy：理由）」と書いてください" +
      "（作業を終えてよい場面は、かっこの中を「オーナーが止めた」「使用量の上限」「1日の終わり」「確認だけの依頼」「残りの課題なし」「承認が要る問題で止めた」のどれかだけにする）。書くときは、直す行だけを書いてください（返答の全文を出し直さない）。\n",
  );
  process.exit(BLOCK);
};

// テストから import したときは動かさない（ほかの Hook と同じ書き方）
if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("no-idle-stop.mjs")) {
  main().catch((error) => {
    // 読めないときは通す（応答を止め続けないため）
    console.error(`no-idle-stop を実行できませんでした（通します）：${error.message}`);
  });
}
