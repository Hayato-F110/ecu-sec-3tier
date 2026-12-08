// PreToolUse の Hook（SC3-77）：gh pr merge のとき、PR の最後のコミットが、PR の説明の「### 実施したテスト」の表の
// コミットのどれとも違えば、マージの前に止める。
// 起きたこと（2026-12-06、SC3-33）：実装のコミットを push せず、設計案の文書だけの PR（最後のコミット 59bcfd1）を
// マージした。説明の表には 2d985d6 と書いてあったが、マージの前に比べていなかった（実装は main に入らなかった）。
// 決めたこと（2026-12-08 にオーナーが承認）：
// D1 gh pr merge の前に動く（番号がなければ、今のブランチの PR）
// D2 表のコミットのどれか1つが、PR の最後のコミットと一致すれば通す（短い形は前方一致）
// D3 表がない PR（文書だけの PR）は通す
// D4 PR の情報を読めなければ止める（マージは待てる。見られないまま通すと守りにならない）
// レビュー1回目の直し：見出しの続き・「コミット｜値」の表も読み、節があるのにコミットがなければ止める。
// 同じ呼び出しで push のあとにマージする・--auto は止める（確かめたあとに最後のコミットが変わるため）。
// 1つのコマンドのマージをすべて見る。引用符を考えて語に分ける（引用符の中の文字はコマンドとみなさない）。
// PowerShell の {}・gh.exe・大文字・gh の前置きの指定・bash -c などに渡す文字も見る。--repo・GH_REPO・先頭の cd を渡す。
// 止めたら、標準エラーの文が Claude に渡る（終了コード 2）。
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

const BLOCK = 2;
// gh pr merge の指定のうち、値を1つ取るもの（値を PR の指定と取り違えないため）。
// 2026-12-08 に gh 2.106.1 の `gh pr merge --help` で確かめた（-R・--repo は gh の共通の指定）
const VALUE_FLAGS = new Set(["-A", "--author-email", "-b", "--body", "-F", "--body-file", "--match-head-commit", "-t", "--subject"]);
const REPO_FLAGS = new Set(["-R", "--repo"]);
// 文字をコマンドとして動かすシェルと、その指定。-c をまとめた短い指定（-ec・-lc・-xec）も含める
// （長い指定 -NonInteractive などを取り違えないよう、短いものだけ。レビュー2回目の指摘2）
const SHELLS = /^(bash|sh|zsh|pwsh|powershell)(\.exe)?$/i;
const SHELL_RUN = /^(-[a-z]{0,3}c[a-z]{0,3}|-command)$/i;
const EVALS = /^(invoke-expression|iex)$/i;
// heredoc。前の行の文字（2）と中身（5）も取る
const HEREDOC = /(^|\n)([^\n]*?)<<-?\s*(['"]?)(\w+)\3[^\n]*\r?\n([\s\S]*?)\r?\n\s*\4[ \t]*(?=\r?\n|$)/g;

/** heredoc（<<'EOF' … EOF）と PowerShell のヒアストリング（@' … '@）の中身を取り除く。改行は LF・CRLF のどちらも */
const stripHeredocs = (command) =>
  String(command ?? "")
    .replace(HEREDOC, (_m, start, before) => `${start}${before}`)
    .replace(/@(['"])\r?\n[\s\S]*?\r?\n\1@/g, "");

/** シェルに渡す heredoc の中身（bash <<'EOF' … EOF）。シェルでないコマンド（cat など）の heredoc は入れない */
const shellHeredocs = (command) =>
  [...String(command ?? "").matchAll(HEREDOC)]
    .filter((m) => /(^|[\s;&|(])(bash|sh|zsh)(\.exe)?(\s|$)/i.test(m[2]))
    .map((m) => m[5]);

/**
 * コマンドを、区切り（; & | 改行。引用符の外だけ）ごとの語の並びにする。
 * 語は { text, quoted }。引用符の中の ; や ( は区切りにしない
 */
export const segments = (command) => {
  const s = stripHeredocs(command);
  const out = [];
  let words = [];
  let word = "";
  let quoted = false;
  let inWord = false;
  const endWord = () => {
    if (inWord) words.push({ text: word, quoted });
    word = "";
    quoted = false;
    inWord = false;
  };
  const endSegment = () => {
    endWord();
    if (words.length > 0) out.push(words);
    words = [];
  };
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      // 二重引用符の中の \" ・ `"（PowerShell）・\\ は、引用符の終わりとみなさない（レビュー2回目の指摘8）
      let j = i + 1;
      while (j < s.length && s[j] !== '"') {
        if ((s[j] === "\\" || s[j] === "`") && (s[j + 1] === '"' || s[j + 1] === "\\")) {
          word += s[j + 1];
          j += 2;
        } else {
          word += s[j];
          j += 1;
        }
      }
      quoted = true;
      inWord = true;
      i = j;
    } else if (c === "'") {
      const close = s.indexOf(c, i + 1);
      const end = close < 0 ? s.length : close;
      word += s.slice(i + 1, end);
      quoted = true;
      inWord = true;
      i = end;
    } else if ((c === "\\" || c === "`") && (s[i + 1] === "\n" || (s[i + 1] === "\r" && s[i + 2] === "\n"))) {
      // 行の続き（bash の \＋改行、PowerShell の `＋改行）は、区切りでなく空白（レビュー2回目の指摘1）
      endWord();
      i += s[i + 1] === "\r" ? 2 : 1;
    } else if (c === ";" || c === "&" || c === "|" || c === "\n" || c === "\r") {
      endSegment();
    } else if (/\s/.test(c)) {
      endWord();
    } else {
      word += c;
      inWord = true;
    }
  }
  endSegment();
  return out;
};

// 語の前後の囲み（( { $( @( `）を外す。引用符で囲んだ語はそのまま
const bare = (w) =>
  w.quoted ? w.text : w.text.replace(/^(?:\$\(|@\(|[`({])+/, "").replace(/[`)}]+$/, "");
// 住所つき（C:/…/gh.exe・/usr/bin/gh）や、引用符で囲んだ名前（"gh"）も gh とみなす（レビュー2回目の指摘3）
const commandName = (w) => bare(w).replace(/\\/g, "/").split("/").pop();
const isGh = (w) => /^gh(\.exe)?$/i.test(commandName(w));

/** 1つの区切りの中の gh pr merge（なければ null）。{ target, repo, auto } */
const mergeIn = (words) => {
  for (let i = 0; i < words.length; i++) {
    if (!isGh(words[i])) continue;
    let j = i + 1;
    let repo = null;
    // gh と pr の間の指定（-R o/r・--repo=o/r）
    while (j < words.length && bare(words[j]).startsWith("-")) {
      const a = bare(words[j]);
      if (REPO_FLAGS.has(a)) {
        repo = bare(words[j + 1] ?? { text: "" }) || null;
        j += 2;
      } else if (a.startsWith("--repo=")) {
        repo = a.slice("--repo=".length);
        j += 1;
      } else j += 1;
    }
    if (bare(words[j] ?? { text: "" }).toLowerCase() !== "pr") continue;
    if (bare(words[j + 1] ?? { text: "" }).toLowerCase() !== "merge") continue;
    let target = null;
    let auto = false;
    const args = words.slice(j + 2).map(bare).filter((a) => a !== "");
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      if (REPO_FLAGS.has(a)) {
        repo = args[k + 1] ?? null;
        k++;
      } else if (a.startsWith("--repo=")) repo = a.slice("--repo=".length);
      else if (a === "--auto" || (a.startsWith("--auto=") && a !== "--auto=false")) auto = true;
      else if (VALUE_FLAGS.has(a)) k++;
      else if (!a.startsWith("-") && target === null) target = a;
    }
    // 前に付けた環境の指定（GH_REPO=o/r gh pr merge）
    for (const w of words.slice(0, i)) {
      const m = bare(w).match(/^GH_REPO=(.+)$/);
      if (m && repo === null) repo = m[1];
    }
    return { target, repo, auto };
  }
  return null;
};

const isPush = (words) => {
  const i = words.findIndex((w) => !w.quoted && /^git(\.exe)?$/i.test(bare(w)));
  if (i < 0) return false;
  // git と push の間の指定（-C 場所 など）を飛ばす
  for (let j = i + 1; j < words.length; j++) {
    const a = bare(words[j]);
    if (a === "-C" || a === "-c") {
      j++;
      continue;
    }
    if (a.startsWith("-")) continue;
    return a === "push";
  }
  return false;
};

/**
 * cd などの行き先。指定の語（-Path・-LiteralPath・/d）は飛ばす。Git Bash の /c/… は c:/…、~ は自分のフォルダにする
 * （そのまま渡すと gh を動かす場所が見つからず、正しいマージまで止めるため。レビュー2回目の指摘5）
 */
const cdTarget = (words) => {
  if (!/^(cd|set-location|sl|chdir|pushd|push-location)$/i.test(bare(words[0] ?? { text: "" }))) return null;
  const arg = words.slice(1).map(bare).find((a) => !a.startsWith("-") && a.toLowerCase() !== "/d");
  if (!arg) return null;
  const drive = arg.match(/^\/([a-zA-Z])(\/.*)?$/);
  if (drive) return `${drive[1]}:${drive[2] ?? "/"}`;
  if (arg === "~" || arg.startsWith("~/") || arg.startsWith("~\\")) return path.join(os.homedir(), arg.slice(1));
  return arg;
};

/** 前の区切りで設定した GH_REPO（export GH_REPO=…・$env:GH_REPO=…。レビュー2回目の指摘6） */
const repoSetting = (words) => {
  const texts = words.map(bare);
  const at = /^export$/i.test(texts[0] ?? "") ? 1 : 0;
  const m = String(texts[at] ?? "").match(/^(?:\$env:)?GH_REPO=(.+)$/i);
  return m && (at === 1 || /^\$env:/i.test(texts[at])) ? m[1] : null;
};

/** コマンドを読み、マージの一覧と、push があったかを返す（シェルに渡す文字の中は、同じ形で読む） */
const scan = (command, state = { dir: null, pushed: false, repo: null }) => {
  const found = [];
  const add = (inner) => {
    for (const m of inner.found) found.push({ ...m, dir: m.dir ?? state.dir, pushBefore: m.pushBefore || state.pushed });
    if (inner.pushed) state.pushed = true;
  };
  // シェルに渡す heredoc（bash <<'EOF' … EOF）の中（レビュー2回目の指摘2）
  for (const text of shellHeredocs(command)) add(scan(text, { ...state }));
  for (const words of segments(command)) {
    const cd = cdTarget(words);
    if (cd !== null) state.dir = cd;
    const repo = repoSetting(words);
    if (repo !== null) state.repo = repo;
    // シェルや iex に渡す文字（bash -ec "…"・pwsh -NoProfile -Command "…"・iex "…"）
    for (let i = 0; i < words.length; i++) {
      const name = commandName(words[i]);
      let k = -1;
      if (SHELLS.test(name)) {
        for (let j = i + 1; j < words.length && bare(words[j]).startsWith("-"); j++) {
          if (SHELL_RUN.test(bare(words[j]))) {
            k = j + 1;
            break;
          }
        }
      } else if (EVALS.test(name)) {
        k = i + 1;
        if (/^-command$/i.test(bare(words[k] ?? { text: "" }))) k += 1;
      }
      if (k > 0 && words[k]) add(scan(words[k].text, { ...state }));
    }
    if (isPush(words)) state.pushed = true;
    const m = mergeIn(words);
    if (m) found.push({ ...m, repo: m.repo ?? state.repo, dir: state.dir, pushBefore: state.pushed });
  }
  return { found, pushed: state.pushed };
};

/**
 * コマンドの中のすべての gh pr merge。{ target, repo, auto, dir, pushBefore }。
 * bash -c "…" などに渡す文字の中も見る
 */
export const findMerges = (command) => scan(command).found;

export const isPrMerge = (command) => findMerges(command).length > 0;

/** 最初のマージの PR の指定（番号・URL・ブランチ）。なければ null（今のブランチの PR） */
export const mergeTarget = (command) => findMerges(command)[0]?.target ?? null;

/** 「実施したテスト」の節の行（なければ null） */
const testedSection = (body) => {
  const lines = String(body ?? "").split(/\r?\n/);
  // 見出しは先頭で比べる（「実施したテスト（再現できるように）」も同じ節。レビュー1回目の指摘1）。
  // 見出しの記号のほか、太字の「**実施したテスト**」も節とみなす（レビュー2回目の指摘7）
  const start = lines.findIndex((l) => /^(?:#{2,6}\s*|\*\*\s*)実施したテスト/.test(l.trim()));
  if (start < 0) return null;
  const section = [];
  for (const line of lines.slice(start + 1)) {
    // 次の見出し、か次の太字だけの行で終わり
    if (/^#{1,6}\s/.test(line.trim()) || /^\*\*[^*]+\*\*[：:]?\s*$/.test(line.trim())) break;
    section.push(line);
  }
  return section;
};

const cellsOf = (line) => line.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
const hexes = (cell) => [...String(cell ?? "").matchAll(/\b[0-9a-fA-F]{7,40}\b/g)].map((m) => m[0].toLowerCase());

/**
 * 「実施したテスト」の節の表のコミット（7〜40 文字の16進。小文字にそろえる）。
 * 列の名前が「コミット」の列を読む（なければ1列目）。1つ目の欄が「コミット」の行（コミット｜値の表）は2つ目の欄を読む
 */
export const testedCommits = (body) => {
  const section = testedSection(body);
  if (section === null) return [];
  // 続いた | の行を1つの表にする（節に表が2つあれば、表ごとに列の名前を読む。レビュー2回目の指摘9）
  const tables = [];
  let current = null;
  for (const line of section) {
    if (line.trim().startsWith("|")) {
      if (current === null) tables.push((current = []));
      current.push(cellsOf(line));
    } else current = null;
  }
  const commits = [];
  for (const [header, ...rows] of tables) {
    // 1行目が「コミット｜値」の行（1行目にコミットがある形。レビュー2回目の指摘4）
    if (header[0] === "コミット" && hexes(header[1]).length > 0) commits.push(...hexes(header[1]));
    const named = header.findIndex((c) => c === "コミット");
    const col = named < 0 ? 0 : named;
    for (const cells of rows) {
      if (cells.every((c) => /^:?-+:?$/.test(c) || c === "")) continue; // 区切りの行
      if (cells[0] === "コミット") commits.push(...hexes(cells[1]));
      else commits.push(...hexes(cells[col]));
    }
  }
  return commits;
};

/** 止めるか（{ block, message }） */
export const mergeDecision = ({ head, body }) => {
  const section = testedSection(body);
  if (section === null) return { block: false, message: "" }; // D3：文書だけの PR
  const commits = testedCommits(body);
  const h = String(head ?? "").toLowerCase();
  if (commits.length === 0) {
    return {
      block: true,
      message:
        "止めました（SC3-77）：PR の説明に「実施したテスト」の節がありますが、表にコミットが見つかりません。" +
        "「コミット」の列（か、「コミット｜値」の行）に、テストした版のコミットを書いてから、もう一度マージしてください。",
    };
  }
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
  const merges = findMerges(input?.tool_input?.command);
  for (const m of merges) {
    if (m.pushBefore) {
      return {
        block: true,
        message:
          "止めました（SC3-77）：同じ呼び出しの中で、push のあとにマージしています。確かめたあとに PR の最後のコミットが変わるので、" +
          "push とマージを別の呼び出しに分け、push した版で CI と表を確かめてからマージしてください。",
      };
    }
    if (m.auto) {
      return {
        block: true,
        message:
          "止めました（SC3-77）：--auto のマージは、あとで（条件がそろったときに）マージされるので、そのときの最後のコミットを確かめられません。" +
          "CI が終わってから、--auto なしでマージしてください。",
      };
    }
    let pr;
    try {
      pr = viewPr({ target: m.target, repo: m.repo, dir: m.dir });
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
    const d = mergeDecision({ head: pr.headRefOid, body: pr.body });
    if (d.block) return d;
  }
  return { block: false, message: "" };
};

const ghView =
  (cwd) =>
  ({ target, repo, dir }) =>
    JSON.parse(
      execFileSync(
        "gh",
        ["pr", "view", ...(target ? [target] : []), ...(repo ? ["--repo", repo] : []), "--json", "headRefOid,body"],
        {
          cwd: dir ? path.resolve(cwd, dir) : cwd,
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
          timeout: 10_000,
        },
      ),
    );

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};

const main = async () => {
  const raw = await readStdin();
  let input;
  try {
    input = JSON.parse(raw || "{}");
  } catch (error) {
    // 入力を読めないとき：マージらしい文字があれば止める（D4）、なければ通す（すべてのコマンドの前に動くため）
    if (/merge/i.test(raw)) throw error;
    return;
  }
  // マージでないコマンドは早く通す（大文字・小文字を区別しない）
  if (!/merge/i.test(String(input?.tool_input?.command ?? ""))) return;
  const result = run(input, ghView(input.cwd || process.cwd()));
  if (!result.block) return;
  process.stderr.write(`${result.message}\n`);
  process.exit(BLOCK);
};

// テストから import したときは動かさない（ほかの Hook と同じ書き方）
if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("guard-merge-head.mjs")) {
  main().catch((error) => {
    process.stderr.write(`止めました（SC3-77）：guard-merge-head を実行できませんでした：${error.message}\n`);
    process.exit(BLOCK);
  });
}
