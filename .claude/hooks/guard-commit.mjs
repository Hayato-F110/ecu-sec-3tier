// PreToolUse の Hook（Bash・PowerShell）：次の3つを止める（終了コード 2）。
// 1. 検査（pytest・npm test・lint・build・ruff・node --test など）と git commit を、「&&」以外でつないだコマンド
//    理由：2026-11-29、検査とコミットを「;」でつなぎ、落ちたままコミットした（789c22d）
// 2. git add -A・--all・.（ファイルを名前で指定する）
//    理由：2026-11-30、決まりを守らずに git add -A でコミットした（7071d09）
// 3. cd（Set-Location など）と git を1つのコマンドに書くこと
//    理由：別のフォルダへの cd と git を1つに書くと許可の確認が出る（https://code.claude.com/docs/en/permissions ）。
//          会話の記録で、シェル 1,554 回のうち 233 回がこの形だった
// SC3-64（2026-11-30 にオーナーが決めた）。入力の形は https://code.claude.com/docs/en/hooks で確かめた
// （Bash も PowerShell も tool_input.command）。
// 守れないこと：検査を別のコマンドで流し、落ちた結果を見ずにコミットした場合（529ea9c の形）。bash -c "…"・eval の中と、
// 変数・関数・別名を通した呼び出し。check; [ $? -eq 0 ] && git commit のような、結果を自分で見る形も止める（「&&」に書き直せる）。

const BLOCK = 2;

/**
 * コマンドを、命令の並び [{ words, ops }] に分ける。ops は、前の命令との間のつなぎ（かっこは含めない）。
 * 引用の中・heredoc・ヒアストリング・注釈は、つなぎや命令とみなさない。
 */
export const splitCommands = (command, tool) => {
  const s = String(command).replace(/\r\n/g, "\n");
  const ps = tool === "PowerShell";
  const esc = ps ? "`" : "\\";
  const list = [];
  const heredocs = []; // 次の改行のあとに本文が始まる heredoc の終わりの語
  let ops = [];
  let words = [];
  let word = null;
  const endWord = () => {
    if (word !== null) words.push(word);
    word = null;
  };
  const endCommand = (op) => {
    endWord();
    if (words.length > 0) {
      list.push({ words, ops });
      words = [];
      ops = [];
    }
    if (op) ops.push(op);
  };
  let i = 0;
  while (i < s.length) {
    const rest = s.slice(i, i + 3);
    const c = s[i];
    if (ps && /^@['"]\n/.test(rest)) {
      const end = s.indexOf(`\n${rest[1]}@`, i + 2);
      word = word ?? "";
      i = end < 0 ? s.length : end + 3;
    } else if (c === esc) {
      if (s[i + 1] !== "\n") word = (word ?? "") + (s[i + 1] ?? "");
      i += 2;
    } else if (c === "'" || c === '"') {
      word = word ?? "";
      i += 1;
      while (i < s.length && s[i] !== c) {
        if (c === '"' && s[i] === esc) i += 1;
        word += s[i] ?? "";
        i += 1;
      }
      i += 1;
    } else if (c === "#" && word === null) {
      while (i < s.length && s[i] !== "\n") i += 1;
    } else if (!ps && rest.startsWith("<<") && rest !== "<<<") {
      const m = s.slice(i).match(/^<<-?\s*(['"]?)([\w.-]+)\1/);
      endWord();
      if (m) heredocs.push(m[2]);
      i += m ? m[0].length : 2;
    } else if (rest === "<<<") {
      endWord();
      i += 3;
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
      while (s[i] === ">" || s[i] === "&") i += 1;
    } else if (c === ";" || c === "|" || c === "&") {
      endCommand(c);
      i += c === "|" && s[i + 1] === "&" ? 2 : 1;
    } else if (c === "(" || c === ")") {
      endCommand(null);
      i += 1;
    } else if (/\s/.test(c)) {
      endWord();
      i += 1;
    } else {
      word = (word ?? "") + c;
      i += 1;
    }
  }
  endCommand(null);
  return list;
};

const KEYWORDS = new Set(["if", "then", "else", "elif", "do", "while", "until", "!", "{", "}", "time", "command"]);

/** 先頭の環境の指定（A=1）・シェルの語・timeout 60 を除いた語の並び */
const bare = (words) => {
  let i = 0;
  while (i < words.length) {
    if (KEYWORDS.has(words[i]) || /^[A-Za-z_]\w*=/.test(words[i])) i += 1;
    else if (words[i] === "timeout") {
      i += 1;
      while ((words[i] ?? "").startsWith("-")) i += 1;
      i += 1;
    } else break;
  }
  return words.slice(i);
};

/** 指定（-x・--xx。値を取るものは値も）を飛ばした残り */
const skipOptions = (words, withValue) => {
  let i = 0;
  while ((words[i] ?? "").startsWith("-")) i += withValue.has(words[i]) ? 2 : 1;
  return words.slice(i);
};

const nameOf = (word) =>
  String(word ?? "")
    .replace(/\\/g, "/")
    .split("/")
    .pop()
    .replace(/\.(exe|cmd)$/i, "");

/** git の命令なら、サブコマンドから後ろの語。違えば null */
const gitArgs = (words) => {
  const w = bare(words);
  return nameOf(w[0]).toLowerCase() === "git" ? skipOptions(w.slice(1), new Set(["-C", "-c", "--git-dir", "--work-tree"])) : null;
};

const isCheck = (words) => {
  let w = bare(words);
  if (w[0] === "uv" && w[1] === "run") w = skipOptions(w.slice(2), new Set(["--with", "--group", "--extra", "--directory", "--project"]));
  else if (w[0] === "npx") w = skipOptions(w.slice(1), new Set(["-p", "--package"]));
  if (/^python[\d.]*$/.test(nameOf(w[0])) && w[1] === "-m") w = w.slice(2);
  const name = nameOf(w[0]);
  if (["pytest", "vitest", "eslint", "tsc"].includes(name)) return true;
  if (name === "ruff") return w[1] === "check" || (w[1] === "format" && w.includes("--check"));
  if (name === "prettier") return w.includes("--check") || w.includes("-c");
  if (name === "node") return w.includes("--test");
  if (name === "npm") {
    const sub = skipOptions(w.slice(1), new Set(["--prefix", "-C", "-w", "--workspace"]));
    if (sub[0] === "test" || sub[0] === "t") return true;
    return (sub[0] === "run" || sub[0] === "run-script") && /^(test|lint|build)\b/.test(sub[1] ?? "");
  }
  return false;
};

const CD = /^(?:cd|chdir|pushd|set-location|push-location|sl)$/i;

/** 「&&」だけでつないであるか（&& のあとの改行は、コマンドの続き） */
const isAnd = (ops) => ops.length === 0 || (ops[0] === "&&" && ops.slice(1).every((o) => o === "\n"));

const addsEverything = (args) => {
  let files = false;
  for (const a of args) {
    if (!files && a === "--") files = true;
    else if (!files && (a === "--all" || /^-[a-zA-Z]*A[a-zA-Z]*$/.test(a))) return true;
    else if (a === "." || a === "./" || a === ".\\") return true;
  }
  return false;
};

/** 止める理由（文字列。複数なら全部）か、止めないなら null */
export const findCommitRisk = (command, tool) => {
  if (typeof command !== "string") return null;
  const list = splitCommands(command, tool);
  const git = list.map((c) => gitArgs(c.words));
  const reasons = [];

  const commit = git.findLastIndex((a) => a?.[0] === "commit");
  const check = list.findIndex((c) => isCheck(c.words));
  if (check >= 0 && check < commit && !list.slice(check + 1, commit + 1).every((c) => isAnd(c.ops))) {
    reasons.push(
      "検査と git commit の間に「&&」でないつなぎ（; 改行 | || &）がある。検査が落ちてもコミットされるので、検査からコミットまでを全部「&&」でつなぐ（出力はパイプにせず、ファイルに書いて読む）",
    );
  }
  if (git.some((a) => a?.[0] === "add" && addsEverything(a.slice(1)))) {
    reasons.push("git add -A・--all・. を使っている。git status を見て、ファイルを名前で指定する");
  }
  if (git.some((a) => a !== null) && list.some((c) => CD.test(bare(c.words)[0] ?? ""))) {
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
  const reason = findCommitRisk(input.tool_input?.command, input.tool_name);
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
