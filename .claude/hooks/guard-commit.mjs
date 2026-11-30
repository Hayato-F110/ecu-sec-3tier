// PreToolUse の Hook（Bash・PowerShell）：次の3つを止める（終了コード 2）。
// 1. 検査（pytest・npm test・lint・build・ruff・node --test など）と git commit を、「&&」以外でつないだコマンド
//    理由：2026-11-29、検査とコミットを「;」でつなぎ、落ちたままコミットした（789c22d）
// 2. git add -A・--all・.（ファイルを名前で指定する）
//    理由：2026-11-30、決まりを守らずに git add -A でコミットした（7071d09）
// 3. cd（Set-Location など）と git を1つのコマンドに書くこと
//    理由：別のフォルダへの cd と git を1つに書くと許可の確認が出る（https://code.claude.com/docs/en/permissions ）。
//          会話の記録で、シェル 1,554 回のうち 233 回がこの形だった
//          今いる場所への cd は、Claude Code が Hook の前に取り除くので止まらない。サブエージェントは、呼び出しごとに場所が
//          戻り、cd を先に呼べないので、3 だけ通す
// SC3-64（2026-11-30 にオーナーが決めた）。入力の形は https://code.claude.com/docs/en/hooks で確かめた
// （Bash も PowerShell も tool_input.command）。
// 守れないこと：検査を別のコマンドで流し、落ちた結果を見ずにコミットした場合（529ea9c の形）。bash -c "…"・eval の中と、
// 変数・関数・別名・xargs・docker compose exec を通した呼び出し。(( )) や let の中の << のあと。git commit -a・git add -u（追っているファイルだけを足す）。check; [ $? -eq 0 ] && git commit や { 検査; } && git commit のような、
// 「&&」だけでない形は、正しくても止める（「&&」に書き直せる）。git add $(pwd) など、実行しないと分からない指定は止められない。
// 初めから全部を防ぐ仕組みではなく、これまでの失敗の形をうっかり繰り返さないためのもの（レビュー2回目の仕分け）。

const BLOCK = 2;

/**
 * コマンドを、命令の並び [{ words, ops }] に分ける。ops は、前の命令との間のつなぎ（かっこは含めない）。
 * 引用の中・heredoc・ヒアストリング・注釈は、つなぎや命令とみなさない。二重引用の中の $(…) の命令は、つなぎのない命令として数える。
 */
export const splitCommands = (command, tool) => {
  const s = String(command).replace(/\r\n/g, "\n");
  const ps = tool === "PowerShell";
  const esc = ps ? "`" : "\\";
  const nested = []; // 二重引用の中の $(…) にあった命令

  /** i から読む。inner なら、対になる ) で終わる。返すのは命令の並びと、次の位置 */
  const scan = (from, inner) => {
    const list = [];
    const heredocs = []; // 次の改行のあとに本文が始まる heredoc の終わりの語
    let ops = [];
    let words = [];
    let word = null;
    let depth = 0;
    let i = from;
    const add = (text) => {
      word = (word ?? "") + text;
    };
    let target = false; // 次の語は出力先（命令の語に数えない）
    const endWord = () => {
      if (word === null) return;
      if (!target) words.push(word);
      target = false;
      word = null;
    };
    const endCommand = (op) => {
      endWord();
      target = false;
      if (words.length > 0) {
        list.push({ words, ops });
        words = [];
        ops = [];
      }
      if (op) ops.push(op);
    };
    // Bash の算術 $((1<<2)) の長さ（違えば 0。$((cd a; ls) | wc) や PowerShell の $((Get-Date).Year) は算術でない）
    const arithmeticLength = () => (ps ? 0 : (s.slice(i).match(/^\$\(\([^\n"'`;|&)]*\)\)/)?.[0].length ?? 0));
    while (i < s.length) {
      const rest = s.slice(i, i + 3);
      const c = s[i];
      if (ps && /^@['"]\n/.test(rest)) {
        const end = s.indexOf("\n" + rest[1] + "@", i + 2);
        add("");
        i = end < 0 ? s.length : end + 3;
      } else if (ps && rest.startsWith("<#")) {
        const end = s.indexOf("#>", i);
        i = end < 0 ? s.length : end + 2;
      } else if (c === esc) {
        if (s[i + 1] !== "\n") add(s[i + 1] ?? "");
        i += 2;
      } else if (!ps && rest.startsWith("$'")) {
        add("");
        i += 2;
        while (i < s.length && s[i] !== "'") {
          if (s[i] === "\\") i += 1;
          add(s[i] ?? "");
          i += 1;
        }
        i += 1;
      } else if (c === "'") {
        const end = s.indexOf("'", i + 1);
        add(s.slice(i + 1, end < 0 ? s.length : end));
        i = end < 0 ? s.length : end + 1;
      } else if (c === '"') {
        add("");
        i += 1;
        while (i < s.length && s[i] !== '"') {
          if (arithmeticLength() > 0) i += arithmeticLength();
          else if (s.startsWith("$(", i)) {
            const r = scan(i + 2, true);
            nested.push(...r.list);
            i = r.next;
          } else {
            if (s[i] === esc) i += 1;
            add(s[i] ?? "");
            i += 1;
          }
        }
        i += 1;
      } else if (c === "#" && word === null) {
        while (i < s.length && s[i] !== "\n") i += 1;
      } else if (arithmeticLength() > 0) {
        add("0");
        i += arithmeticLength();
      } else if (rest.startsWith("${") && /^[^\n]*\}/.test(s.slice(i))) {
        const end = s.indexOf("}", i) + 1; // ${x#'} や ${env:TEMP} の中の引用・かっこは見ない
        add(s.slice(i, end));
        i = end;
      } else if (rest === "<<<") {
        endWord();
        i += 3;
      } else if (!ps && rest.startsWith("<<")) {
        const m = s.slice(i).match(/^<<-?[ \t]*(?:'([^'\n]+)'|"([^"\n]+)"|\\?([\w.-]+))/);
        endWord();
        if (m) heredocs.push(m[1] ?? m[2] ?? m[3]);
        i += m ? m[0].length : 2;
      } else if (c === "\n") {
        endCommand("\n");
        i += 1;
        while (heredocs.length > 0) {
          const end = heredocs.shift();
          while (i < s.length) {
            const eol = s.indexOf("\n", i);
            const line = s.slice(i, eol < 0 ? s.length : eol);
            i = eol < 0 ? s.length : eol + 1;
            if (line.trim() === end) break;
          }
        }
      } else if (rest.startsWith("&&") || rest.startsWith("||")) {
        endCommand(rest.slice(0, 2));
        i += 2;
      } else if (c === ">" || (c === "&" && s[i + 1] === ">")) {
        // 出力先の変更（2>&1・&> など）の & は、つなぎではない
        if (c === ">" && /^\d$/.test(word ?? "")) word = null;
        endWord();
        i += 1;
        while (s[i] === ">" || s[i] === "&" || (s[i] === "|" && s[i - 1] === ">")) i += 1;
        target = true;
      } else if (ps && c === "&" && words.length === 0 && word === null) {
        i += 1; // PowerShell の呼び出し（& 命令）
      } else if (c === ";" || c === "|" || c === "&") {
        endCommand(c);
        i += 1;
      } else if (ps && (c === "{" || c === "}")) {
        endCommand(";"); // try { … } finally { … } は、前の結果によらずに進む
        i += 1;
      } else if (c === "(") {
        depth += 1;
        endCommand(null);
        i += 1;
      } else if (c === ")") {
        if (inner && depth === 0) {
          endCommand(null);
          return { list, next: i + 1 };
        }
        depth -= 1;
        endCommand(null);
        i += 1;
      } else if (/\s/.test(c)) {
        endWord();
        i += 1;
      } else {
        add(c);
        i += 1;
      }
    }
    endCommand(null);
    return { list, next: i };
  };
  const { list } = scan(0, false);
  return { list, nested };
};

const KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{", "}", "command", "exec"]);
// 前に付けて、ほかの命令を動かすもの（値を取る指定）
const WRAPPERS = new Map([
  ["time", []],
  ["nohup", []],
  ["sudo", ["-u"]],
  ["env", ["-u"]],
  ["timeout", ["-k", "-s", "--kill-after", "--signal"]],
]);

/** 指定（-x・--xx。値を取るものは値も）を飛ばした残り */
const skipOptions = (words, withValue) => {
  let i = 0;
  while ((words[i] ?? "").startsWith("-")) i += withValue.includes(words[i]) ? 2 : 1;
  return words.slice(i);
};

/** 先頭の環境の指定（A=1）・シェルの語・PowerShell の代入・timeout などを除いた語の並び */
const bare = (words) => {
  let w = words;
  for (;;) {
    if (KEYWORDS.has(w[0]) || /^[A-Za-z_]\w*=/.test(w[0] ?? "")) w = w.slice(1);
    else if (/^\$[\w:]+$/.test(w[0] ?? "") && w[1] === "=") w = w.slice(2);
    else if (WRAPPERS.has(w[0])) {
      const name = w[0];
      w = skipOptions(w.slice(1), WRAPPERS.get(name));
      if (name === "timeout") w = w.slice(1);
    } else return w;
  }
};

const nameOf = (word) =>
  String(word ?? "")
    .replace(/\\/g, "/")
    .split("/")
    .pop()
    .toLowerCase()
    .replace(/\.(exe|cmd)$/, "");

/** git の命令なら、サブコマンドから後ろの語。違えば null */
const gitArgs = (words) => {
  const w = bare(words);
  return nameOf(w[0]) === "git" ? skipOptions(w.slice(1), ["-C", "-c", "--git-dir", "--work-tree"]) : null;
};

const UV_VALUES = ["--with", "--group", "--extra", "--directory", "--project", "--env-file", "--package", "--from", "-p", "--python"];
const NPM_VALUES = ["--prefix", "-C", "-w", "--workspace"];

const isCheck = (words) => {
  let w = bare(words);
  if (w[0] === "uv") {
    w = skipOptions(w.slice(1), UV_VALUES);
    if (w[0] === "run") w = skipOptions(w.slice(1), UV_VALUES);
  } else if (w[0] === "uvx") w = skipOptions(w.slice(1), UV_VALUES);
  else if (w[0] === "npx") w = skipOptions(w.slice(1), ["-p", "--package", "--prefix"]);
  if (/^python[\d.]*$/.test(nameOf(w[0])) && w.includes("-m")) w = w.slice(w.indexOf("-m") + 1);
  const name = nameOf(w[0]);
  if (["pytest", "vitest", "eslint", "tsc"].includes(name)) return true;
  if (name === "ruff") return w[1] === "check" || (w[1] === "format" && w.includes("--check"));
  if (name === "prettier") return w.includes("--check") || w.includes("-c");
  if (name === "node") return w.includes("--test");
  if (name === "terraform") {
    const sub = skipOptions(w.slice(1), []);
    return sub[0] === "validate" || (sub[0] === "fmt" && sub.includes("-check"));
  }
  if (name === "npm") {
    const sub = skipOptions(w.slice(1), NPM_VALUES);
    if (sub[0] === "test" || sub[0] === "t") return true;
    return /^run(-script)?$/.test(sub[0] ?? "") && /^(test|lint|build)\b/.test(skipOptions(sub.slice(1), NPM_VALUES)[0] ?? "");
  }
  return false;
};

const CD = /^(?:cd|chdir|pushd|set-location|push-location|sl)$/i;

/** 「&&」だけでつないであるか（&& のあとの改行は、コマンドの続き） */
const isAnd = (ops) => ops.length === 0 || (ops[0] === "&&" && ops.slice(1).every((o) => o === "\n"));

// . と .. の組、* だけ、:/（リポジトリの根）。docs/*.md や ../a.py は名前の指定とみなす
const EVERYTHING = /^(?:(?:\.{1,2}[/\\])*(?:\.{0,2}|\*+)|:\/?\.?)$/;

const addsEverything = (args) => {
  let files = false;
  for (const a of args) {
    if (!files && a === "--") files = true;
    else if (!files && (a === "--all" || /^-[a-zA-Z]*A[a-zA-Z]*$/.test(a))) return true;
    else if (a !== "" && EVERYTHING.test(a)) return true;
  }
  return false;
};

/** 止める理由（文字列。複数なら全部）か、止めないなら null */
export const findCommitRisk = (command, tool, { subagent = false } = {}) => {
  if (typeof command !== "string") return null;
  const { list, nested } = splitCommands(command, tool);
  const git = list.map((c) => gitArgs(c.words));
  const all = [...list, ...nested];
  const allGit = all.map((c) => gitArgs(c.words));
  const reasons = [];

  const commit = git.findLastIndex((a) => a?.[0] === "commit");
  const check = list.findIndex((c) => isCheck(c.words));
  const broken = check >= 0 && check < commit && !list.slice(check + 1, commit + 1).every((c) => isAnd(c.ops));
  // 引用の中の $(検査) の結果は、外の命令（echo など）の結果に隠れる
  if (broken || (commit >= 0 && nested.some((c) => isCheck(c.words)))) {
    reasons.push(
      "検査と git commit の間に「&&」でないつなぎ（; 改行 | || &）がある。検査が落ちてもコミットされるので、検査からコミットまでを全部「&&」でつなぐ（出力はパイプにせず、ファイルに書いて読む）",
    );
  }
  if (allGit.some((a) => (a?.[0] === "add" || a?.[0] === "stage") && addsEverything(a.slice(1)))) {
    reasons.push("git add -A・--all・. を使っている。git status を見て、ファイルを名前で指定する");
  }
  if (!subagent && allGit.some((a) => a !== null) && all.some((c) => CD.test(bare(c.words)[0] ?? ""))) {
    reasons.push("cd と git を1つのコマンドに書いている（許可の確認が出る）。先に cd だけを呼び、次の呼び出しで git を流す（git -C は使わない）");
  }
  return reasons.length === 0 ? null : reasons.join("\n- ");
};

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};

const main = async () => {
  const input = JSON.parse((await readStdin()) || "{}");
  if (!["Bash", "PowerShell"].includes(input.tool_name)) return;
  const reason = findCommitRisk(input.tool_input?.command, input.tool_name, {
    subagent: typeof input.agent_id === "string", // サブエージェントの入力にだけある欄
  });
  if (reason === null) return;
  process.stderr.write(`止めました（CLAUDE.md「コミットの決まり」）：\n- ${reason}\n`);
  process.exit(BLOCK);
};

// テストから import したときは動かさない（ほかの Hook と同じ書き方）
if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("guard-commit.mjs")) {
  main().catch((error) => {
    // 読めないときは通す（コマンドを Hook の故障で止めない）
    console.error(`guard-commit を実行できませんでした（通します）：${error.message}`);
  });
}
