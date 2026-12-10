// SessionStart・PostToolUse（Bash）の Hook：元の場所（CLAUDE_PROJECT_DIR。Hook が動く場所）の HEAD が origin/main を
// 含まない（古い版を取り出している）なら、追加の文脈（additionalContext）で Claude に知らせる。止めはしない。
// 理由：2026-12-09 に、テストのために元の場所で古い版（a4f4d05）を取り出し、Hook も古い版に戻って、
//       main にマージ済みの guard-jira-fields の直し（SC3-80）が効かずに止められた（SC3-82 の調べ）。
//       取り出し自体はテストに要る（作業場所には環境変数のファイルがない）ので、止めずに気づける形にした
//       （2026-12-10 にオーナーが案 A を承認）。
// 入力と出力の形は https://code.claude.com/docs/en/hooks で確かめた（exit 0 の標準エラーは Claude に見えない。
// additionalContext は hookSpecificOutput に入れる）。
// 見ないもの：origin/main がない・Git でない場所（何も出さない）。origin/main は手元の記録で比べる（fetch はしない）。

import { spawnSync } from "node:child_process";

const git = (cwd, ...args) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: 5000 });

/** 元の場所が古い版なら警告の文、そうでなければ空の文字列 */
export const staleWarning = (root) => {
  // 終了コード 0：含む、1：含まない、それ以外：比べられない
  const r = git(root, "merge-base", "--is-ancestor", "refs/remotes/origin/main", "HEAD");
  if (r.status !== 1) return "";
  const head = git(root, "rev-parse", "--short", "HEAD").stdout.trim();
  const main = git(root, "rev-parse", "--short", "refs/remotes/origin/main").stdout.trim();
  return (
    `注意（SC3-82）：元の場所（${root}）が origin/main（${main}）より古い版（${head}）を取り出しています。` +
    "Hook は元の場所のファイルで動くので、main にマージ済みの Hook の直しが効いていません。" +
    "テストが終わったら、元の場所で main に戻して最新にします（git switch main と git pull --ff-only）。"
  );
};

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};

const main = async () => {
  const input = JSON.parse((await readStdin()) || "{}");
  const root = process.env.CLAUDE_PROJECT_DIR || input.cwd;
  if (typeof root !== "string" || root === "") return;
  const warning = staleWarning(root);
  if (warning === "") return;
  const hookEventName = input.hook_event_name === "SessionStart" ? "SessionStart" : "PostToolUse";
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext: warning } }));
};

// テストから import したときは動かさない（ほかの Hook と同じ書き方）
if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("main-checkout-stale.mjs")) {
  main().catch((error) => {
    // 知らせるだけの Hook なので、読めないときは何もしない
    console.error(`main-checkout-stale を実行できませんでした：${error.message}`);
  });
}
