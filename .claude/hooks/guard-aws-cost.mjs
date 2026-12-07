// PreToolUse の Hook：計画書の第5章「費用ゼロのガードレール」と、第8章の設計判断（RDS を外に出さない・SSH を開けない）を、
// 書くだけでなく仕組みで守る。Terraform のファイル（.tf）に書き込む内容と、aws CLI のコマンドを見る。
//   - 止める（終了コード 2）：NAT Gateway、RDS のマルチ AZ、Secrets Manager（代わりに SSM Parameter Store の標準）、
//     ドメインの購入、RDS の外部公開、22 番ポート（SSH。代わりに Systems Manager）、Elastic IP
//   - オーナーに確認を出す（permissionDecision: "ask"）：micro・small 以外のインスタンスの大きさ。
//     terraform の apply・destroy・import・state rm・force-unlock と aws の変える操作（置き場所つき・つないだ形・
//     変数・スクリプトのファイルの中も。SC3-79）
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
  [/\bpublicly_accessible\s*=\s*true\b/, "RDS の外部公開。RDS はプライベートサブネットに置き、EC2 のセキュリティグループからだけ許す（設計判断・スプリント4）"],
  [/\b(from_port|to_port)\s*=\s*22\b/, "22 番ポート（SSH）を開けている。EC2 への接続は Systems Manager を使う（設計判断・スプリント5）"],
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

// ---- SC3-79：terraform・aws の変える操作は、呼び方によらず確認を出す ----
// settings の ask の決まり（Bash(terraform apply*) など）は、置き場所つき（'/c/…/terraform.exe' apply）・
// 変数（"$TF" destroy）・スクリプトのファイルの中の呼び出しには当たらない（公式：
// https://code.claude.com/docs/en/permissions 「What a Bash rule doesn't match」）。Hook が ask を返せば確認の画面が出る。
// 設計案と残るリスク：docs/test-plans/SC3-79.md

const TF_CHANGE = new Set(["apply", "destroy", "import", "force-unlock"]);
const AWS_CHANGE = /^(delete|terminate|create|put|modify|update)|^run-instances$/;
const S3_CHANGE = new Set(["rm", "rb", "sync", "cp", "mv"]);
// aws の全体の旗のうち、値を1つとるもの（値をサービス名と取り違えないため）
const AWS_VALUE_FLAGS = new Set(["--region", "--profile", "--output", "--endpoint-url", "--query", "--color", "--ca-bundle"]);
const SHELLS = new Set(["bash", "sh", "zsh"]);
const POWERSHELLS = new Set(["pwsh", "powershell"]);
const MAX_DEPTH = 3;

/** 引用符の外の &&・||・;・|・改行で分ける。行末の \ による継続はつなぐ */
const splitSegments = (text) => {
  const src = text.replace(/\\\r?\n/g, " ").replace(/`\r?\n/g, " ");
  const segments = [];
  let current = "";
  let quote = null;
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (quote) {
      if (c === quote) quote = null;
      current += c;
      continue;
    }
    if (c === "'" || c === '"') {
      quote = c;
      current += c;
      continue;
    }
    const two = src.slice(i, i + 2);
    if (two === "&&" || two === "||") {
      segments.push(current);
      current = "";
      i += 1;
      continue;
    }
    if (c === ";" || c === "|" || c === "\n" || c === "\r") {
      segments.push(current);
      current = "";
      continue;
    }
    current += c;
  }
  segments.push(current);
  return segments.map((s) => s.trim()).filter((s) => s !== "");
};

/** 空白で語に分け、引用符を外す（引用符の中の空白は分けない） */
const tokenize = (segment) => {
  const tokens = [];
  let current = "";
  let quote = null;
  let has = false;
  for (const c of segment) {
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
    if (/\s/.test(c)) {
      if (has || current !== "") tokens.push(current);
      current = "";
      has = false;
      continue;
    }
    current += c;
    has = true;
  }
  if (has || current !== "") tokens.push(current);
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

/** 先頭の $NAME・${NAME} を、同じ文の中の代入の値に置き換える（PowerShell の変数は大文字小文字を区別しない） */
const resolveVariable = (token, vars) => {
  const m = token.match(/^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/);
  if (!m) return token;
  return vars.get(m[1]) ?? vars.get(m[1].toLowerCase()) ?? token;
};

/** 1つの部分の判定。確認を出す理由の配列 */
const checkSegment = (tokens, vars, read, depth) => {
  let i = 0;
  // 前に付くもの：PowerShell の呼び出しの &、env、VAR=値
  while (i < tokens.length) {
    const t = tokens[i];
    if (t === "&" || t === "env") {
      i += 1;
      continue;
    }
    const assign = t.match(BASH_ASSIGN);
    if (assign && i + 1 < tokens.length) {
      i += 1;
      continue;
    }
    break;
  }
  if (i >= tokens.length) return [];
  const head = resolveVariable(tokens[i], vars);
  const args = tokens.slice(i + 1);
  const name = programName(head);

  if (name === "terraform") {
    const words = args.filter((a) => !a.startsWith("-"));
    const sub = words[0];
    if (TF_CHANGE.has(sub)) return [`terraform ${sub}`];
    if (sub === "state" && words[1] === "rm") return ["terraform state rm"];
    return [];
  }

  if (name === "aws") {
    const words = [];
    for (let k = 0; k < args.length; k += 1) {
      const a = args[k];
      if (AWS_VALUE_FLAGS.has(a) || a.startsWith("--cli-")) {
        k += 1;
        continue;
      }
      if (a.startsWith("-")) continue;
      words.push(a);
      if (words.length === 2) break;
    }
    const [service, op] = words;
    if (service === "s3" && S3_CHANGE.has(op)) return [`aws s3 ${op}`];
    if (service && op && AWS_CHANGE.test(op)) return [`aws ${service} ${op}`];
    return [];
  }

  // 文字列で渡すシェル（bash -c "…"・pwsh -Command "…"）は、その文字列も見る
  if (SHELLS.has(name) || POWERSHELLS.has(name)) {
    const inline = args.findIndex((a) => /^-(c|command)$/i.test(a));
    if (inline >= 0 && args[inline + 1] !== undefined) return checkText(args[inline + 1], read, depth + 1);
    const fileFlag = args.findIndex((a) => /^-file$/i.test(a));
    const file = fileFlag >= 0 ? args[fileFlag + 1] : args.find((a) => !a.startsWith("-"));
    if (file !== undefined) return checkScript(file, read, depth);
    return [];
  }

  // スクリプトのファイルを直接呼ぶ（./x.sh・& ./x.ps1）
  if (/\.(sh|ps1)$/i.test(head)) return checkScript(head, read, depth);
  return [];
};

/** スクリプトのファイルの中身を見る。読めなければ確認を出す */
const checkScript = (file, read, depth) => {
  const content = read(file.replace(/^\.[\\/]/, ""));
  if (typeof content !== "string") return [`中身を読めないスクリプト（${file}）`];
  return checkText(content, read, depth + 1);
};

/** 文（コマンドかスクリプトの中身）の判定 */
const checkText = (text, read, depth) => {
  if (typeof text !== "string" || depth > MAX_DEPTH) return depth > MAX_DEPTH ? ["入れ子が深いスクリプト"] : [];
  const vars = new Map();
  const reasons = [];
  for (const segment of splitSegments(text)) {
    if (segment.startsWith("#")) continue; // コメントの行
    const tokens = tokenize(segment);
    // 代入だけの部分：bash の NAME=値、PowerShell の $name = 値
    if (tokens.length === 1) {
      const assign = tokens[0].match(BASH_ASSIGN);
      if (assign) {
        vars.set(assign[1], assign[2]);
        continue;
      }
    }
    if (tokens.length >= 3 && /^\$[A-Za-z_][A-Za-z0-9_]*$/.test(tokens[0]) && tokens[1] === "=") {
      vars.set(tokens[0].slice(1).toLowerCase(), tokens[2]);
      continue;
    }
    reasons.push(...checkSegment(tokens, vars, read, depth));
  }
  return reasons;
};

/**
 * terraform・aws の変える操作の判定。確認を出す理由の配列（空なら何も出さない）。
 * read(file) はスクリプトのファイルの中身（読めなければ null）。テストでは差し替える。
 */
export const checkAskCli = (command, read) => checkText(command, read, 0);

/** 止める（block）・確認（ask）・何もしない（null）。止めるほうを先に見る */
export const decideCli = (command, read) => {
  const block = checkCli(command);
  if (block.length > 0) return { decision: "block", reasons: block };
  const ask = checkAskCli(command, read);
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
