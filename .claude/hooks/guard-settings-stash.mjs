// PreToolUse の Hook：.claude/ に未コミットの変更があるときの git stash（変更を退避する形）を、実行の前に止める。
// 理由：.claude/settings.json の変更を退避すると、その間は deny などの決まりがその場で外れる
//       （自動のメモリーにあった決まりを Hook に移した。SC3-94）。
// 退避しない操作（list・show・apply・pop）は止めない。止めたら、標準エラーの文が Claude に渡る（終了コード 2）。
import { spawnSync } from "node:child_process";

const BLOCK = 2;
const NOT_STASH_AWAY = new Set(["list", "show", "apply", "pop", "drop", "clear", "branch", "create", "store"]);

/** 引用符の中の文を消す（コミットの文の中の言葉では止めない） */
const stripQuoted = (command) =>
  command.replace(/"(?:[^"\\]|\\.)*"/g, '""').replace(/'[^']*'/g, "''");

/** 変更を退避する git stash か（git stash・push・save・-u などの指定だけ） */
export const isStashAway = (command) => {
  if (typeof command !== "string") return false;
  for (const segment of stripQuoted(command).split(/;|&&|\|\||\||\n/)) {
    const tokens = segment.trim().split(/\s+/).filter(Boolean);
    const at = tokens.findIndex((t) => /^git(?:\.exe)?$/i.test(t));
    if (at === -1) continue;
    let i = at + 1;
    while (i < tokens.length && tokens[i].startsWith("-")) i += tokens[i] === "-C" || tokens[i] === "-c" ? 2 : 1;
    if (tokens[i] !== "stash") continue;
    // 引数なしの git stash も、NOT_STASH_AWAY にないので退避とみなす
    if (!NOT_STASH_AWAY.has(tokens[i + 1])) return true;
  }
  return false;
};

/** 止める理由（文字列）か、止めないなら null。changes は .claude/ の git status --porcelain の行 */
export const stashDecision = (command, changes) => {
  if (!isStashAway(command) || changes.length === 0) return null;
  return (
    "止めました：.claude/ に未コミットの変更があるときの git stash は使わない決まりです（CLAUDE.md・安全）。" +
    "設定（.claude/settings.json など）を退避すると、その間 deny などの決まりが外れます。" +
    `変更：${changes.slice(0, 5).join(" / ")}。先にコミットするか、作業場所を分けてください。\n`
  );
};

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};

const main = async () => {
  const input = JSON.parse((await readStdin()) || "{}");
  if (!["Bash", "PowerShell"].includes(input.tool_name)) return;
  const command = input.tool_input?.command;
  if (!isStashAway(command)) return;
  const status = spawnSync("git", ["status", "--porcelain", "--", ".claude"], {
    cwd: input.cwd || process.cwd(),
    encoding: "utf8",
  });
  // git が読めないときは、安全のほうに倒して止める
  const changes =
    status.status === 0 ? status.stdout.split("\n").filter(Boolean) : ["（git status が読めなかった）"];
  const reason = stashDecision(command, changes);
  if (reason === null) return;
  process.stderr.write(reason);
  process.exit(BLOCK);
};

// テストから import したときは動かさない（ほかの Hook と同じ書き方）
if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("guard-settings-stash.mjs")) {
  main().catch((error) => {
    process.stderr.write(`guard-settings-stash の Hook でエラー：${error}\n`);
    process.exit(1);
  });
}
