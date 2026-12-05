// PreToolUse の Hook：秘密情報へのアクセスと、秘密情報の書き込みを、ツールの実行前に止める。
// 1) パス：.env・鍵・~/.ssh・~/.aws・secrets/ を読む・書く・コマンドで触る操作を止める
// 2) 内容：Write/Edit で書き込む文字列に、APIキーやトークンらしい文字列があれば止める
// 文字列での判定は完全ではない（変数で組み立てたパスは見抜けない）。permissions の deny と併用する。
// kids-play（2026年10月）・nori-adventure（2026年11月）の Hook をもとにしている。
// このプロジェクトで足したもの：Terraform の状態ファイル（*.tfstate）と変数のファイル（*.tfvars）。
import { homedir } from "node:os";
import path from "node:path";

// 終了コード2で終わると、Claude Code はツールの実行を止め、標準エラーの文を Claude に渡す
const BLOCK = 2;

const toSlash = (text) => text.replace(/\\/g, "/");

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};

// 守る対象のパスなら理由を返し、そうでなければ null を返す
export const findPathReason = (pathLike, cwd, root) => {
  const expanded = toSlash(pathLike).replace(/^~(?=\/|$)/, toSlash(homedir()));
  // Windows はファイル名の大文字と小文字を区別しないので、小文字にそろえて比べる
  const absolute = toSlash(path.resolve(cwd, expanded)).toLowerCase();
  const segments = absolute.split("/");
  const base = segments.at(-1) ?? "";

  // env.example（先頭ドットなし）は設定の見本なので通す
  if (base === ".env" || base.startsWith(".env.")) return "環境変数のファイル（.env）";
  if (/\.(pem|key|p12|pfx)$/.test(base)) return "鍵のファイル";
  // Terraform の状態ファイルには、RDS のパスワードなどが平文で入る。tfvars には変数の値（秘密を含みうる）が入る
  if (/\.tfstate(\.backup)?$/.test(base) || base.endsWith(".tfvars") || base.endsWith(".tfvars.json"))
    return "Terraform の状態・変数のファイル";
  if (/^id_(rsa|ed25519)/.test(base)) return "SSHの鍵";
  if (segments.includes(".ssh") || segments.includes(".aws")) return "SSH・AWSの認証情報";

  const relative = toSlash(path.relative(root, path.resolve(cwd, expanded))).toLowerCase();
  if (/^secrets(\/|$)/.test(relative)) return "秘密情報のフォルダ";
  return null;
};

// --- SC3-72：infra をまとめて写す・固めるコマンド ---
// 2026-12-03 に `cp -r infra tmp/…` で terraform.tfstate（RDS のパスワードが平文で入る）が写った。
// tfstate の名前がコマンドに出ないので、上の findPathReason では止まらない。
// 写す元が infra の下で、フォルダ・* だけのワイルドカード・.terraform の中なら止める。
// 名前・拡張子で選んで写す（main.tf、*.tf）のは通す。
// 限界：変数で組み立てたパス、cd で infra に入ってから「.」を写す、などは見抜けない。

// 写すコマンド（最後の引数が写す先）と、固めるコマンド（引数はどれも写す元になりうる）
const COPY_VERBS = new Set(["cp", "copy-item", "copy", "cpi", "xcopy", "rsync", "scp"]);
const ARCHIVE_VERBS = new Set(["tar", "zip", "7z", "compress-archive"]);

// PowerShell の引数は、ほかと区別できる長さまで省略できる（-Destin・-LiteralP）。
// 省略の最短は、同じ頭の引数（-Debug・-PassThru・-Force）と区別できる長さにする
const PS_VERBS = new Set(["copy-item", "copy", "cpi", "compress-archive"]);
const psMatches = (name, full, min) => name.length >= min && full.startsWith(name);
const isPsSource = (name) =>
  psMatches(name, "-path", 4) || psMatches(name, "-literalpath", 3) || name === "-lp" || name === "-pspath";
const isPsDest = (name) => psMatches(name, "-destinationpath", 4);
const isPsValue = (name) =>
  ["-include", "-exclude", "-filter", "-credential", "-fromsession", "-tosession"].some((f) =>
    psMatches(name, f, 4),
  );
// 写す先を指す引数の名前（PowerShell 以外）
const DEST_FLAGS = new Set(["-t", "--target-directory"]);
// 値を取るが、写す元でも写す先でもない引数
// （cp -f・-s・-x は値を取らないので入れない。入れると次の引数を読み飛ばし、写す元を見逃す）
const VALUE_FLAGS = new Set(["--suffix"]);
// robocopy で、次の「/」の引数まで値が続く、除く名前の引数
const ROBOCOPY_LIST_FLAGS = new Set(["/xf", "/xd"]);

const stripQuotes = (token) => token.replace(/^["'`]+|["'`]+$/g, "");

// 写す元に infra が入る親のフォルダ（リポジトリの根、.claude、作業場所の置き場・作業場所）か
// レビュー1回目：`cp -r . tmp/x`・`tar -czf x.tgz .`・`cp -r .claude/worktrees/SC3-19 tmp/x` が通った
const containsInfra = (absolute, root) => {
  const rel = toSlash(path.relative(root, absolute)).toLowerCase();
  if (rel === "" || rel === ".claude" || /^\.claude\/worktrees(\/[^/]+)?$/.test(rel)) return true;
  // 根より上（作業場所から見た元のリポジトリ、..）
  return rel.split("/").every((s) => s === "..");
};

// infra の下の、まとめて写すと危ない元か
const riskySource = (arg, cwd, root) => {
  const expanded = toSlash(arg).replace(/^~(?=\/|$)/, toSlash(homedir()));
  const absolute = path.resolve(cwd, expanded);
  const base0 = toSlash(absolute).split("/").at(-1) ?? "";
  // ワイルドカードで名前を選んでいない（* など）なら、そのフォルダを写すのと同じ
  const globParent = /[*?[]/.test(base0) && !/\.[a-z0-9_-]+$/i.test(base0) ? path.dirname(absolute) : null;
  if (containsInfra(absolute, root) || (globParent !== null && containsInfra(globParent, root))) return true;
  const segments = toSlash(absolute).toLowerCase().split("/");
  // tests/infra は Hook のテストなどの置き場で、状態ファイルはない（レビュー1回目）
  const at = segments.findIndex((s, k) => s === "infra" && segments[k - 1] !== "tests");
  if (at === -1) return false;
  const below = segments.slice(at + 1);
  if (below.some((s) => s === ".terraform" || s.startsWith("terraform.tfstate"))) return true;
  const base = segments.at(-1) ?? "";
  const ext = /\.([a-z0-9_-]+)$/.exec(base)?.[1];
  // 拡張子がない＝フォルダ（infra 自体を含む）。*.* や * も拡張子で選んでいない
  if (ext === undefined) return true;
  return ext.startsWith("tfstate") || ext === "backup";
};

const isFlag = (token, verb) =>
  token.startsWith("-") || ((verb === "xcopy" || verb === "robocopy") && /^\/[a-z]+(:\S*)?$/i.test(token));

// 1つのコマンド（; や && で区切った1つ）から、写す元の引数を取り出す
const copySources = (tokens) => {
  let i = 0;
  while (i < tokens.length && (/^\w+=/.test(tokens[i]) || tokens[i] === "sudo")) i++;
  // C:\Windows\System32\robocopy.exe のように Windows のパスで書いたコマンド名も読む（レビュー1回目）
  const verb = toSlash(tokens[i] ?? "").replace(/^.*\//, "").replace(/\.exe$/i, "").toLowerCase();
  const isCopy = COPY_VERBS.has(verb);
  const isPs = PS_VERBS.has(verb);
  if (!isCopy && !ARCHIVE_VERBS.has(verb) && verb !== "robocopy") return [];
  // tar の展開（-x・--extract）では、-C は戻す先になる
  const tarExtract = verb === "tar" && tokens.some((t) => /^-[a-zA-Z]*x/.test(t) || t === "--extract");

  const sources = [];
  const positional = [];
  let destByFlag = false;
  let robocopyList = false;
  for (let j = i + 1; j < tokens.length; j++) {
    const token = tokens[j];
    if (!isFlag(token, verb)) {
      // robocopy /XF a b /XD c：除く名前は、写す元の選び方ではない（レビュー1回目）
      if (!robocopyList) positional.push(token);
      continue;
    }
    robocopyList = verb === "robocopy" && ROBOCOPY_LIST_FLAGS.has(token.toLowerCase());
    // -Path:infra（PowerShell のコロン）・--target-directory=x（等号）（レビュー1回目）
    const sep = isPs ? /[=:]/ : /=/;
    const at = token.search(sep);
    const name = (at === -1 ? token : token.slice(0, at)).toLowerCase();
    const inline = at === -1 ? undefined : token.slice(at + 1);
    const takeValue = () => (inline !== undefined ? inline : tokens[++j]);
    if (isPs ? isPsDest(name) : DEST_FLAGS.has(name) || (verb === "cp" && /^-[a-z]*t[a-z]*$/.test(token))) {
      // cp -rt 先 元：t を含む短い引数のまとまりも、次の引数が写す先（レビュー1回目）
      destByFlag = true;
      takeValue();
    } else if (isPs && isPsSource(name)) {
      const value = takeValue();
      if (value !== undefined) sources.push(value);
    } else if (verb === "tar" && token === "-C") {
      // tar -C 元のフォルダ：固めるときは、そのフォルダの中を写す元とみなす
      const value = takeValue();
      if (value !== undefined && !tarExtract) sources.push(value);
    } else if ((isPs && isPsValue(name)) || VALUE_FLAGS.has(name) || (verb === "tar" && /^-[a-z]*f$/.test(name))) {
      // tar -czf の f は、次の引数が固めたファイルの名前
      takeValue();
    }
  }

  if (verb === "robocopy") {
    // robocopy 元 先 [ファイルの名前…]：名前で選んでいれば、その名前を調べる
    const [source, , ...patterns] = positional;
    if (source === undefined) return sources;
    if (patterns.length === 0) return [...sources, source];
    return [...sources, ...patterns.map((p) => `${source}/${p}`)];
  }
  if (verb === "zip") return [...sources, ...positional.slice(1)];
  if (isCopy && !destByFlag) return [...sources, ...positional.slice(0, -1)];
  return [...sources, ...positional];
};

export const findCopyReason = (command, cwd, root = cwd) => {
  for (const part of String(command).split(/&&|\|\||[;|&\n]/)) {
    const tokens = part.trim().split(/\s+/).filter(Boolean).map(stripQuotes);
    // PowerShell の「a,b」は2つの元（レビュー1回目）
    for (const source of copySources(tokens).flatMap((s) => s.split(","))) {
      if (source !== "" && riskySource(source, cwd, root))
        return `infra の下のフォルダ・.terraform・* をまとめて写す・固める（terraform.tfstate が一緒に写る。対象：${source}）。写すなら、ファイルを名前か拡張子（*.tf）で選んでください`;
    }
  }
  return null;
};

// 書き込む内容に含まれる、秘密情報らしい文字列のパターン
const SECRET_PATTERNS = [
  [/AKIA[0-9A-Z]{16}/, "AWS のアクセスキー"],
  [/\bgh[pousr]_[A-Za-z0-9]{36,}\b/, "GitHub のトークン"],
  [/\bgithub_pat_[A-Za-z0-9_]{40,}\b/, "GitHub のトークン"],
  [/\bsk-ant-[A-Za-z0-9_-]{20,}/, "Anthropic の APIキー"],
  [/\bsk-[A-Za-z0-9]{32,}\b/, "APIキー"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/, "Google の APIキー"],
  [/\bxox[baprs]-[A-Za-z0-9-]{10,}/, "Slack のトークン"],
  [/\bATATT[A-Za-z0-9_=-]{20,}/, "Atlassian の APIトークン"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "秘密鍵"],
];

export const findSecretInText = (text) => {
  for (const [pattern, label] of SECRET_PATTERNS) {
    if (pattern.test(text)) return label;
  }
  return null;
};

// ツールごとに、パスとして調べる文字列を取り出す
const collectPathCandidates = (toolName, toolInput) => {
  if (toolName === "Bash" || toolName === "PowerShell") {
    // 引用符や区切り記号で分け、1語ずつパスとして調べる
    return String(toolInput.command ?? "").split(/[\s"'`;|&()<>=,]+/);
  }
  // Grep の pattern は探す文字列なので調べない（「.env」という語を文書から探すのは問題ない）
  const keys = toolName === "Grep" ? ["path", "glob"] : ["file_path", "path", "pattern"];
  return keys.map((key) => toolInput[key]).filter((value) => typeof value === "string");
};

const collectWrittenText = (toolName, toolInput) => {
  if (toolName === "Write") return [toolInput.content];
  if (toolName === "Edit") return [toolInput.new_string];
  if (toolName === "MultiEdit") return (toolInput.edits ?? []).map((edit) => edit.new_string);
  if (toolName === "Bash" || toolName === "PowerShell") return [toolInput.command];
  return [];
};

const main = async () => {
  const input = JSON.parse(await readStdin());
  const cwd = input.cwd ?? process.cwd();
  const root = process.env.CLAUDE_PROJECT_DIR ?? cwd;
  const toolName = input.tool_name;
  const toolInput = input.tool_input ?? {};

  for (const candidate of collectPathCandidates(toolName, toolInput)) {
    if (candidate === "") continue;
    const reason = findPathReason(candidate, cwd, root);
    if (reason !== null) {
      console.error(
        `ブロックしました：${reason}には、Claudeからアクセスしない決まりです（対象：${candidate}）`,
      );
      process.exit(BLOCK);
    }
  }

  if (toolName === "Bash" || toolName === "PowerShell") {
    const reason = findCopyReason(toolInput.command ?? "", cwd, root);
    if (reason !== null) {
      console.error(`ブロックしました：${reason}`);
      process.exit(BLOCK);
    }
  }

  for (const text of collectWrittenText(toolName, toolInput)) {
    if (typeof text !== "string") continue;
    const label = findSecretInText(text);
    if (label !== null) {
      console.error(
        `ブロックしました：${label}らしい文字列が含まれています。秘密情報はファイルやコマンドに書かない決まりです。` +
          "本物なら、すぐに作り直す（ローテーション）ようオーナーに知らせてください。",
      );
      process.exit(BLOCK);
    }
  }
};

// テストから import されたときは実行しない
if (process.argv[1] && toSlash(process.argv[1]).endsWith("protect-secrets.mjs")) {
  main().catch((error) => {
    // 入力を読めないときは、安全側に倒して止める（fail-safe）
    console.error(`protect-secrets の実行に失敗したため、止めました：${error.message}`);
    process.exit(BLOCK);
  });
}
