// Stop の Hook：返答を終えるとき、起こしてくれるもの（裏の処理・予約）がなければ止める（終了コード 2）。
// 理由：返答を終えると、裏の処理の通知かオーナーのメッセージが来るまで動けない。2026-11-29 に、裏の処理が
//       ないのに「次：〜」と書いて終え、オーナーが応答するまで止まる状態を何度も作った（SC3-60）。
// 入力の background_tasks・session_crons は公式の資料にある欄（https://code.claude.com/docs/en/hooks の Stop）。
// 本当に進められる作業がないときは、行の頭に「進められる作業：なし（SC3-xx：理由、…）」と書けば通す。
// 課題のキーごとの理由を求めるのは、残りの課題を確かめずに「なし」と書かせないため。
// 止めたあとの再実行（stop_hook_active）でも止める。行を書けば必ず通れるので、止まり続けない
// （Claude Code 自身も、連続8回で止めるのをやめる）。
// 見ないもの：理由が本当か、裏の処理が終わるものか（ずっと動くサーバーでも通る）、裏の処理の間に実際に進めたか。

const BLOCK = 2;

const ENDED = new Set(["completed", "failed", "killed", "stopped", "cancelled"]);
// 行の頭（強調・箇条書きの印は許す）の「進められる作業：なし（理由）」
const NONE = /^[ \t]*(?:[-*][ \t]+)?(?:\*\*)?進められる作業[：:]\s*なし\s*[（(](.+)[）)]/m;
// 理由：課題のキーと、その理由（SC3-15：答え待ち）。または、作業を終えるとき
const PER_ISSUE = /SC3-\d+[^：:、。]*[：:]\s*[^\s：:、。）)]/;
const CLOSED = /オーナーが止めた|使用量の上限|1日の終わり/;

/** 止める理由（文字列）か、止めないなら null */
export const idleStopReason = (input) => {
  const running = (Array.isArray(input?.background_tasks) ? input.background_tasks : []).some(
    (t) => !ENDED.has(String(t?.status ?? "").toLowerCase()),
  );
  const planned = Array.isArray(input?.session_crons) && input.session_crons.length > 0;
  if (running || planned) return null;
  const text = String(input?.last_assistant_message ?? "").replace(/```[\s\S]*?```/g, "");
  const reason = text.match(NONE)?.[1] ?? "";
  if (PER_ISSUE.test(reason) || CLOSED.test(reason)) return null;
  return "裏で動いている処理がないのに返答を終えようとしている（オーナーが応答するまで作業が止まる）";
};

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};

const main = async () => {
  const input = JSON.parse((await readStdin()) || "{}");
  const reason = idleStopReason(input);
  if (reason === null) return;
  process.stderr.write(
    `止めました：${reason}（CLAUDE.md「承認を待たずに進める」「応答を遅くしない」）。` +
      "返答を終えずに、次の課題を今すぐ進めてください。" +
      "スプリントの残りの課題を確かめても本当に進められないときだけ、課題ごとの理由を付けて、行の頭に" +
      "「進められる作業：なし（SC3-xx：理由、SC3-yy：理由）」と書いてください" +
      "（作業を終えるときは「オーナーが止めた」「使用量の上限」「1日の終わり」）。\n",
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
