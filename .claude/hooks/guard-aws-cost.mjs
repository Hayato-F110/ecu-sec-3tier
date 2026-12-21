// PreToolUse の Hook：計画書の第5章「費用ゼロのガードレール」と、第8章の設計判断（RDS を外に出さない・SSH を開けない）を、
// 書くだけでなく仕組みで守る。Terraform のファイル（.tf）に書き込む内容と、aws CLI のコマンドを見る。
//   - 止める（終了コード 2）：NAT Gateway、RDS のマルチ AZ、Secrets Manager（代わりに SSM Parameter Store の標準）、
//     ドメインの購入、RDS の外部公開、22 番ポート（SSH。代わりに Systems Manager）、Elastic IP
//   - オーナーに確認を出す（permissionDecision: "ask"）：micro・small 以外のインスタンスの大きさ。
//     terraform の apply・destroy・import など と aws の読むだけでない操作（置き場所つき・つないだ形・
//     変数・スクリプトのファイルの中も）
// 文字列での判定なので完全ではない（変数で組み立てた値は見抜けない）。terraform plan の確認と、/aws-session の手順で補う。
// 公式：https://code.claude.com/docs/en/hooks （PreToolUse の終了コード 2 と hookSpecificOutput.permissionDecision）

import { readFileSync } from "node:fs";
import path from "node:path";

const BLOCK = 2;

/** Terraform の内容で止めるもの：[正規表現, 理由] */
const TF_BLOCK = [
  [/resource\s+"aws_nat_gateway"/, "NAT Gateway（東京で月45ドル前後の見込み）。EC2 はパブリックサブネットに置き、セキュリティグループで ALB からだけ許す"],
  [/\bmulti_az\s*=\s*true\b/, "RDS のマルチ AZ（料金がほぼ2倍）。シングル AZ にする"],
  [/resource\s+"aws_secretsmanager_secret/, "Secrets Manager（有料）。代わりに SSM Parameter Store の標準（aws_ssm_parameter、type = \"SecureString\"）を使う"],
  [/resource\s+"aws_route53domains_(registered_)?domain"/, "ドメインの購入。HTTPS は CloudFront の標準ドメインで代用する"],
  [/\bpublicly_accessible\s*=\s*true\b/, "RDS の外部公開。RDS はプライベートサブネットに置き、EC2 のセキュリティグループからだけ許す"],
  [/\b(from_port|to_port)\s*=\s*22\b/, "22 番ポート（SSH）を開けている。EC2 への接続は Systems Manager を使う"],
  [/resource\s+"aws_eip"/, "Elastic IP（使っていない間も課金される）。ALB と CloudFront の名前で届くので要らない"],
];

/** aws CLI で止めるもの */
const CLI_BLOCK = [
  [/\baws\s+ec2\s+create-nat-gateway\b/, "NAT Gateway の作成"],
  [/\baws\s+ec2\s+allocate-address\b/, "Elastic IP の確保"],
  [/\baws\s+route53domains\s+register-domain\b/, "ドメインの購入"],
  [/\baws\s+secretsmanager\s+create-secret\b/, "Secrets Manager の作成（SSM Parameter Store の標準を使う）"],
  [/\baws\s+rds\b[^\n;&|]*--multi-az\b/, "RDS のマルチ AZ"],
];

// 大きさの指定（"db.t4g.micro"・"t3.small" など）。micro・small 以外は確認を出す
const SIZE = /\b(instance_class|instance_type)\s*=\s*"([^"]+)"/g;
const SMALL_SIZE = /\.(micro|small)$/;

/** Terraform の内容の判定。{ block: 理由[], ask: 理由[] } */
export const checkTerraform = (text) => {
  const result = { block: [], ask: [] };
  if (typeof text !== "string") return result;
  // コメントの行（# と //）は見ない
  const code = text
    .split("\n")
    .filter((line) => !/^\s*(#|\/\/)/.test(line))
    .join("\n");
  for (const [pattern, reason] of TF_BLOCK) if (pattern.test(code)) result.block.push(reason);
  for (const m of code.matchAll(SIZE)) {
    if (!SMALL_SIZE.test(m[2])) result.ask.push(`${m[1]} = "${m[2]}"（micro・small より大きい）`);
  }
  return result;
};

/** aws CLI の判定。止める理由の配列 */
export const checkCli = (command) => {
  if (typeof command !== "string") return [];
  return CLI_BLOCK.filter(([pattern]) => pattern.test(command)).map(([, reason]) => reason);
};

// ---- terraform・aws の変える操作は、呼び方によらず確認を出す ----
// settings の ask の決まり（Bash(terraform apply*) など）は、置き場所つき（'/c/…/terraform.exe' apply）・
// 変数（"$TF" destroy）・スクリプトのファイルの中の呼び出しには当たらない（公式：
// https://code.claude.com/docs/en/permissions 「What a Bash rule doesn't match」）。Hook が ask を返せば確認の画面が出る。
// 文字列で見るので完全ではない。迷ったら確認を出す（安全な側に倒す）。設計案と残るリスク：docs/test-plans/SC3-79.md

// 確認を出す terraform の操作（サブコマンド。state・workspace はその次の語も見る）
const TF_CHANGE = new Set(["apply", "destroy", "import", "taint", "untaint", "refresh"]);
const TF_STATE_CHANGE = new Set(["mv", "push", "replace-provider"]);
// settings で禁じている（deny）操作。置き場所つきで呼んでも止める
const TF_DENY = (words) => words[0] === "force-unlock" || (words[0] === "state" && words[1] === "rm");
const AWS_DENY = (service, op) =>
  (service === "iam" && /^(create-access-key|create-user|attach-user-policy|put-user-policy)$/.test(op)) ||
  service === "organizations" ||
  service === "account" ||
  service === "freetier";
const DENY_NOTE = "（settings で Claude に禁じている操作）";
// aws の読むだけの操作（これ以外は、作る・変える・動かす操作とみなして確認を出す）
const AWS_READ =
  /^(describe|get|list|wait|help|head|filter|search|lookup|validate|estimate|simulate|check|preview|batch-get|query|scan|select|view|show|verify|decode|generate-presigned)(-|$)/;
const S3_READ = new Set(["ls", "presign"]);
// 変数で呼ぶ・閉じない引用符のときに見る、変える操作の言葉
const AWS_CHANGE_WORD =
  /^(delete|terminate|create|put|modify|update|start|stop|reboot|restore|authorize|revoke|attach|detach|associate|disassociate|copy|run|send|invoke|register|deregister|import|request|allocate|release|enable|disable|tag|untag|set|add|remove|reset|replace|purchase|accept|cancel|deploy|publish|batch|change|promote|execute|upload|apply)(-|$)/;
const CHANGE_WORD = /^(apply|destroy|import|taint|untaint|refresh|push|force-unlock|rm|rb|sync|cp|mv|website|delete)$/;
// aws の全体の旗のうち、値を1つとるもの（= で書かないとき、次の語を値として飛ばす）
const AWS_VALUE_FLAGS = new Set([
  "--region",
  "--profile",
  "--output",
  "--endpoint-url",
  "--query",
  "--color",
  "--ca-bundle",
  "--cli-read-timeout",
  "--cli-connect-timeout",
  "--cli-binary-format",
  "--cli-input-json",
  "--cli-input-yaml",
]);
const SHELLS = new Set(["bash", "sh", "zsh", "dash", "ksh"]);
const POWERSHELLS = new Set(["pwsh", "powershell"]);
// 先頭に付いて、そのうしろのコマンドを動かすもの（シェルの決まった語）
const PREFIX_WORDS = new Set(["&", "!", "then", "do", "else", "elif", "command", "exec", "builtin", "{", "("]);
// 包む命令：旗とその値の並びが命令ごとに違うので、うしろの語に terraform・aws があれば、そこから見る
const WRAPPERS = new Set([
  "sudo",
  "xargs",
  "timeout",
  "nice",
  "nohup",
  "time",
  "watch",
  "env",
  "start-process",
  "saps",
  "start",
  "invoke-command",
  "icm",
  "measure-command",
  "start-job",
  "start-threadjob",
  "foreach-object",
  "%",
]);
const TARGETS = new Set(["terraform", "aws"]);
const CD = new Set(["cd", "set-location", "sl", "chdir", "pushd", "push-location"]);
const SCRIPT_EXT = /\.(sh|bash|ps1|cmd|bat)$/i;
const MAX_DEPTH = 3;
// 閉じない引用符があるときに見る並び：terraform（置き場所・旗つき）のうしろの変える操作、aws のうしろの変える操作
const OPEN_QUOTE_RISK =
  /terraform(\.exe)?['"]?(\s+-\S+)*\s+(apply|destroy|import|taint|untaint|refresh|force-unlock|state\s+(rm|mv|push))\b|\baws(\.exe)?['"]?(\s+-\S+)*\s+\S+\s+(delete|terminate|create|run-instances|put|modify|update|deploy|rm|rb|sync|cp|mv)\b/i;
// 値が分からない変数の印（$(…)・(…)・式の右辺など）
const UNKNOWN = Symbol("unknown");

/**
 * 引用符の外の &&・||・;・|・&・改行で分ける。引用符は行をまたがせない（閉じない引用符で、
 * あとの行が見えなくなるのを防ぐ）。escape が true なら、引用符の外の \ は次の1文字を打ち消す
 * （bash の書き方。PowerShell の C:\… では false の形でも見る）。
 * 戻り値：{ segments, open }（open は、行の終わりで閉じていない引用符があったか）
 */
const splitSegments = (src, escape) => {
  const segments = [];
  let current = "";
  let quote = null;
  let open = false;
  const cut = () => {
    segments.push(current);
    current = "";
  };
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (c === "\n" || c === "\r") {
      if (quote) open = true;
      quote = null;
      cut();
      continue;
    }
    if (quote) {
      if (c === quote) quote = null;
      current += c;
      continue;
    }
    if (escape && c === "\\" && i + 1 < src.length && src[i + 1] !== "\n" && src[i + 1] !== "\r") {
      current += c + src[i + 1];
      i += 1;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      current += c;
      continue;
    }
    // 引用符の外の # からは、行の終わりまでコメント（語の途中の # は除く）
    if (c === "#" && (current === "" || /\s$/.test(current))) {
      while (i + 1 < src.length && src[i + 1] !== "\n" && src[i + 1] !== "\r") i += 1;
      continue;
    }
    if (c === "&" && src[i + 1] === ">") {
      current += "&>";
      i += 1;
      continue;
    }
    if (c === ";" || c === "|" || c === "&") {
      if (src[i + 1] === c) i += 1; // && と ||
      cut();
      continue;
    }
    current += c;
  }
  cut();
  if (quote) open = true;
  return { segments: segments.map((s) => s.trim()).filter((s) => s !== ""), open };
};

/** 空白で語に分け、引用符を外す。引用符の外の出力の行き先（> < 2>）は、語の切れ目にする */
const tokenize = (segment, escape) => {
  const tokens = [];
  let current = "";
  let quote = null;
  let has = false;
  const push = () => {
    if (has || current !== "") tokens.push(current);
    current = "";
    has = false;
  };
  for (let i = 0; i < segment.length; i += 1) {
    const c = segment[i];
    if (quote) {
      if (c === quote) quote = null;
      else current += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      has = true;
      continue;
    }
    if (escape && c === "\\" && i + 1 < segment.length) {
      current += segment[i + 1];
      has = true;
      i += 1;
      continue;
    }
    if (/\s/.test(c) || c === ">" || c === "<") {
      push();
      continue;
    }
    current += c;
    has = true;
  }
  push();
  return tokens;
};

/** プログラムの名前：置き場所と .exe を外し、小文字にする */
const programName = (token) =>
  token
    .split(/[\\/]/)
    .pop()
    .toLowerCase()
    .replace(/\.exe$/, "");

const BASH_ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/;
const PS_VAR = /^\$(?:env:)?([A-Za-z_][A-Za-z0-9_]*)$/i;

/** 値が分からない形（$(…)・`…`・(…)）なら UNKNOWN */
const valueOf = (value) => (/\$\(|`|^\(/.test(value) ? UNKNOWN : value);

/** $NAME・${NAME}・$env:NAME を、同じ文の中の代入の値に置き換える（名前は大文字小文字を区別しない） */
const resolveVariable = (token, vars) => {
  const m = token.match(/^\$\{?(?:env:)?([A-Za-z_][A-Za-z0-9_]*)\}?$/i);
  if (!m) return token;
  const value = vars.get(m[1].toLowerCase());
  return typeof value === "string" ? value : token;
};

/** 先頭の ( { $( ` を外す（サブシェル・まとまり・コマンドの置き換え） */
const stripOpeners = (token) => token.replace(/^(\$\(|\(|\{|`)+/, "");

/** 文の中のコマンドの置き換え（$(…)・`…`）の中身 */
const substitutions = (text) => [
  ...[...text.matchAll(/\$\(([^()]*)\)/g)].map((m) => m[1]),
  ...[...text.matchAll(/`([^`\n]*)`/g)].map((m) => m[1]),
];

const isAbsolute = (p) => /^([A-Za-z]:|[\\/])/.test(p);
const joinDir = (dir, p) => (dir === "" || isAbsolute(p) ? p : path.posix.join(dir.replace(/\\/g, "/"), p.replace(/\\/g, "/")));

/**
 * 1つの部分の判定。{ deny: 理由[], ask: 理由[] }。
 * ctx：{ vars（代入）, dir（同じ文の cd の行き先。分からなければ null）, read, depth }
 */
const checkSegment = (rawTokens, ctx) => {
  const none = { deny: [], ask: [] };
  // 先頭の ( { と、語の終わりの ) }（サブシェル・まとまりの閉じ）を外す
  const tokens = rawTokens
    .map((t, k) => (k === 0 ? stripOpeners(t) : t).replace(/[)}]+$/, ""))
    .filter((t) => t !== "");
  if (tokens.length === 0) return none;

  // 包む命令（sudo -u me terraform …・Start-Process terraform …・Invoke-Command { terraform … }）
  if (WRAPPERS.has(programName(stripOpeners(tokens[0])))) {
    const j = tokens.findIndex((t, k) => k > 0 && TARGETS.has(programName(stripOpeners(t))));
    if (j > 0) return checkSegment(tokens.slice(j), ctx);
  }

  let i = 0;
  // 前に付くもの：&・then・VAR=値 など
  while (i < tokens.length) {
    const t = stripOpeners(tokens[i]);
    if (t === "" || PREFIX_WORDS.has(t) || PREFIX_WORDS.has(programName(t))) {
      i += 1;
      while (i < tokens.length && tokens[i].startsWith("-")) i += 1;
      continue;
    }
    if (BASH_ASSIGN.test(t) && i + 1 < tokens.length) {
      i += 1;
      continue;
    }
    break;
  }
  if (i >= tokens.length) return none;
  const rawHead = stripOpeners(tokens[i]);
  const head = resolveVariable(rawHead, ctx.vars);
  const args = tokens.slice(i + 1);
  const name = programName(head);

  if (name === "terraform") {
    const words = args.filter((a) => !a.startsWith("-"));
    if (TF_DENY(words)) return { deny: [`terraform ${words.slice(0, 2).join(" ")}${DENY_NOTE}`], ask: [] };
    if (TF_CHANGE.has(words[0])) return { deny: [], ask: [`terraform ${words[0]}`] };
    if (words[0] === "state" && TF_STATE_CHANGE.has(words[1])) return { deny: [], ask: [`terraform state ${words[1]}`] };
    if (words[0] === "workspace" && words[1] === "delete") return { deny: [], ask: ["terraform workspace delete"] };
    return none;
  }

  if (name === "aws") {
    const words = [];
    for (let k = 0; k < args.length && words.length < 2; k += 1) {
      const a = args[k];
      if (a.startsWith("-")) {
        if (AWS_VALUE_FLAGS.has(a)) k += 1; // = で書かない形だけ、次の語が値
        continue;
      }
      words.push(a);
    }
    const [service, op] = words;
    if (service === undefined || op === undefined) return none; // aws --version・aws help など
    if (AWS_DENY(service, op)) return { deny: [`aws ${service} ${op}${DENY_NOTE}`], ask: [] };
    if (service === "s3") return S3_READ.has(op) ? none : { deny: [], ask: [`aws s3 ${op}`] };
    if (AWS_READ.test(op)) return none;
    return { deny: [], ask: [`aws ${service} ${op}`] };
  }

  // 文字列を渡して動かすもの（bash -c "…"・pwsh -Command "…"・cmd /c …・iex "…"）は、その文字列も見る
  if (SHELLS.has(name) || POWERSHELLS.has(name)) {
    const inline = args.findIndex((a) => /^-(c|command)$/i.test(a));
    if (inline >= 0) return checkText(args.slice(inline + 1).join(" "), ctx.read, ctx.depth + 1);
    const fileFlag = args.findIndex((a) => /^-file$/i.test(a));
    const file = fileFlag >= 0 ? args[fileFlag + 1] : args.find((a) => !a.startsWith("-"));
    if (file !== undefined) return checkScript(file, ctx);
    // 引数のないシェル・-s：パイプなどで中身を受け取る（cat x.sh | bash）。中身が見えないので確認を出す。
    // 旗だけ（bash --version など）は何もしない
    if (args.length === 0 || args.includes("-s")) return { deny: [], ask: [`中身の見えないシェル（${name}）`] };
    return none;
  }
  if (name === "cmd" && args.length > 0 && /^\/[ck]$/i.test(args[0])) {
    return checkText(args.slice(1).join(" "), ctx.read, ctx.depth + 1);
  }
  if (name === "iex" || name === "invoke-expression") return checkText(args.join(" "), ctx.read, ctx.depth + 1);
  // source x.sh・. x.sh・. ./x.ps1
  if ((name === "source" || name === ".") && args[0] !== undefined) return checkScript(args[0], ctx);

  // スクリプトのファイルを直接呼ぶ（./x.sh・& ./x.ps1）。拡張子のない置き場所つき（./x・tmp/x）も、
  // 先頭の #! で動くスクリプトかもしれないので読む
  const basename = head.split(/[\\/]/).pop();
  if (SCRIPT_EXT.test(head) || (/[\\/]/.test(head) && !basename.includes(".") && !/^\$/.test(head))) {
    return checkScript(head, ctx);
  }

  // 変数で呼ぶ形（値が分からない・terraform でも aws でもない）：変える操作の言葉があれば確認を出す
  if (/^\$/.test(rawHead) && args.some((a) => CHANGE_WORD.test(a) || AWS_CHANGE_WORD.test(a))) {
    return { deny: [], ask: [`値の分からない変数で呼ぶ変える操作（${rawHead}）`] };
  }
  return none;
};

/** スクリプトのファイルの中身を見る。読めない・cd の行き先が分からないときは確認を出す */
const checkScript = (file, ctx) => {
  if (ctx.dir === null && !isAbsolute(file)) return { deny: [], ask: [`行き先の分からない cd のあとのスクリプト（${file}）`] };
  const content = ctx.read(joinDir(ctx.dir ?? "", file.replace(/^\.[\\/]/, "")));
  if (typeof content !== "string") return { deny: [], ask: [`中身を読めないスクリプト（${file}）`] };
  return checkText(content, ctx.read, ctx.depth + 1);
};

const merge = (into, from) => {
  into.deny.push(...from.deny);
  into.ask.push(...from.ask);
  return into;
};

/**
 * 代入（bash の NAME=値・export NAME=値、PowerShell の $name = 値・$name=値）なら、vars に入れて
 * { rhs }（PowerShell の右辺の語。右辺がコマンドなら、それも見る）を返す。代入でなければ null
 */
const takeAssignment = (tokens, vars) => {
  let t = tokens;
  if (["export", "local", "declare", "readonly"].includes(t[0])) t = t.slice(1).filter((x) => !x.startsWith("-"));
  if (t.length >= 1 && t.every((x) => BASH_ASSIGN.test(x))) {
    for (const x of t) {
      const [, name, value] = x.match(BASH_ASSIGN);
      vars.set(name.toLowerCase(), valueOf(value));
    }
    return { rhs: [] };
  }
  // PowerShell：$name = 値（空白あり）。右辺が1語でなければ式かコマンドなので、値は分からない
  if (t.length >= 3 && PS_VAR.test(t[0]) && t[1] === "=") {
    const rhs = t.slice(2);
    vars.set(t[0].match(PS_VAR)[1].toLowerCase(), rhs.length === 1 ? valueOf(rhs[0]) : UNKNOWN);
    return { rhs };
  }
  const glued = t.length === 1 && t[0].match(/^\$(?:env:)?([A-Za-z_][A-Za-z0-9_]*)=(.*)$/i);
  if (glued) {
    vars.set(glued[1].toLowerCase(), valueOf(glued[2]));
    return { rhs: [] };
  }
  return null;
};

/** 1つの形（行の続きをつないだ形か、つながない形。\ を打ち消しとみるか）の文を見る */
const checkForm = (text, read, depth, escape) => {
  const result = { deny: [], ask: [] };
  const ctx = { vars: new Map(), dir: "", read, depth };
  const { segments, open } = splitSegments(text, escape);
  for (const segment of segments) {
    const tokens = tokenize(segment, escape);
    if (tokens.length === 0) continue;
    const assigned = takeAssignment(tokens, ctx.vars);
    if (assigned !== null) {
      // $out = terraform apply：右辺のコマンドも動く
      if (assigned.rhs.length > 0) merge(result, checkSegment(assigned.rhs, ctx));
      continue;
    }
    // cd の行き先を覚える（スクリプトのファイルを、その場所から読む）
    const first = programName(stripOpeners(tokens[0]));
    if (CD.has(first)) {
      const target = tokens.slice(1).find((x) => !x.startsWith("-"));
      if (target === undefined || /[$~%]/.test(target)) ctx.dir = null;
      else if (ctx.dir !== null) ctx.dir = joinDir(ctx.dir, target);
      continue;
    }
    merge(result, checkSegment(tokens, ctx));
  }
  // 閉じない引用符があり、terraform・aws と変える操作の言葉が並んでいれば、見落としのおそれがあるので確認を出す
  // （名前だけで出すと、terraform を書いた複数行のコミットのメッセージのたびに確認が出るため、言葉の並びで絞る）
  if (open && OPEN_QUOTE_RISK.test(text)) result.ask.push("引用符が閉じていない文の中の terraform・aws の変える操作");
  return result;
};

/** 文（コマンドかスクリプトの中身）の判定。{ deny: 理由[], ask: 理由[] } */
const checkText = (text, read, depth) => {
  if (typeof text !== "string") return { deny: [], ask: [] };
  if (depth > MAX_DEPTH) return { deny: [], ask: ["入れ子が深いスクリプト"] };
  const src = text.replace(/^\uFEFF/, "");
  const result = { deny: [], ask: [] };
  // 行の続きの記号は、bash（\）と PowerShell（`）で違い、\ は bash では打ち消し、PowerShell では置き場所の区切り。
  // どちらのシェルの文かは分からないので、いくつかの形で見て、どれかで当たれば出す
  for (const escape of [true, false]) {
    merge(result, checkForm(src, read, depth, escape));
    merge(result, checkForm(src.replace(/\\\r?\n/g, " "), read, depth, escape));
    merge(result, checkForm(src.replace(/`\r?\n/g, " "), read, depth, escape));
  }
  for (const inner of substitutions(src)) merge(result, checkText(inner, read, depth + 1));
  return { deny: [...new Set(result.deny)], ask: [...new Set(result.ask)] };
};

/**
 * terraform・aws の変える操作の判定。止める・確認を出す理由の配列（空なら何も出さない）。
 * read(file) はスクリプトのファイルの中身（読めなければ null）。テストでは差し替える。
 */
export const checkAskCli = (command, read) => {
  const { deny, ask } = checkText(command, read, 0);
  return [...deny, ...ask];
};

/** 止める（block）・確認（ask）・何もしない（null）。止めるほうを先に見る */
export const decideCli = (command, read) => {
  const block = checkCli(command);
  const { deny, ask } = checkText(command, read, 0);
  if (block.length > 0 || deny.length > 0) return { decision: "block", reasons: [...block, ...deny] };
  if (ask.length > 0) return { decision: "ask", reasons: ask };
  return { decision: null, reasons: [] };
};

/** Hook の作業場所（cwd）からファイルを読む。Git Bash の /c/… は C:/… に直す */
const fileReader = (cwd) => (file) => {
  try {
    let p = file;
    if (process.platform === "win32") p = p.replace(/^\/([a-zA-Z])\//, "$1:/");
    return readFileSync(path.resolve(cwd ?? process.cwd(), p), "utf8");
  } catch {
    // 読めないファイルは null で返し、呼ぶ側が決める
    return null;
  }
};

const writtenText = (toolName, toolInput) => {
  if (toolName === "Write") return toolInput.content;
  if (toolName === "Edit") return toolInput.new_string;
  if (toolName === "MultiEdit") return (toolInput.edits ?? []).map((e) => e.new_string).join("\n");
  return null;
};

const readStdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
};

// Hook の入口：Bash・PowerShell は aws CLI の操作を、Write・Edit は .tf に書く中身を見る
const main = async () => {
  const input = JSON.parse((await readStdin()) || "{}");
  const toolName = input.tool_name;
  const toolInput = input.tool_input ?? {};

  if (toolName === "Bash" || toolName === "PowerShell") {
    const { decision, reasons } = decideCli(toolInput.command, fileReader(input.cwd));
    if (decision === null) return;
    if (decision === "ask") {
      process.stdout.write(
        JSON.stringify({
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "ask",
            permissionDecisionReason:
              `AWS のリソースを変える操作です（${[...new Set(reasons)].join("・")}）。` +
              "オーナーの承認の返事のあとだけ「はい」にしてください（CLAUDE.md「必ず止まってオーナーの承認をもらう」の3）。",
          },
        }),
      );
      return;
    }
    process.stderr.write(
      `止めました：${reasons.join("・")} は、費用ゼロのガードレール（計画書の第5章・CLAUDE.md「費用ゼロ」）に反します。` +
        "どうしても要るときは、理由と見込みの費用をオーナーに出して、オーナーが自分で実行します。\n",
    );
    process.exit(BLOCK);
  }

  // .tf の書き込み：やらないもの（NAT Gateway など）は止め、大きいインスタンスは確認を出す
  const filePath = String(toolInput.file_path ?? "");
  if (!/\.tf$/.test(filePath)) return;
  const { block, ask } = checkTerraform(writtenText(toolName, toolInput));
  if (block.length > 0) {
    process.stderr.write(
      `止めました：Terraform に、費用ゼロのガードレールか設計判断に反するものがあります。\n- ${block.join("\n- ")}\n` +
        "書き方を変えてください。どうしても要るときは、理由と見込みの費用をオーナーに出して、承認をもらってから。\n",
    );
    process.exit(BLOCK);
  }
  if (ask.length > 0) {
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "ask",
          permissionDecisionReason: `インスタンスの大きさが、無料の範囲を超えるおそれがあります：${ask.join("、")}。オーナーが確かめます。`,
        },
      }),
    );
  }
};

// テストから import したときは動かさない（ほかの Hook と同じ書き方）
if (process.argv[1] && process.argv[1].replace(/\\/g, "/").endsWith("guard-aws-cost.mjs")) {
  main().catch((error) => {
    // 読めないときは止める（お金を守る Hook なので、安全な側に倒す）
    console.error(`guard-aws-cost の実行に失敗したため、止めました：${error.message}`);
    process.exit(BLOCK);
  });
}
