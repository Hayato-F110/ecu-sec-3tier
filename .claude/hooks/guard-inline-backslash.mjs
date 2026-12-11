// PreToolUse の Hook：シェルから渡すインラインのコード（python -c・python - <<EOF・node -e など）に、
// Windows のパス（C:\...）や正規表現（\s \d \w）のバックスラッシュがあれば、実行の前に止める。
// 理由：シェルとインタプリタの2段で解釈され、バックスラッシュが消えたり（11/7 に4回）、
//       Python の文字列で "\N" がエラーになったりする（11/10 に2回）。こうした書き換えは Edit の道具で行う。
// 止めたら、標準エラーの文が Claude に渡る（終了コード 2）。

const BLOCK = 2;

// インタプリタにコードを直接渡す書き方（ファイルを実行する書き方は対象外）
// コマンドの先頭（行頭・; && || | ( のあと）にある呼び出しだけを見る。コミットの文などの説明の中の言葉では止めない
const AT_COMMAND = String.raw`(?:^|[;&|(]\s*|\n\s*)`;
const INLINE_CODE = [
  new RegExp(AT_COMMAND + String.raw`python[0-9.]*(?:\.exe)?(?:\s+-[A-Za-z]+(?:\s+\w+)?)*\s+-c\s+["']`, "i"), // python -c "..."
  new RegExp(
    AT_COMMAND + String.raw`python[0-9.]*(?:\.exe)?(?:\s+-[A-Za-z]+(?:\s+\w+)?)*\s+-?\s*<<-?\s*['"]?\w+`,
    "i",
  ), // python - <<EOF
  new RegExp(AT_COMMAND + String.raw`node(?:\.exe)?\s+(?:-e|-p|--eval|--print)\s+["']`, "i"), // node -e "..."
];

// 危ないバックスラッシュ：ドライブのパス（C:\）、大文字が続くもの（\N \U など。Python ではエラーや別の意味）、
// 正規表現の \s \d \w \b（シェルを通ると消えることがある）
const RISKY_BACKSLASH = [
  [/[A-Za-z]:\\/, "Windows のパス（C:\\...）"],
  [/\\[A-Z]/, "大文字が続くバックスラッシュ（\\N・\\U など）"],
  [/\\[sdwb](?![a-z])/, "正規表現のバックスラッシュ（\\s・\\d・\\w・\\b）"],
];

/** 止める理由（文字列）か、止めないなら null */
export const findInlineBackslashRisk = (command) => {
  if (typeof command !== "string") return null;
  if (!INLINE_CODE.some((pattern) => pattern.test(command))) return null;
  for (const [pattern, label] of RISKY_BACKSLASH) {
    if (pattern.test(command)) return label;
  }
  return null;
};

// SC3-75（2026-12-10 にオーナーが承認）：Windows のプログラムに Git Bash の /c/ で始まる場所を渡すと、Git Bash が読み替えない
// とき（スクリプトの中・MSYS_NO_PATHCONV・ほかの文字とくっついた引数）に「今のドライブの直下の c フォルダ」と読まれ、
// プロジェクトの外にフォルダを作る（2026-12-02 に C:\c を作った）。C:/… の書き方と相対の場所は通す。
// Git Bash の中だけで使うコマンド（cd・ls・cat など）は見ない
const WINDOWS_PROGRAMS = new Set([
  "uv", "uvx", "py", "node", "npm", "npx", "pnpm", "pytest", "terraform", "docker", "gh", "ruff", "pip", "pip3", "alembic", "vitest",
]); // prettier-ignore
// 版つきの python（python3.12 など）も。上の findInlineBackslashRisk と同じ見分け方
const isWindowsProgram = (name) => WINDOWS_PROGRAMS.has(name) || /^python[0-9.]*$/.test(name);
// 前に付けて別のプログラムを動かす命令・制御の語（これらを飛ばして、本当のプログラムを見る）
const PREFIX_WORDS = new Set(["time", "env", "nohup", "exec", "xargs", "command", "winpty", "!", "{", "}", "then", "do", "else", "elif", "if", "while", "until"]);
// 語の頭か、= や「2文字以上の名前:」のすぐあとの /c/（--junitxml=/c/…・--cov-report=xml:/c/…）。
// C:/x/… の「C:」のあと（ドライブ名は1文字）は見ない
const DRIVE_PATH = /(?:^|=|[A-Za-z0-9_-]{2,}:)\/[A-Za-z]\//;

/** 行の index の位置が、引用符の中か */
const insideQuotes = (line, index) => {
  let quote = null;
  for (let i = 0; i < index; i += 1) {
    const ch = line[i];
    if (quote === null && ch === "\\") i += 1;
    else if (quote === '"' && ch === "\\") i += 1;
    else if (quote === null && (ch === "'" || ch === '"')) quote = ch;
    else if (ch === quote) quote = null;
  }
  return quote !== null;
};

/**
 * ヒアドキュメントの中身（<<EOF の次の行から EOF の行まで）を除く。中身はコマンドではなく文。
 * <<<（文字列を渡す書き方）と、引用符の中の << は見ない。終わりの行がなければ何も除かない
 * （隠したままにすると、あとのコマンドを見逃すため）
 */
const dropHeredocs = (command) => {
  const out = [];
  let end = null;
  for (const line of command.split("\n")) {
    if (end !== null) {
      if (line.trim() === end) end = null;
      continue;
    }
    out.push(line);
    for (const m of line.matchAll(/(?<!<)<<(?!<)-?\s*\\?(['"]?)([A-Za-z_][A-Za-z0-9_]*)\1/g)) {
      if (!insideQuotes(line, m.index)) {
        end = m[2];
        break;
      }
    }
  }
  return end === null ? out.join("\n") : command;
};

/**
 * Bash のコマンドを、コマンドごとの語の並びに分ける。引用符の中の区切り（; | & 改行）は区切りにしない。
 * 引用符は外して語の中身にする（--junitxml="/c/…" は --junitxml=/c/… の1語）。
 * つなぎ先のファイル（> < のあと）は Git Bash が開くので、語に入れない
 */
const splitCommands = (command) => {
  const commands = [];
  let words = [];
  let word = "";
  let inWord = false;
  let quote = null;
  let redirect = false;
  const endWord = () => {
    if (inWord && !redirect) words.push(word);
    if (inWord) redirect = false;
    word = "";
    inWord = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length > 0) commands.push(words);
    words = [];
  };
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote !== null) {
      if (ch === quote) quote = null;
      else if (ch === "\\" && quote === '"' && i + 1 < command.length) {
        i += 1;
        if (command[i] !== "\n") word += command[i]; // \ と改行の組は bash が消す
      } else word += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      inWord = true;
    } else if (ch === "\\" && command[i + 1] === "\n") {
      i += 1; // 行の終わりの \：次の行へ続ける（語は区切らない）
    } else if (ch === "\\" && i + 1 < command.length) {
      word += command[(i += 1)];
      inWord = true;
    } else if (ch === "#" && !inWord) {
      // 語の頭の # から行の終わりまでは書き込み（中の引用符は数えない）
      while (i + 1 < command.length && command[i + 1] !== "\n") i += 1;
    } else if (ch === ">" || ch === "<") {
      // 2> や &> の数字・& は、つなぎ先の印の一部
      if (inWord && /^(\d*|&)$/.test(word)) {
        word = "";
        inWord = false;
      } else endWord();
      while (command[i + 1] === ">" || command[i + 1] === "&") i += 1;
      redirect = true;
    } else if (ch === "&" && command[i + 1] === ">") {
      endWord();
      word = "&";
      inWord = true;
    } else if (/[;|&\n()]/.test(ch)) {
      endCommand();
    } else if (/\s/.test(ch)) {
      endWord();
    } else {
      word += ch;
      inWord = true;
    }
  }
  endCommand();
  return commands;
};

/** Windows のプログラムに /c/… の場所を渡すなら、その引数。そうでなければ null */
export const findDrivePathRisk = (command) => {
  if (typeof command !== "string") return null;
  for (const words of splitCommands(dropHeredocs(command))) {
    // 前の環境変数の指定（X=1）・前に付ける命令（time・env・timeout 300 など）を飛ばす
    while (words.length > 0) {
      const head = words[0];
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(head)) words.shift();
      else if (PREFIX_WORDS.has(head)) {
        // 前の命令の選択肢（env -i・time -p・xargs -n1）も飛ばす
        words.shift();
        while (words.length > 0 && words[0].startsWith("-")) words.shift();
      } else if (head === "timeout") {
        // timeout [-s 合図] [-k 時間] 時間 プログラム …
        words.shift();
        while (words.length > 0 && /^(-|\d)/.test(words[0])) {
          const option = words.shift();
          if (/^(-s|-k|--signal|--kill-after)$/.test(option)) words.shift();
        }
      } else break;
    }
    // 場所つきで呼んでも（"C:/…/terraform.exe"）、最後の名前で見る
    const program = (words[0] ?? "").split(/[\\/]/).pop().replace(/\.exe$/i, "").toLowerCase();
    if (!isWindowsProgram(program)) continue;
    const arg = words.slice(1).find((w) => DRIVE_PATH.test(w));
    if (arg !== undefined) return arg;
  }
  return null;
};

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};

const main = async () => {
  const input = JSON.parse((await readStdin()) || "{}");
  if (!["Bash", "PowerShell"].includes(input.tool_name)) return;
  // /c/… の書き方は Git Bash だけのもの（PowerShell では見ない）
  const drive = input.tool_name === "Bash" ? findDrivePathRisk(input.tool_input?.command) : null;
  if (drive !== null) {
    process.stderr.write(
      `止めました（SC3-75）：Windows のプログラムに Git Bash の /c/ の形の場所（${drive}）を渡しています。` +
        "読み替えられないと「今のドライブの直下の c フォルダ」と読まれ、プロジェクトの外にフォルダを作ります。" +
        "プロジェクトの中からの相対の場所（../tmp/… など）か、C:/… の形で書いてください。\n",
    );
    process.exit(BLOCK);
  }
  const reason = findInlineBackslashRisk(input.tool_input?.command);
  if (reason === null) return;
  process.stderr.write(
    `止めました：インラインのコード（python -c・python - <<・node -e）に ${reason} があります。` +
      "シェルとインタプリタの2段で解釈されて壊れます。ファイルの書き換えは Edit の道具で、" +
      "コードを動かすならスクリプトをファイル（tmp/ など）に書いてから実行してください。\n",
  );
  process.exit(BLOCK);
};

// テストから import したときは動かさない（protect-secrets.mjs と同じ書き方）
if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("guard-inline-backslash.mjs")) {
  main().catch((error) => {
    // 入力を読めないときは通す（この Hook は事故の防止で、秘密を守るものではないため）
    console.error(`guard-inline-backslash を実行できませんでした（通します）：${error.message}`);
  });
}
