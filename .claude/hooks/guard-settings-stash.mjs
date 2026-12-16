// PreToolUse の Hook：.claude/ に未コミットの変更があるときの git stash（変更を退避する形）を、実行の前に止める。
// 理由：.claude/settings.json の変更を退避すると、その間は deny などの決まりがその場で外れる
//       （自動のメモリーにあった決まりを Hook に移した。SC3-94）。
// 退避しない操作（list・show・apply・pop など）は止めない。-a・--all は、Git の対象外のファイル
// （.claude/settings.local.json・作業場所のフォルダ）も退避するので、変更が見えなくても止める。
// 止めたら、標準エラーの文が Claude に渡る（終了コード 2）。Hook が失敗したときも止める側に倒す。
import { spawnSync } from "node:child_process";
import path from "node:path";

const BLOCK = 2;
const NOT_STASH_AWAY = new Set(["list", "show", "apply", "pop", "drop", "clear", "branch", "create", "store"]);
// git の前に置く指定のうち、次の語を値にとるもの
const GIT_OPTS_WITH_VALUE = new Set(["-C", "-c", "--git-dir", "--work-tree", "--namespace", "--exec-path"]);

/** 引用符の中の文を消す（コミットの文の中の言葉では止めない）。引用した git の場所は git として残す */
const stripQuoted = (command) =>
  command
    .replace(/"[^"]*[\\/]git(?:\.exe)?"/gi, "git")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/'[^']*'/g, "''");

const isGit = (token) => /(?:^|[\\/])git(?:\.exe)?$/i.test(token);

/**
 * 変更を退避する git stash なら { all, dir }、そうでなければ null。
 * all：-a・--all がある。dir：stash が働く場所（git -C の値か、同じコマンドの中の直前の cd の先）。なければ null
 */
export const findStash = (command) => {
  if (typeof command !== "string") return null;
  let cdDir = null;
  for (const segment of stripQuoted(command).split(/;|&&|\|\||\||\n|\(|\)|\{|\}|`|\$\(/)) {
    const tokens = segment.trim().split(/\s+/).filter(Boolean);
    if (/^(cd|Set-Location|pushd)$/i.test(tokens[0] ?? "") && tokens[1]) cdDir = tokens[1];
    const at = tokens.findIndex(isGit);
    if (at === -1) continue;
    let dir = cdDir;
    let i = at + 1;
    while (i < tokens.length && tokens[i].startsWith("-")) {
      if (tokens[i] === "-C") dir = tokens[i + 1] ?? dir;
      i += GIT_OPTS_WITH_VALUE.has(tokens[i]) ? 2 : 1;
    }
    if (tokens[i] !== "stash") continue;
    // 引数なしの git stash も、NOT_STASH_AWAY にないので退避とみなす
    if (NOT_STASH_AWAY.has(tokens[i + 1])) continue;
    const rest = tokens.slice(i + 1);
    const all = rest.some((t) => t === "--all" || /^-[A-Za-z]*a[A-Za-z]*$/.test(t));
    return { all, dir };
  }
  return null;
};

/** 変更を退避する git stash か */
export const isStashAway = (command) => findStash(command) !== null;

/** 止める理由（文字列）か、止めないなら null。changes は .claude/ の git status --porcelain の行 */
export const stashDecision = (command, changes) => {
  const stash = findStash(command);
  if (stash === null) return null;
  const head = "止めました：.claude/ の設定を退避しうる git stash は使わない決まりです（CLAUDE.md・安全）。";
  const why = "設定（.claude/settings.json・settings.local.json）を退避すると、その間 deny などの決まりが外れます。";
  if (stash.all) {
    return `${head}${why}-a・--all は Git の対象外の設定も退避するので、変更の有無にかかわらず止めます。\n`;
  }
  if (changes.length === 0) return null;
  return `${head}${why}変更：${changes.slice(0, 5).join(" / ")}。先にコミットするか、作業場所を分けてください。\n`;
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
  const stash = findStash(command);
  if (stash === null) return;
  const base = input.cwd || process.cwd();
  // ":/.claude" はリポジトリの一番上からの場所（作業の場所がサブフォルダでも .claude/ を見る）
  const status = spawnSync("git", ["status", "--porcelain", "--", ":/.claude"], {
    cwd: stash.dir ? path.resolve(base, stash.dir) : base,
    encoding: "utf8",
  });
  // git が読めないとき（場所がない・リポジトリでない）は、安全のほうに倒して止める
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
    // 失敗したら止める側に倒す（settings.json の onFailure: block と同じ向き）
    process.stderr.write(`guard-settings-stash の Hook でエラー（止めました）：${error}\n`);
    process.exit(BLOCK);
  });
}
