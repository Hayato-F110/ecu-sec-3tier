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
const WINDOWS_PROGRAMS = new Set(["uv", "uvx", "python", "python3", "py", "node", "npm", "npx", "pytest", "terraform", "docker", "gh", "ruff"]);
const DRIVE_PATH = /(?:^|=)\/[A-Za-z]\//;

/** Windows のプログラムに /c/… の場所を渡すなら、その引数。そうでなければ null */
export const findDrivePathRisk = (command) => {
  if (typeof command !== "string") return null;
  for (const part of command.split(/&&|\|\||[;|\n]/)) {
    // 前の環境変数の指定（X=1）を飛ばして、最初の語を見る
    const words = part.trim().split(/\s+/).filter((w) => w !== "");
    while (words.length > 0 && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[0])) words.shift();
    const program = (words[0] ?? "").replace(/\.exe$/i, "").toLowerCase();
    if (!WINDOWS_PROGRAMS.has(program)) continue;
    const arg = words.slice(1).find((w) => DRIVE_PATH.test(w.replace(/^["']/, "")));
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
