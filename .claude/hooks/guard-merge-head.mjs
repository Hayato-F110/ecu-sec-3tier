// PreToolUse の Hook（SC3-77）：gh pr merge のとき、PR の最後のコミットが、PR の説明の「### 実施したテスト」の表の
// コミットのどれとも違えば、マージの前に止める。
// 起きたこと（2026-12-06、SC3-33）：実装のコミットを push せず、設計案の文書だけの PR（最後のコミット 59bcfd1）を
// マージした。説明の表には 2d985d6 と書いてあったが、マージの前に比べていなかった（実装は main に入らなかった）。
// 決めたこと（2026-12-08 にオーナーが承認）：
// D1 gh pr merge の前に動く（番号がなければ、今のブランチの PR）
// D2 表の1列目のコミットのどれか1つが、PR の最後のコミットと一致すれば通す（短い形は前方一致）
// D3 表がない PR（文書だけの PR）は通す
// D4 PR の情報を読めなければ止める（マージは待てる。見られないまま通すと守りにならない）
// 止めたら、標準エラーの文が Claude に渡る（終了コード 2）。
import { execFileSync } from "node:child_process";

const BLOCK = 2;
// コマンドの位置（行の頭か ; & | ( のあと）。前に付けた環境の指定（GH_PROMPT_DISABLED=1 など）も許す
const AT_COMMAND = String.raw`(?:^|[;&|\n(]\s*)(?:[A-Za-z_]\w*=\S*\s+)*`;
// gh pr merge の指定のうち、値を1つ取るもの（値を PR の指定と取り違えないため）。
// 2026-12-08 に gh 2.106.1 の `gh pr merge --help` で確かめた（-R・--repo は gh の共通の指定）
const VALUE_FLAGS = new Set([
  "-A",
  "--author-email",
  "-b",
  "--body",
  "-F",
  "--body-file",
  "--match-head-commit",
  "-t",
  "--subject",
  "-R",
  "--repo",
]);

/** heredoc（<<'EOF' … EOF）と PowerShell のヒアストリング（@' … '@）の中身を取り除く（中の語をコマンドとみなさない） */
const stripQuoted = (command) =>
  String(command ?? "")
    .replace(/<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n\s*\2[ \t]*(?=\n|$)/g, "")
    .replace(/@(['"])\r?\n[\s\S]*?\r?\n\1@/g, "");

const MERGE = new RegExp(`${AT_COMMAND}gh\\s+pr\\s+merge\\b([^\\n;&|]*)`, "m");

export const isPrMerge = (command) => MERGE.test(stripQuoted(command));

/** 引数を、引用符を外して1つずつに分ける */
const words = (text) =>
  [...String(text).matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);

/** マージする PR の指定（番号・URL・ブランチ）。なければ null（今のブランチの PR） */
export const mergeTarget = (command) => {
  const m = stripQuoted(command).match(MERGE);
  if (!m) return null;
  const args = words(m[1]);
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("-")) {
      if (VALUE_FLAGS.has(a)) i++;
      continue;
    }
    return a;
  }
  return null;
};

/** 説明の「### 実施したテスト」の節の、表の1列目に書いたコミット（7〜40 文字の16進。小文字にそろえる） */
export const testedCommits = (body) => {
  const lines = String(body ?? "").split(/\r?\n/);
  const start = lines.findIndex((l) => /^#{2,4}\s*実施したテスト\s*$/.test(l.trim()));
  if (start < 0) return [];
  const commits = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,4}\s/.test(line.trim())) break; // 次の見出しで終わり
    if (!line.trim().startsWith("|")) continue;
    const first = line.trim().split("|")[1] ?? "";
    for (const m of first.matchAll(/\b[0-9a-fA-F]{7,40}\b/g)) commits.push(m[0].toLowerCase());
  }
  return commits;
};

/** 止めるか（{ block, message }） */
export const mergeDecision = ({ head, body }) => {
  const commits = testedCommits(body);
  if (commits.length === 0) return { block: false, message: "" };
  const h = String(head ?? "").toLowerCase();
  if (h !== "" && commits.some((c) => h.startsWith(c))) return { block: false, message: "" };
  return {
    block: true,
    message:
      `止めました（SC3-77）：PR の最後のコミット ${h.slice(0, 7) || "（不明）"} が、PR の説明の「実施したテスト」の表のコミット` +
      `（${[...new Set(commits)].join("・")}）のどれとも違います。テストした版を push していないか、表が古いおそれがあります。` +
      "手元の版を push したか（git log origin/<ブランチ>）を確かめ、テストした版で表を書き直してから、もう一度マージしてください。",
  };
};

/** 入力（Hook の JSON）と、PR を読む関数から、止めるかを決める（テストでは読む関数を差し替える） */
export const run = (input, viewPr) => {
  const command = input?.tool_input?.command;
  if (!isPrMerge(command)) return { block: false, message: "" };
  const target = mergeTarget(command);
  let pr;
  try {
    pr = viewPr(target);
  } catch (error) {
    return {
      block: true,
      message: `止めました（SC3-77）：マージする PR の情報を読めませんでした（${error.message}）。gh pr view で読めることを確かめてから、もう一度マージしてください。`,
    };
  }
  if (!pr?.headRefOid) {
    return {
      block: true,
      message: "止めました（SC3-77）：マージする PR の最後のコミットを読めませんでした。gh pr view で確かめてから、もう一度マージしてください。",
    };
  }
  return mergeDecision({ head: pr.headRefOid, body: pr.body });
};

const ghView = (cwd) => (target) =>
  JSON.parse(
    execFileSync("gh", ["pr", "view", ...(target ? [target] : []), "--json", "headRefOid,body"], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 10_000,
    }),
  );

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};

const main = async () => {
  const raw = await readStdin();
  // マージでないコマンドは、入力を読めなくても止めない（すべてのコマンドの前に動くため）
  if (!/gh\s+pr\s+merge/.test(raw)) return;
  const input = JSON.parse(raw);
  const result = run(input, ghView(input.cwd || process.cwd()));
  if (!result.block) return;
  process.stderr.write(`${result.message}\n`);
  process.exit(BLOCK);
};

// テストから import したときは動かさない（ほかの Hook と同じ書き方）
if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("guard-merge-head.mjs")) {
  main().catch((error) => {
    // 入力そのものを読めないときも止める（D4）
    process.stderr.write(`止めました（SC3-77）：guard-merge-head を実行できませんでした：${error.message}\n`);
    process.exit(BLOCK);
  });
}
