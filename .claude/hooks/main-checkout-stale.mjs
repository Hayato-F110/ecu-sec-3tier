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
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const git = (cwd, ...args) => spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8", timeout: 5000 });

/** 今の状態：古い版なら { key, warning }、そうでなければ null */
const staleState = (root) => {
  // 作業のブランチ（main 以外）では見ない。作業のブランチは main より古いことがふつうで、main に戻す話ではないため
  // （レビュー1回目の指摘1）。見るのは、ブランチなし（古い版を取り出した）か main のブランチだけ
  const branch = git(root, "symbolic-ref", "-q", "--short", "HEAD");
  const name = branch.status === 0 ? branch.stdout.trim() : "";
  if (name !== "" && name !== "main") return null;
  // 終了コード 0：含む、1：含まない、それ以外：比べられない
  const r = git(root, "merge-base", "--is-ancestor", "refs/remotes/origin/main", "HEAD");
  if (r.status !== 1) return null;
  const head = git(root, "rev-parse", "--short", "HEAD").stdout.trim();
  const main = git(root, "rev-parse", "--short", "refs/remotes/origin/main").stdout.trim();
  const fix = name === "main" ? "git pull --ff-only" : "git switch main と git pull --ff-only";
  return {
    key: `${name}:${head}:${main}`,
    warning:
      `注意（SC3-82）：元の場所（${root}）が origin/main（${main}）より古い版（${head}）です。` +
      "Hook は元の場所のファイルで動くので、main にマージ済みの Hook の直しが効いていません。" +
      `テストが終わったら、元の場所で最新にします（${fix}）。`,
  };
};

/** 元の場所が古い版なら警告の文、そうでなければ空の文字列 */
export const staleWarning = (root) => staleState(root)?.warning ?? "";

// 同じ古い版について、道具の後に毎回知らせない（文脈を埋めないため。レビュー1回目の指摘2）。
// 最後に知らせた状態を、一時フォルダのファイルに置く（テストでは MAIN_CHECKOUT_STALE_STATE_DIR で場所を変える）
const stateFile = (root) =>
  path.join(
    process.env.MAIN_CHECKOUT_STALE_STATE_DIR || os.tmpdir(),
    `sc3-main-checkout-stale-${createHash("sha256").update(root).digest("hex").slice(0, 16)}.txt`,
  );
const lastKey = (file) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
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
  const state = staleState(root);
  const file = stateFile(root);
  // 新しくなったら、覚えた状態を空にする（同じ古い版にまた戻ったときに、もう一度知らせるため。レビュー2回目の指摘1）
  const remember = (key) => {
    try {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, key);
    } catch {
      // 覚えられなくても、知らせは出す（レビュー2回目の指摘5）
    }
  };
  if (state === null) {
    if (lastKey(file) !== "") remember("");
    return;
  }
  const hookEventName = input.hook_event_name === "SessionStart" ? "SessionStart" : "PostToolUse";
  // 会話の始めは毎回知らせる。道具の後は、前に知らせた状態と違うときだけ
  if (hookEventName === "PostToolUse" && lastKey(file) === state.key) return;
  process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName, additionalContext: state.warning } }));
  remember(state.key);
};

// テストから import したときは動かさない（ほかの Hook と同じ書き方）
if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("main-checkout-stale.mjs")) {
  main().catch((error) => {
    // 知らせるだけの Hook なので、読めないときは何もしない
    console.error(`main-checkout-stale を実行できませんでした：${error.message}`);
  });
}
