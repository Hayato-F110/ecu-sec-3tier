// Stop の Hook：最後の返答に、実在するファイル・フォルダーのパスを逆引用符だけで書き、同じ返答にそのパスへのリンクが
// 1つもなければ止める（終了コード 2）。
// 理由：2026-11-24 にオーナーが「開いて確かめるファイルはクリックできるリンクにする」と求めたあと、2026-11-26 に設計案の
//       ファイルを文字だけで書き、もう一度言わせた（SC3-45。2026-11-30 にオーナーが設計案を承認）。
// SC3-84（2026-12-10 にオーナーが承認）：リンク先がプロジェクトの根から開けない（ない・.. で外に出る・絶対パス）ときも止める。
//       URL・メール・ページの中の見出しへのリンクと、コードブロックの中は見ない。
// 入力の形は https://code.claude.com/docs/en/hooks で確かめた（Stop は last_assistant_message・stop_hook_active を受け取る）。
// リンクのないパスの確かめで見ないもの：コードブロックの中、空白を含む逆引用符（コマンドなど）、/ を含まない名前、
// 終わりの / を除くと / がないフォルダー（docs/ など）、プロジェクトの外のパス（文字で書いたもの）。
// どちらの確かめも、途中の返答と、止めたあとの書き直しの返答（止め続けないため）は見ない。

import { existsSync } from "node:fs";
import path from "node:path";

const BLOCK = 2;

/** パスの形をそろえる：\ を / に、行番号（:12・:12-20・#L3）・先頭の ./・終わりの / を除く */
const normalize = (raw) =>
  raw
    .trim()
    .replace(/\\/g, "/")
    .replace(/(?:#.*|:\d+(?:[-:]\d+)?)$/, "")
    .replace(/^\.\//, "")
    .replace(/\/$/, "");

const decode = (url) => {
  try {
    return decodeURIComponent(url);
  } catch {
    return url;
  }
};

/** プロジェクトの中のパスの形か（絶対パス・URL・~・..・記号・空白を含むものは見ない） */
const isProjectPath = (p) => p.includes("/") && !/^[/~]|[\s:*?"<>|$(){}]/.test(p) && !p.split("/").includes("..");

/** リンクのないパスの一覧（重なりは1つに）。exists(パス) は、プロジェクトにあるか */
export const findUnlinkedPaths = (text, exists) => {
  if (typeof text !== "string") return [];
  const plain = text.replace(/^[ \t>]*(```+|~~~+)[\s\S]*?^[ \t>]*\1/gm, "");
  const links = [...plain.matchAll(/\]\(<?([^)>\s]+)>?(?:\s+"[^"]*")?\)/g)].map((m) => normalize(decode(m[1])));
  // 絶対パスや GitHub の URL のリンクは、終わりがそのパスなら、そのパスへのリンクとみなす
  const isLinked = (p) => links.some((l) => l === p || (/^(?:[a-z]+:|\/)/i.test(l) && l.endsWith(`/${p}`)));
  const found = new Set();
  for (const m of plain.matchAll(/(`+)([^`\n]+)\1/g)) {
    const p = normalize(m[2]);
    if (isProjectPath(p) && !isLinked(p) && exists(p)) found.add(p);
  }
  return [...found];
};

/** 見ないリンク：URL・メール・ページの中の見出し */
const isWebLink = (url) => /^(?:https?:|mailto:|#)/i.test(url);
/**
 * 絶対パス（C:/・C:\・/c/・/・~・\\・file: など、ほかの書き方のリンク）。
 * 「README.md:10」のような根の直下のファイルの行の指定は、: のあとが数字なので含めない（レビュー1回目の指摘1）
 */
const isAbsolute = (url) => /^(?:[a-z]:[\\/]|[/\\~]|[a-z][a-z0-9+.-]+:(?!\d))/i.test(url);
/** .. をたどると、プロジェクトの根より外に出るか（中に留まる .. は、あるかだけを見る。レビュー1回目の指摘3） */
const leavesProject = (p) => {
  const n = path.posix.normalize(p);
  return n === ".." || n.startsWith("../");
};

/**
 * プロジェクトの根から開けないリンクの一覧（SC3-84。重なりは1つに）。
 * 根から見つからない・.. で外に出る・絶対パスのリンク。exists(パス) は、プロジェクトにあるか
 */
export const findBrokenLinks = (text, exists) => {
  if (typeof text !== "string") return [];
  // コードブロックと、逆引用符の中（リンクの書き方の例を書いた文）は見ない（レビュー1回目の指摘2）
  const plain = text.replace(/^[ \t>]*(```+|~~~+)[\s\S]*?^[ \t>]*\1/gm, "").replace(/(`+)[^`\n]*?\1/g, "");
  const found = new Map();
  for (const m of plain.matchAll(/\]\(<?([^)>\s]+)>?(?:\s+"[^"]*")?\)/g)) {
    const url = m[1];
    if (isWebLink(url)) continue;
    const p = normalize(decode(url));
    const broken = isAbsolute(url) || leavesProject(p) || !exists(path.posix.normalize(p));
    if (broken && !found.has(p)) found.set(p, url.replace(/#.*$/, ""));
  }
  return [...found.values()];
};

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};

const main = async () => {
  const input = JSON.parse((await readStdin()) || "{}");
  if (input.stop_hook_active === true) return;
  const root = process.env.CLAUDE_PROJECT_DIR || input.cwd;
  if (typeof root !== "string") return;
  const exists = (p) => existsSync(path.join(root, p));
  const found = findUnlinkedPaths(input.last_assistant_message, exists);
  const broken = findBrokenLinks(input.last_assistant_message, exists);
  if (found.length === 0 && broken.length === 0) return;
  if (found.length > 0) {
    const list = found.map((p) => `- [${p.split("/").pop()}](${p})`).join("\n");
    process.stderr.write(
      `止めました：返答の中のファイルのパスが、クリックできるリンクになっていません。次の形のリンクにします` +
        `（同じパスは、1か所がリンクならよい）。直す行だけを書いてください（返答の全文を出し直さない）。\n${list}\n`,
    );
  }
  if (broken.length > 0) {
    process.stderr.write(
      `止めました（SC3-84）：次のリンクは、プロジェクトの根から開けません（ない・外に出る・絶対パス）。` +
        `根からの相対の場所で書き直してください。プロジェクトの外のファイルは、リンクにせず場所を文字で書きます。` +
        `直す行だけを書いてください（返答の全文を出し直さない）。\n${broken.map((u) => `- ${u}`).join("\n")}\n`,
    );
  }
  process.exit(BLOCK);
};

// テストから import したときは動かさない（ほかの Hook と同じ書き方）
if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("link-paths.mjs")) {
  main().catch((error) => {
    // 読めないときは通す（応答を止め続けないため）
    console.error(`link-paths を実行できませんでした（通します）：${error.message}`);
  });
}
