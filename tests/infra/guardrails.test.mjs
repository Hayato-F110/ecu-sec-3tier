// Terraform のファイルを、AWS につながずに確かめる（SC3-18。docs/test-plans/SC3-18.md の I4・I5）。
// 使い方：node --test tests/infra/
// 中身の値の確かめは infra/classic/tests/*.tftest.hcl（terraform test）。ここは「書いていないこと」を見る。
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// 空白・日本語を含むパスでも壊れないよう、URL の表記ではなくファイルのパスにする
const ROOT = fileURLToPath(new URL("../../infra/", import.meta.url));

/** infra/ の下の .tf を全部読む（.terraform/ と tests/ は除く） */
const readTf = (dir = ROOT) => {
  const files = {};
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== ".terraform" && e.name !== "tests") Object.assign(files, readTf(p));
    } else if (e.name.endsWith(".tf")) files[p] = readFileSync(p, "utf8");
  }
  return files;
};

/**
 * 1文字ずつの種類を返す："c"＝コード、"s"＝文字列・heredoc の中、"x"＝コメント。
 * 文字列の中の ${...} はコードに戻り、その中の文字列も読む。
 * 書き方：https://developer.hashicorp.com/terraform/language/syntax/configuration
 */
export const kinds = (text) => {
  const k = new Array(text.length).fill("c");
  const stack = []; // ${ の中で数えている波かっこの深さ（入れ子の分だけ積む）
  let i = 0;
  const inString = () => {
    // 引用符の中（開きの " の次から）。閉じの " か ${ まで進める
    while (i < text.length) {
      if (text[i] === "\\") {
        k[i] = "s";
        if (i + 1 < text.length) k[i + 1] = "s";
        i += 2;
      } else if (/^(\$\$|%%)\{/.test(text.slice(i, i + 3))) {
        // $${ と %%{ は「文字としての ${・%{」
        k[i] = k[i + 1] = k[i + 2] = "s";
        i += 3;
      } else if ((text[i] === "$" || text[i] === "%") && text[i + 1] === "{") {
        // ${ は式、%{ は if・for の指示。どちらも中はコードとして読む
        k[i] = "s";
        k[i + 1] = "s";
        i += 2;
        stack.push(0);
        return;
      } else if (text[i] === '"') {
        k[i] = "s";
        i += 1;
        return;
      } else {
        k[i] = "s";
        i += 1;
      }
    }
  };
  while (i < text.length) {
    const ch = text[i];
    const rest = text.slice(i, i + 2);
    if (ch === "#" || rest === "//") {
      while (i < text.length && text[i] !== "\n") k[i++] = "x";
    } else if (rest === "/*") {
      const end = text.indexOf("*/", i + 2);
      const stop = end === -1 ? text.length : end + 2;
      while (i < stop) k[i++] = "x";
    } else if (ch === '"') {
      k[i] = "s";
      i += 1;
      inString();
    } else if (rest === "<<") {
      // 印の名前は Terraform の名前（Identifier）と同じ文字：ID_Start で始まり、ID_Continue か - が続く。
      // 日本語などの英字以外も使える。読めない印を残すと、中の引用符が後ろのブロックを隠すため、_ で始まる名前も読む
      // 出典：https://github.com/hashicorp/hcl/blob/main/hclsyntax/spec.md の Identifiers・Template Expressions
      const m = /^<<-?([\p{ID_Start}_](?:\p{ID_Continue}|-)*)[ \t]*\r?\n/u.exec(text.slice(i));
      if (!m) {
        i += 1;
        continue;
      }
      // 終わりの印だけの行まで（前の空白は許す）を文字列として扱う
      const endRe = new RegExp(`^[ \\t]*${m[1]}[ \\t]*\\r?$`, "mu");
      const bodyStart = i + m[0].length;
      const e = endRe.exec(text.slice(bodyStart));
      const stop = e === null ? text.length : bodyStart + e.index + e[0].length;
      while (i < stop) k[i++] = "s";
    } else if (stack.length > 0 && ch === "{") {
      stack[stack.length - 1] += 1;
      i += 1;
    } else if (stack.length > 0 && ch === "}") {
      if (stack[stack.length - 1] === 0) {
        // ${ の閉じ：文字列の中に戻る
        stack.pop();
        k[i] = "s";
        i += 1;
        inString();
      } else {
        stack[stack.length - 1] -= 1;
        i += 1;
      }
    } else {
      i += 1;
    }
  }
  return k;
};

/** コメントを空白に変える（改行は残す。文字列の中の # と // は残す） */
const code = (text) => {
  const k = kinds(text);
  return text.split("").map((ch, i) => (k[i] === "x" && ch !== "\n" ? " " : ch)).join("");
};

/** 1つの resource ブロックの中身（コードの波かっこの対応で切り出す。文字列の中の { } は数えない） */
const blocks = (text, type) => {
  const out = [];
  const k = kinds(text);
  const re = new RegExp(`resource\\s+"${type}"\\s+"[^"]+"\\s*\\{`, "g");
  let m;
  while ((m = re.exec(text)) !== null) {
    if (k[m.index] !== "c") continue; // 文字列・コメントの中の言葉
    let depth = 1;
    let i = re.lastIndex;
    for (; i < text.length && depth > 0; i++) {
      if (k[i] !== "c") continue;
      if (text[i] === "{") depth += 1;
      if (text[i] === "}") depth -= 1;
    }
    out.push(text.slice(re.lastIndex, i - 1));
  }
  return out;
};

/** 名前つきの resource ブロック（[{ name, body }]） */
const named = (text, type) => {
  const out = [];
  const k = kinds(text);
  const re = new RegExp(`resource\\s+"${type}"\\s+"([^"]+)"\\s*\\{`, "g");
  let m;
  while ((m = re.exec(text)) !== null) {
    if (k[m.index] !== "c") continue;
    let depth = 1;
    let i = re.lastIndex;
    for (; i < text.length && depth > 0; i++) {
      if (k[i] !== "c") continue;
      if (text[i] === "{") depth += 1;
      if (text[i] === "}") depth -= 1;
    }
    out.push({ name: m[1], body: text.slice(re.lastIndex, i - 1) });
  }
  return out;
};

// I4 費用ゼロのガードレール（CLAUDE.md）。IGW は1つだけ（下で数える）
const FORBIDDEN = {
  aws_nat_gateway: "NAT Gateway（有料）",
  aws_eip: "Elastic IP（使っていない間も課金）",
  aws_secretsmanager_secret: "Secrets Manager（有料）",
  // 練習用の IAM ユーザー・鍵は Claude からは作らない（CLAUDE.md の費用ゼロのガードレール）
  aws_iam_user: "IAM ユーザー（Terraform で作らない）",
  aws_iam_access_key: "IAM のアクセスキー（Terraform で作らない）",
  // G1：S3 ＋ CloudFront で使わないもの
  aws_wafv2_web_acl: "WAF（月 5 ドルから。IP の制限は CloudFront の関数で行う）",
  aws_s3_bucket_website_configuration: "S3 の静的ウェブサイト（CloudFront を通らずに公開される。OAC も使えない）",
  aws_s3_bucket_acl: "S3 の ACL（公開の入口になる。バケットポリシーだけで許す）",
  aws_s3_bucket_versioning: "S3 のバージョニング（古い版が残り、消し残しになる）",
  aws_s3_bucket_logging: "S3 のアクセスの記録（記録が溜まり、消し残しになる）",
};

// T3 SG の規則の表。どの SG に、どの名前の規則を置いてよいか。ここにない規則は止める
// （規則を足すときは、この表と infra/classic/tests の相手・番号の確かめを一緒に直す）
const ALLOWED_RULES = {
  ingress: {
    db: ["db_from_app", "db_from_admin_shell"],
    app: ["app_from_alb"],
    alb: ["alb_from_cloudfront"], // CloudFront の出口の一覧からだけ（オーナーの IP は関数で見る）
  },
  egress: {
    app: ["app_to_db", "app_https"],
    alb: ["alb_to_app"],
    admin_shell: ["admin_shell_to_db"],
  },
};
const SSM_CORE = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore";
// サーバーレスの Lambda が使ってよい操作（backend/app/dynamo_repository.py が呼ぶものと、鍵・ログ）。
// 消す（DeleteItem）・全件読み（Scan）・ログの置き場所の作成（CreateLogGroup）は入れない
const SERVERLESS_ACTIONS = [
  '"dynamodb:GetItem"',
  '"dynamodb:BatchGetItem"', // 利用者の一覧で、ログインを止められている人をまとめて読む（本体の表だけ）
  '"dynamodb:Query"',
  '"dynamodb:PutItem"',
  '"dynamodb:UpdateItem"',
  '"dynamodb:ConditionCheckItem"', // 取引の中で「版が読んだ時のままか」だけを確かめる（共有のロックの代わり）
  '"ssm:GetParameter"',
  '"logs:CreateLogStream"',
  '"logs:PutLogEvents"',
];

// ---- ブロック1つずつの決まり：反するものの説明を返す（なければ空）。種類ごとの割り当ては下の BLOCK_RULES ----

/** 反していれば説明を1つ、いなければ空を返す */
const when = (bad, message) => (bad ? [message] : []);

/**
 * 中に書くブロックがあるか。Terraform は同じものを3つの形で書けるので、全部を見る：
 * 名前 { … }、名前 = [{ … }]、dynamic "名前" { … }
 * 書き方：https://developer.hashicorp.com/terraform/language/attr-as-blocks 、
 *         https://developer.hashicorp.com/terraform/language/expressions/dynamic-blocks
 */
const hasInner = (body, ...names) =>
  names.some((name) => new RegExp(`^\\s*(${name}\\s*[={]|dynamic\\s+"${name}"\\s*\\{)`, "m").test(body));

// ---- IAM の方針の読み取り。決まった形だけを読み、読めないものは null を返す（呼ぶ側が違反にする） ----

/** 1文字ずつの、かっこの深さ（文字列の中のかっこは数えない）。開きと閉じのかっこ自身は、外側の深さ */
const depths = (text) => {
  const k = kinds(text);
  let depth = 0;
  return text.split("").map((ch, i) => {
    if (k[i] !== "c") return depth;
    if ("{[(".includes(ch)) return depth++;
    if ("}])".includes(ch)) return --depth;
    return depth;
  });
};

/** start にある開きのかっこの、中身と、閉じたあとの残り */
const splitAtClose = (text, start) => {
  const d = depths(text);
  const end = d.findIndex((depth, i) => i > start && depth === d[start] && "}])".includes(text[i]));
  return end === -1 ? null : { inner: text.slice(start + 1, end), rest: text.slice(end + 1) };
};

/** いちばん外側に、式（かっこ）や ${…}・\ の入った文字列で書いたキーがあるか。何というキーか読めないので止める */
const hasComputedKey = (object) => {
  const d = depths(object);
  const k = kinds(object);
  return [...object.matchAll(/(^|[,\n])\s*(\(|"[^"]*[\\$%])/g)].some(
    (m) => d[m.index] === 0 && (m[1] === "" || k[m.index] === "c"),
  );
};

/** { } の中の、いちばん外側にある「名前 = 値」の値から後ろ。ちょうど1つでなければ null */
const valueOf = (object, name) => {
  if (hasComputedKey(object)) return null;
  const d = depths(object);
  const found = [...object.matchAll(new RegExp(`(?<![\\w"-])("${name}"|${name})\\s*[=:]\\s*`, "g"))].filter(
    (m) => d[m.index] === 0,
  );
  return found.length === 1 ? object.slice(found[0].index + found[0][0].length) : null;
};

// 値のすぐ後ろ。ここに何か続けば（取り出し・条件の式など）、値が決まらない
const VALUE_END = /^[ \t]*(,|\r?\n|$)/;

/** [ { … }, { … } ] の中身を、文1つずつに分ける。{ } でないものが混ざれば null */
const objectsIn = (list) => {
  const out = [];
  let rest = list.trim();
  while (rest !== "") {
    const object = rest[0] === "{" ? splitAtClose(rest, 0) : null;
    if (object === null) return null;
    out.push(object.inner);
    rest = object.rest.replace(/^\s*,?\s*/, "");
  }
  return out;
};

/** policy = jsonencode({ … Statement = [ { … } ] または { … } }) の、文の一覧 */
const statementsOf = (body) => {
  const start = /^\s*policy\s*=\s*jsonencode\(\s*\{/m.exec(body);
  if (start === null) return null;
  const document = splitAtClose(body, start.index + start[0].length - 1);
  if (document === null || !/^\s*\)[ \t]*(\r?\n|$)/.test(document.rest)) return null;
  const value = valueOf(document.inner, "Statement");
  if (value === null || !"[{".includes(value[0])) return null;
  const statement = splitAtClose(value, 0);
  if (statement === null || !VALUE_END.test(statement.rest)) return null;
  return value[0] === "{" ? [statement.inner] : objectsIn(statement.inner);
};

// 決まった文字だけの文字列（${…} と、\ で始まる書き方を含まない）
const LITERAL = /^"[^"\\$%]*"/;

/** 文1つの Action を、操作の一覧にする。文字列1つと、文字列だけの配列（1つ以上）を読む */
const actionsOf = (statement) => {
  const value = valueOf(statement, "Action");
  if (value === null) return null;
  const single = LITERAL.exec(value)?.[0];
  if (single !== undefined) return VALUE_END.test(value.slice(single.length)) ? [single] : null;
  const list = value[0] === "[" ? splitAtClose(value, 0) : null;
  if (list === null || !VALUE_END.test(list.rest)) return null;
  const actions = list.inner.split(",").map((a) => a.trim()).filter(Boolean);
  return actions.length > 0 && actions.every((a) => LITERAL.exec(a)?.[0] === a) ? actions : null;
};

// サーバーレスの Lambda の方針で、Resource に書いてよい形（名前の文字列で表を指すと、監査ログの表の確かめを通り抜けるため）。
// ログの置き場所の「:*」は、rolePolicy で "LOG_STREAMS" に置き換えてから読む
const SERVERLESS_RESOURCE =
  /^(aws_dynamodb_table\.(main|audit)\.arn|"\$\{aws_dynamodb_table\.main\.arn\}\/index\/GSI\d+"|aws_ssm_parameter\.\w+\.arn|"LOG_STREAMS")$/;
// 従来型の EC2 の方針で、Resource に書いてよい形（SSM のパラメータの参照だけ。* を別の所の値から渡す書き方を止める）
const CLASSIC_RESOURCE = /^aws_ssm_parameter\.\w+\.arn$/;

/** 文1つの Resource が、決まった形（allowed）の参照1つか、その並び（1つ以上）か */
const resourcesOk = (statement, allowed) => {
  const value = valueOf(statement, "Resource");
  if (value === null) return false;
  if (value[0] !== "[") {
    const single = /^[^,\r\n]*/.exec(value)[0].trim();
    return allowed.test(single);
  }
  const list = splitAtClose(value, 0);
  if (list === null || !VALUE_END.test(list.rest)) return false;
  const items = list.inner.split(",").map((r) => r.trim()).filter(Boolean);
  return items.length > 0 && items.every((r) => allowed.test(r));
};

/** 方針を、文1つずつの { statement, actions } にする。1つでも読めなければ null */
const readPolicy = (body) => {
  const read = statementsOf(body)?.map((statement) => ({ statement, actions: actionsOf(statement) }));
  return read?.length > 0 && read.every(({ actions }) => actions !== null) ? read : null;
};

const dbInstance = (b) => [
  // I5 記録（state）に残る書き方を使わない
  ...when(/^\s*password\s*=/m.test(b), "RDS に password（記録に残る）"),
  ...when(/^\s*manage_master_user_password\s*=\s*true/m.test(b), "manage_master_user_password（Secrets Manager）"),
  // 出どころ（その場だけの値）が読めない書き方は止める（読めないと、「SSM を RDS のあとに書く」の確かめが素通りになる）
  ...when(
    /^\s*password_wo\s*=/m.test(b) && !/^\s*password_wo\s*=\s*ephemeral\.random_password\.\w+\.result\s*$/m.test(b),
    "RDS の password_wo は ephemeral.random_password.<名前>.result で直に書く",
  ),
];

/** RDS と SSM のパスワードをずらさない。当てるのは、RDS のパスワードと同じ「その場だけの値」を使う SSM だけ
 *  （JWT の鍵のように RDS と関係のない値には当てない。名前ではなく値の出どころで見る） */
const followsDb = (b, dbSecrets) => {
  if (!/^\s*value_wo\s*=/m.test(b)) return false;
  // CloudFront を通った印。RDS と関係のない値。書き方が完全に同じものだけを外す
  if (/^\s*value_wo\s*=\s*module\.web_front\.origin_secret\s*$/m.test(b)) return false;
  const source = /^\s*value_wo\s*=\s*(ephemeral\.random_password\.\w+)\.result/m.exec(b)?.[1];
  return source === undefined || dbSecrets.includes(source);
};

const ssmParameter = (b, { dbSecrets }) => {
  const withDb = followsDb(b, dbSecrets);
  return [
    // insecure_value も記録に平文で残る
    ...when(/^\s*(insecure_)?value\s*=/m.test(b), "SSM に value・insecure_value（記録に残る）"),
    ...when(
      withDb && !/depends_on\s*=\s*\[\s*aws_db_instance\.main\s*\]/.test(b),
      "SSM のパスワードを RDS より先に書きうる（depends_on がない）",
    ),
    ...when(
      withDb && !/replace_triggered_by\s*=\s*\[\s*aws_db_instance\.main\.id\s*\]/.test(b),
      "RDS を作り直しても SSM のパスワードが古いまま（replace_triggered_by がない）",
    ),
  ];
};

const ec2Instance = (b, { secretParams }) => {
  // 秘密の値は最初の起動でだけ読むので、鍵か RDS が変わったら EC2 を作り直す
  const triggers = /replace_triggered_by\s*=\s*\[([^\]]*)\]/.exec(b)?.[1] ?? "";
  const needed = ["aws_db_instance.main.id", ...secretParams.map((n) => `aws_ssm_parameter.${n}`)];
  const missing = needed.filter((n) => !new RegExp(`(^|[\\s,])${n.replaceAll(".", "\\.")}\\s*(,|$)`).test(triggers));
  return [
    // T4 EC2 に SSH の鍵の組を付けない（入るのは Session Manager）
    ...when(/^\s*key_name\s*=/m.test(b), "EC2 に SSH の鍵の組（key_name）"),
    ...when(
      missing.length > 0,
      `鍵や RDS が変わっても EC2 が作り直されない（replace_triggered_by に ${missing.join("・")} がない）`,
    ),
    // 起動の手順は .tftpl に書き、templatefile で読む（.tf に直に書くと、秘密の値の確かめを通り抜ける）
    ...when(
      /^\s*user_data(_base64)?\s*=/m.test(b) && !/^\s*user_data\s*=\s*local\.user_data\s*$/m.test(b),
      "起動の手順は local.user_data（.tftpl）で渡す",
    ),
  ];
};

/** サーバーレスの Lambda の役割：API が使う操作だけを許す */
const lambdaPolicy = (read) => {
  const extra = read.flatMap(({ actions }) => actions).filter((a) => !SERVERLESS_ACTIONS.includes(a));
  // 監査ログの表（L4）を相手にする文は、追加（PutItem）と読み取り（Query）だけ。
  // 一覧で見るだけでは、本体の表のための操作が監査ログの表に付いても通るので、文ごとに見る
  const audit = read
    .filter(({ statement }) => /aws_dynamodb_table\.audit\b/.test(statement))
    .map(({ actions }) => actions.filter((a) => !['"dynamodb:PutItem"', '"dynamodb:Query"'].includes(a)))
    .filter((bad) => bad.length > 0);
  const badResources = read.filter(({ statement }) => !resourcesOk(statement, SERVERLESS_RESOURCE)).length;
  return [
    ...when(extra.length > 0, `Lambda の役割に、API が使わない操作（${extra.join("・")}）`),
    ...when(badResources > 0, `Lambda の役割の Resource が決まった参照の形でない文が ${badResources} 個`),
    ...audit.map((bad) => `監査ログの表に、追加と読み取りのほかの操作（${bad.join("・")}）`),
  ];
};

/** T5 IAM：自分で書く方針は ssm:GetParameter だけ。サーバーレスの Lambda は、API が使う操作だけ */
const rolePolicy = (b, { serverless }) => {
  // ログの置き場所の中の流れ（log stream）を指す「:*」だけは、サーバーレスで許す（名前は Lambda が付ける）
  const checked = serverless ? b.replaceAll(/"\$\{aws_cloudwatch_log_group\.\w+\.arn\}:\*"/g, '"LOG_STREAMS"') : b;
  // \ で始まる書き方（"\u002a" は * と同じ）は、読み替えずに止める
  if (checked.includes("\\")) return ["IAM の方針の文字列に \\ がある（\\u002a などの別の書き方）"];
  if (/"\*"|ssm:\*|"kms:|"iam:/.test(checked)) return ["IAM の方針に * ・ssm:* ・kms・iam"];
  // ワイルドカード（ssm:Get* など）・Not で始まる書き方・GetParameter でない action も止める
  if (/\*|\bNot(Action|Resource|Principal)\b/.test(checked)) return ["IAM の方針にワイルドカードか NotAction などがある"];
  const read = readPolicy(checked);
  // 読めないものを読んだ結果は信用できないので、ここで終える
  if (read === null)
    return ["IAM の方針を読み取れない（policy = jsonencode({ … }) に、文ごとの Action を決まった文字で書く）"];
  if (serverless) return lambdaPolicy(read);
  const badResources = read.filter(({ statement }) => !resourcesOk(statement, CLASSIC_RESOURCE)).length;
  return [
    ...read
      .filter(({ actions }) => actions.some((a) => a !== '"ssm:GetParameter"'))
      .map(() => "IAM の方針の action は ssm:GetParameter だけ"),
    ...when(badResources > 0, `IAM の方針の Resource が SSM のパラメータの参照でない文が ${badResources} 個`),
  ];
};

// 方針・管理ポリシーの、ほかの付け方（方針の確かめを通り抜けるため、使わない）
const OTHER_ATTACHMENTS = [
  "aws_iam_policy_attachment",
  "aws_iam_role_policies_exclusive",
  "aws_iam_role_policy_attachments_exclusive",
  "aws_iam_policy",
];

const innerRules = (b) =>
  when(hasInner(b, "ingress", "egress"), "SG の中に書いた規則（規則は aws_vpc_security_group_*_rule で書く）");
const innerRoutes = (b) => when(hasInner(b, "route"), "経路表の中に書いた経路（aws_route で書く）");

/** 種類ごとの決まり。どれも、同じ種類のブロックの中身を1つずつ受け取る */
const BLOCK_RULES = [
  ["aws_db_instance", dbInstance],
  ["aws_ssm_parameter", ssmParameter],
  ["aws_instance", ec2Instance],
  ["aws_iam_role_policy", rolePolicy],
  // 0.0.0.0/0・::/0 から受け付けない
  ["aws_vpc_security_group_ingress_rule", (b) => when(/0\.0\.0\.0\/0|::\/0/.test(b), "だれからでも受け付ける規則")],
  ["aws_security_group", innerRules],
  ["aws_default_security_group", innerRules],
  // IGW は1つだけ（数は wholeProblems で、全部のファイルをまとめて数える）
  ["aws_internet_gateway", (b) => when(/^\s*(count|for_each)\s*=/m.test(b), "IGW を count・for_each で増やせる")],
  // T8 経路：経路表の中に経路を書かない。0.0.0.0/0 などの経路はパブリックの経路表にだけ置く
  ["aws_route_table", innerRoutes],
  ["aws_default_route_table", innerRoutes],
  [
    "aws_route",
    (b) =>
      when(
        !/^\s*route_table_id\s*=\s*aws_route_table\.public\.id\s*$/m.test(b),
        "パブリックの経路表でない経路表への経路（RDS のサブネットが外に出うる）",
      ),
  ],
  [
    "aws_iam_role",
    (b) =>
      when(
        /^\s*managed_policy_arns\s*=/m.test(b) || hasInner(b, "inline_policy"),
        "役割の中に書いた方針・管理ポリシー",
      ),
  ],
  [
    "aws_iam_role_policy_attachment",
    // 値の全体が許した名前の行だけを通す（条件の式などで、許した名前を片方に入れる書き方を止める）
    // 文字列・heredoc の中や、中のブロックに書いた同じ形の行は数えない（コードで、いちばん外側の1つだけを読む）
    (b) => {
      const d = depths(b);
      const k = kinds(b);
      const found = [...b.matchAll(/(?<![\w"-])policy_arn\s*=\s*/g)].filter((m) => d[m.index] === 0 && k[m.index] === "c");
      const value = found.length === 1 ? b.slice(found[0].index + found[0][0].length) : "";
      const allowed = `"${SSM_CORE}"`;
      return when(
        !(value.startsWith(allowed) && VALUE_END.test(value.slice(allowed.length))),
        "AmazonSSMManagedInstanceCore でない管理ポリシー",
      );
    },
  ],
  // G1：CloudFront のアクセスの記録は S3 に溜まり、消し残しと費用になる
  [
    "aws_cloudfront_distribution",
    (b) => when(hasInner(b, "logging_config"), "CloudFront のアクセスの記録（logging_config）"),
  ],
  // S3 の公開を止める4つは、どれも true で書く（false・書き忘れは公開の入口になる）
  [
    "aws_s3_bucket_public_access_block",
    (b) =>
      ["block_public_acls", "block_public_policy", "ignore_public_acls", "restrict_public_buckets"]
        .filter((key) => !new RegExp(`^\\s*${key}\\s*=\\s*true\\s*$`, "m").test(b))
        .map((key) => `S3 の公開を止める設定 ${key} が true でない`),
  ],
];

/** 受け付けの規則は TCP で、番号を書き、22 番を含まない */
const ingressPort = (name, body) => {
  const from = /^\s*from_port\s*=\s*(\d+)\s*$/m.exec(body)?.[1];
  const to = /^\s*to_port\s*=\s*(\d+)\s*$/m.exec(body)?.[1];
  if (!/^\s*ip_protocol\s*=\s*"tcp"\s*$/m.test(body) || from === undefined || to === undefined)
    return [`受け付けの ${name} は TCP で、番号を数で書く`];
  return when(
    Number(from) <= 22 && 22 <= Number(to),
    `受け付けの ${name} が 22 番（SSH）を含む。入るのは Session Manager`,
  );
};

/** T3 SG の規則：表（ALLOWED_RULES）にあるものだけ */
const securityGroupRules = (text) =>
  ["ingress", "egress"].flatMap((dir) =>
    named(text, `aws_vpc_security_group_${dir}_rule`).flatMap(({ name, body }) => {
      const sg = /^\s*security_group_id\s*=\s*aws_security_group\.(\w+)\.id\s*$/m.exec(body)?.[1];
      if (!sg || !(ALLOWED_RULES[dir][sg] ?? []).includes(name))
        return [`SG の規則の表にない ${dir}（${sg ?? "SG が分からない"} の ${name}）`];
      return dir === "ingress" ? ingressPort(name, body) : [];
    }),
  );

/** 種類・名前を引用符なしで書いたブロック。Terraform では有効だが、ほかの決まりは引用符つきの形で探すので、書き方を1つにする */
const unquotedLabels = (text) => {
  const k = kinds(text);
  const strict = /^(resource\s+"[\w-]+"\s+"[\w-]+"|dynamic\s+"[\w-]+")\s*\{/;
  return [...text.matchAll(/^[ \t]*(?=(resource|dynamic)\b(?!\s*[=.[]))/gm)]
    .map((m) => m.index + m[0].length)
    .filter((at) => k[at] === "c" && !strict.test(text.slice(at)))
    .map(() => "resource・dynamic の種類と名前は、引用符を付けて書く");
};

/** ファイル1つの中身（コメントを消したもの）の決まり。ブロックの種類によらないもの */
const textProblems = (text) => [
  ...Object.entries(FORBIDDEN)
    .filter(([type]) => new RegExp(`resource\\s+"${type}"`).test(text))
    .map(([, why]) => why),
  // 例外は CloudFront が付ける秘密のヘッダー（サーバーレスは API が確かめる）の1つだけ：CloudFront の custom_header と ALB の規則の
  // values には書き込みだけの引数がなく、ephemeral の値を渡せない（値はどう作っても state に残る）。
  // ダミーのデータを守る「自分の CloudFront から来たか」の印で、DB・JWT の鍵のような中身の鍵ではない
  // 名前は "…" の中を全部読む（Terraform の名前には - も使える）
  ...[...text.matchAll(/resource\s+"random_password"\s+"([^"]+)"/g)]
    .filter((m) => m[1] !== "origin_secret")
    .map(() => "random_password の resource（記録に残る。ephemeral を使う）"),
  // SG の規則は1つの書き方だけにする（ほかの書き方は、規則の確かめを通り抜けるため）
  ...when(
    /resource\s+"aws_security_group_rule"/.test(text),
    "aws_security_group_rule（規則は aws_vpc_security_group_*_rule で書く）",
  ),
  // GitHub の URL はファイルに置かず、plan のときに渡す（ログイン名が人の名前を含みうる。CLAUDE.md の
  // 「人の名前を書かない」）。文字列の中を見るので、コメントを消した text で探す
  ...when(/"https:\/\/github\.com\/[^"]+"/.test(text), "GitHub の URL（-var で渡す）"),
  ...OTHER_ATTACHMENTS.filter((type) => blocks(text, type).length > 0).map(
    (type) => `${type}（役割への付け方は2つだけにする）`,
  ),
  ...securityGroupRules(text),
  ...unquotedLabels(text),
];

/** 全部のファイルをまとめて見る決まり（ファイルごとに見ると、別のファイルの2つ目などを見逃す） */
const wholeProblems = (texts) => {
  const all = (type) => Object.values(texts).flatMap((text) => named(text, type));
  const igwCount = Object.values(texts).flatMap((text) => blocks(text, "aws_internet_gateway")).length;
  // S3 のバケットごとに、そのバケットを指す公開を止める設定があるか。
  // 数だけでは、2つの設定が同じバケットを指すと見逃す
  const blocked = new Set(
    all("aws_s3_bucket_public_access_block").map(
      ({ body }) => /^\s*bucket\s*=\s*aws_s3_bucket\.([\w-]+)\.id\s*$/m.exec(body)?.[1],
    ),
  );
  return [
    ...when(igwCount > 1, `infra: IGW が ${igwCount} 個（1つだけにする）`),
    ...all("aws_s3_bucket")
      .filter(({ name }) => !blocked.has(name))
      .map(({ name }) => `S3 のバケット ${name} に、公開を止める設定（aws_s3_bucket_public_access_block）がない`),
  ];
};

/** ファイルの中身から、決まりに反するものの一覧を返す */
export const problems = (files) => {
  const texts = Object.fromEntries(Object.entries(files).map(([path, raw]) => [path, code(raw)]));
  // RDS のパスワードに使う「その場だけの値」（どのファイルに書いても見つける）
  const dbSecrets = Object.values(texts)
    .flatMap((text) => blocks(text, "aws_db_instance"))
    .map((b) => /^\s*password_wo\s*=\s*(ephemeral\.random_password\.\w+)\.result/m.exec(b)?.[1])
    .filter(Boolean);
  // 書き込みだけの値を持つ SSM（鍵を作り直すと値が変わる）。同じフォルダ（1つの構成）の中だけを見る
  const secretParamsIn = (dir) =>
    Object.entries(texts)
      .filter(([path]) => dirname(path) === dir)
      .flatMap(([, text]) => named(text, "aws_ssm_parameter"))
      .filter(({ body }) => /^\s*value_wo\s*=/m.test(body))
      .map(({ name }) => name);
  const perFile = Object.entries(texts).flatMap(([path, text]) => {
    const context = {
      dbSecrets,
      secretParams: secretParamsIn(dirname(path)),
      serverless: /(^|[\\/])serverless[\\/]/.test(path),
    };
    const ofBlocks = BLOCK_RULES.flatMap(([type, rule]) => blocks(text, type).flatMap((b) => rule(b, context)));
    return [...textProblems(text), ...ofBlocks].map((message) => `${path}: ${message}`);
  });
  return [...wholeProblems(texts), ...perFile];
};

/** infra/ の下の起動の手順（.tftpl）を全部読む */
const readTemplates = (dir = ROOT) => {
  const files = {};
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== ".terraform" && e.name !== "tests") Object.assign(files, readTemplates(p));
    } else if (e.name.endsWith(".tftpl")) files[p] = readFileSync(p, "utf8");
  }
  return files;
};

/**
 * T7 起動の手順（user_data。EC2 の画面で読める）に秘密の値を書かない。
 * PASSWORD・SECRET を名前に含む変数は、SSM から読む形（=$(aws ssm get-parameter …）だけ。
 * .env のファイルも作らない（起動の手順で秘密の値をファイルに書き出さない。Docker のコンテナの設定には残る：user_data.sh.tftpl の限界）
 */
export const templateProblems = (files) => {
  const found = [];
  for (const [path, text] of Object.entries(files)) {
    for (const line of text.split(/\r?\n/)) {
      // KEY・TOKEN と小文字の名前も見る
      const m = /\b\w*(PASSWORD|SECRET|TOKEN|KEY)\w*=(.*)$/i.exec(line);
      if (m && !m[2].startsWith("$(aws ssm get-parameter "))
        found.push(`${path}: 秘密の値を SSM から読まずに書いている（${line.trim().slice(0, 40)}）`);
    }
    if (/\.env\b/.test(text)) found.push(`${path}: .env のファイルを作る`);
  }
  return found;
};

/** provider "aws" に、全部のリソースに付ける札（default_tags）があるか（I6） */
export const hasDefaultTags = (files) =>
  Object.values(files).some((raw) =>
    /provider\s+"aws"\s*\{[\s\S]*?default_tags\s*\{\s*tags\s*=\s*local\.default_tags/.test(code(raw)),
  );

describe("infra/ の Terraform の決まり（I4・I5）", () => {
  it("今のファイルに、決まりに反するものがない", () => {
    const files = readTf();
    assert.ok(Object.keys(files).length > 0, "infra/ に .tf がない");
    assert.deepEqual(problems(files), []);
  });

  it("provider に札（default_tags）がある。外すと見つかる", () => {
    const files = readTf();
    assert.ok(hasDefaultTags(files));
    const removed = Object.fromEntries(
      Object.entries(files).map(([p, t]) => [p, t.replace(/default_tags\s*\{[^}]*\}/, "")]),
    );
    assert.equal(hasDefaultTags(removed), false);
  });

  // 見張りそのものの確かめ：1つずつ破ると、必ず見つかる
  const good = `
resource "aws_db_instance" "main" {
  password_wo = ephemeral.random_password.db.result
  tags = { a = "b" }
}
resource "aws_ssm_parameter" "p" {
  value_wo = ephemeral.random_password.db.result
  depends_on = [aws_db_instance.main]
  lifecycle {
    replace_triggered_by = [aws_db_instance.main.id]
  }
}
resource "aws_security_group" "app" {
  vpc_id = aws_vpc.main.id
}
resource "aws_vpc_security_group_ingress_rule" "db_from_app" {
  security_group_id            = aws_security_group.db.id
  referenced_security_group_id = aws_security_group.app.id
  ip_protocol                  = "tcp"
  from_port                    = 5432
  to_port                      = 5432
}
`;
  const broken = {
    "NAT Gateway": `resource "aws_nat_gateway" "n" {}`,
    "Elastic IP": `resource "aws_eip" "e" {}`,
    "Secrets Manager": `resource "aws_secretsmanager_secret" "s" {}`,
    "IGW の2つ目": `resource "aws_internet_gateway" "i" {}\nresource "aws_internet_gateway" "j" {}`,
    "RDS の password": good.replace("password_wo =", "password ="),
    "Secrets Manager の管理": good.replace("tags =", "manage_master_user_password = true\n  tags ="),
    "SSM の value": good.replace("value_wo =", "value ="),
    "記録に残るパスワード": `resource "random_password" "db" {}`,
    "0.0.0.0/0": good.replace("referenced_security_group_id = aws_security_group.app.id", 'cidr_ipv4 = "0.0.0.0/0"'),
    "::/0": good.replace("referenced_security_group_id = aws_security_group.app.id", 'cidr_ipv6 = "::/0"'),
    "aws_security_group_rule": `${good}\nresource "aws_security_group_rule" "x" {\n  type = "ingress"\n}`,
    "SG の中の ingress": good.replace(
      "vpc_id = aws_vpc.main.id",
      'vpc_id = aws_vpc.main.id\n  ingress {\n    cidr_blocks = ["0.0.0.0/0"]\n  }',
    ),
    "SG の中の egress": good.replace(
      "vpc_id = aws_vpc.main.id",
      'vpc_id = aws_vpc.main.id\n  egress {\n    cidr_blocks = ["0.0.0.0/0"]\n  }',
    ),
    "SSM の insecure_value": good.replace("value_wo =", "insecure_value ="),
    "SSM の depends_on がない": good.replace("depends_on = [aws_db_instance.main]", ""),
    "パスワードの名前を変えて depends_on がない": good
      .replaceAll("ephemeral.random_password.db", "ephemeral.random_password.admin")
      .replace("depends_on = [aws_db_instance.main]", ""),
    "SSM の replace_triggered_by がない": good.replace(
      "replace_triggered_by = [aws_db_instance.main.id]",
      "",
    ),
  };
  it("見本の正しい書き方は通る", () => assert.deepEqual(problems({ "x.tf": good }), []));
  for (const [name, text] of Object.entries(broken)) {
    it(`${name}を見つける`, () => assert.equal(problems({ "x.tf": text }).length, 1));
  }
  it("コメントの中の言葉では止めない", () =>
    assert.deepEqual(problems({ "x.tf": `# resource "aws_nat_gateway" は作らない\n${good}` }), []));
});

// ALB・EC2・IAM を足したあとの決まり
describe("ALB・EC2・IAM の決まり（SC3-19）", () => {
  const good = `
resource "aws_db_instance" "main" {
  password_wo = ephemeral.random_password.db.result
}
resource "aws_ssm_parameter" "db" {
  value_wo = ephemeral.random_password.db.result
  depends_on = [aws_db_instance.main]
  lifecycle {
    replace_triggered_by = [aws_db_instance.main.id]
  }
}
resource "aws_ssm_parameter" "jwt" {
  value_wo = ephemeral.random_password.jwt.result
}
resource "aws_internet_gateway" "main" {
  vpc_id = aws_vpc.main.id
}
resource "aws_route_table" "public" {
  vpc_id = aws_vpc.main.id
}
resource "aws_route_table" "private" {
  vpc_id = aws_vpc.main.id
}
resource "aws_route" "public_internet" {
  route_table_id = aws_route_table.public.id
  gateway_id     = aws_internet_gateway.main.id
}
resource "aws_vpc_security_group_ingress_rule" "alb_from_cloudfront" {
  security_group_id = aws_security_group.alb.id
  prefix_list_id    = data.aws_ec2_managed_prefix_list.cloudfront.id
  ip_protocol       = "tcp"
  from_port         = 80
  to_port           = 80
}
resource "aws_vpc_security_group_egress_rule" "app_https" {
  security_group_id = aws_security_group.app.id
  cidr_ipv4         = "0.0.0.0/0"
  ip_protocol       = "tcp"
  from_port         = 443
  to_port           = 443
}
resource "aws_iam_role_policy" "read_parameters" {
  policy = jsonencode({
    Statement = [{ Effect = "Allow", Action = ["ssm:GetParameter"], Resource = [aws_ssm_parameter.db.arn] }]
  })
}
resource "aws_iam_role_policy_attachment" "ssm_core" {
  policy_arn = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore"
}
`;
  const extraRule = (dir, name, sg) => `${good}
resource "aws_vpc_security_group_${dir}_rule" "${name}" {
  security_group_id = aws_security_group.${sg}.id
  ip_protocol       = "tcp"
  from_port         = 8000
  to_port           = 8000
}`;
  const broken = {
    "IGW の count": good.replace("vpc_id = aws_vpc.main.id\n}\nresource \"aws_route_table\" \"public\"", "count = 2\n  vpc_id = aws_vpc.main.id\n}\nresource \"aws_route_table\" \"public\""),
    "22 番の受け付け": good.replace("from_port         = 80\n  to_port           = 80", "from_port         = 22\n  to_port           = 22"),
    "22 番を含む範囲": good.replace("from_port         = 80\n  to_port           = 80", "from_port         = 0\n  to_port           = 1000"),
    "全部の番号（-1）の受け付け": good.replace('ip_protocol       = "tcp"\n  from_port         = 80', 'ip_protocol       = "-1"\n  from_port         = 80'),
    "番号を変数で書いた受け付け": good.replace("from_port         = 80", "from_port         = var.port"),
    "表にない出口": extraRule("egress", "app_anything", "app"),
    "表にない受け付け": extraRule("ingress", "app_from_anywhere", "app"),
    "相手の SG を変えた受け付け": extraRule("ingress", "app_from_alb", "db"),
    "SG を変数で書いた規則": extraRule("egress", "app_https", "app").replace("aws_security_group.app.id\n  ip_protocol       = \"tcp\"\n  from_port         = 8000", "var.sg\n  ip_protocol       = \"tcp\"\n  from_port         = 8000"),
    "経路表の中に書いた経路": good.replace(
      'resource "aws_route_table" "private" {\n  vpc_id = aws_vpc.main.id',
      'resource "aws_route_table" "private" {\n  vpc_id = aws_vpc.main.id\n  route {\n    cidr_block = "0.0.0.0/0"\n  }',
    ),
    "プライベートの経路表への経路": good.replace("route_table_id = aws_route_table.public.id", "route_table_id = aws_route_table.private.id"),
    "DB のパスワードの SSM の名前を変えて depends_on がない": good
      .replace('"aws_ssm_parameter" "db"', '"aws_ssm_parameter" "admin"')
      .replace("depends_on = [aws_db_instance.main]", ""),
    "IAM の Action が *": good.replace('Action = ["ssm:GetParameter"]', 'Action = ["*"]'),
    "IAM の Action が ssm:*": good.replace('Action = ["ssm:GetParameter"]', 'Action = ["ssm:*"]'),
    "IAM の kms": good.replace('Action = ["ssm:GetParameter"]', 'Action = ["ssm:GetParameter", "kms:Decrypt"]'),
    "IAM の Resource が *": good.replace("Resource = [aws_ssm_parameter.db.arn]", 'Resource = ["*"]'),
    "ほかの管理ポリシー": good.replace("AmazonSSMManagedInstanceCore", "AdministratorAccess"),
    "EC2 の SSH の鍵の組": `${good}\nresource "aws_instance" "app" {\n  key_name = "k"\n  lifecycle {\n    replace_triggered_by = [aws_db_instance.main.id, aws_ssm_parameter.db, aws_ssm_parameter.jwt]\n  }\n}`,
    // 鍵や RDS が変わっても EC2 が古い値のまま動かないように
    "EC2 が鍵の作り直しで作り直されない": `${good}\nresource "aws_instance" "app" {\n  ami = "x"\n}`,
    "EC2 が JWT の鍵の作り直しで作り直されない": `${good}\nresource "aws_instance" "app" {\n  lifecycle {\n    replace_triggered_by = [aws_db_instance.main.id, aws_ssm_parameter.db]\n  }\n}`,
    // RDS のパスワードを別の書き方にしたら、出どころが分からないとして止める
    "RDS のパスワードを local で渡す": good.replace(
      "password_wo = ephemeral.random_password.db.result",
      "password_wo = local.db_pw",
    ),
    "IAM ユーザー": `${good}\nresource "aws_iam_user" "u" {}`,
    "IAM の Action が ssm:Get*": good.replace('Action = ["ssm:GetParameter"]', 'Action = ["ssm:Get*"]'),
    "IAM の Resource にワイルドカード": good.replace(
      "Resource = [aws_ssm_parameter.db.arn]",
      'Resource = ["arn:aws:ssm:*:*:parameter/*"]',
    ),
    "IAM の Action に GetParameter 以外": good.replace('Action = ["ssm:GetParameter"]', 'Action = ["ssm:PutParameter"]'),
    "IAM の NotAction": good.replace('Action = ["ssm:GetParameter"]', 'NotAction = ["ssm:PutParameter"]'),
    "役割の中に書いた管理ポリシー": `${good}\nresource "aws_iam_role" "r" {\n  managed_policy_arns = ["arn:aws:iam::aws:policy/AdministratorAccess"]\n}`,
    "役割の中に書いた方針": `${good}\nresource "aws_iam_role" "r" {\n  inline_policy {\n    name = "x"\n  }\n}`,
    "ほかの付け方の管理ポリシー": `${good}\nresource "aws_iam_policy_attachment" "a" {}`,
    "役割の方針をまとめて付ける": `${good}\nresource "aws_iam_role_policies_exclusive" "a" {}`,
    // GitHub の URL（ログイン名＝人の名前を含みうる）をファイルに置かない
    "GitHub の URL の既定値": `${good}\nvariable "repo" {\n  default = "https://github.com/someone/x.git"\n}`,
    "起動の手順を .tf に直に書く": `${good}\nresource "aws_instance" "app" {\n  user_data = <<-EOT\n    echo x\n  EOT\n  lifecycle {\n    replace_triggered_by = [aws_db_instance.main.id, aws_ssm_parameter.db, aws_ssm_parameter.jwt]\n  }\n}`,
    "IAM のアクセスキー": `${good}\nresource "aws_iam_access_key" "k" {}`,
  };
  it("見本の正しい書き方は通る", () => assert.deepEqual(problems({ "x.tf": good }), []));
  for (const [name, text] of Object.entries(broken)) {
    it(`${name}を見つける`, () => assert.equal(problems({ "x.tf": text }).length, 1, problems({ "x.tf": text }).join("\n")));
  }
  it("別のファイルの2つ目の IGW を見つける（レビュー2回目（PR 2））", () =>
    assert.equal(problems({ "x.tf": good, "y.tf": 'resource "aws_internet_gateway" "extra" {}' }).length, 1));

  // T5（サーバーレス）：Lambda の役割は、API が使う操作だけ。
  // 「*」はログの置き場所の中の流れ（\${aws_cloudwatch_log_group.<名前>.arn}:*）だけを許す
  const goodLambda = `resource "aws_iam_role_policy" "api" {
  policy = jsonencode({
    Statement = [
      { Action = ["dynamodb:GetItem", "dynamodb:BatchGetItem", "dynamodb:Query", "dynamodb:PutItem", "dynamodb:UpdateItem", "dynamodb:ConditionCheckItem"], Resource = [aws_dynamodb_table.main.arn, "\${aws_dynamodb_table.main.arn}/index/GSI1"] },
      { Action = ["dynamodb:PutItem", "dynamodb:Query"], Resource = [aws_dynamodb_table.audit.arn] },
      { Action = ["ssm:GetParameter"], Resource = [aws_ssm_parameter.jwt_secret.arn] },
      { Action = ["logs:CreateLogStream", "logs:PutLogEvents"], Resource = ["\${aws_cloudwatch_log_group.api.arn}:*"] },
    ]
  })
}
`;
  const sl = "serverless/lambda.tf";
  const brokenLambda = {
    "消す操作（DeleteItem）": goodLambda.replace('"dynamodb:GetItem"', '"dynamodb:DeleteItem"'),
    "全件読み（Scan）": goodLambda.replace('"dynamodb:GetItem"', '"dynamodb:Scan"'),
    "dynamodb の全部の操作": goodLambda.replace('"dynamodb:GetItem"', '"dynamodb:*"'),
    "索引の名前を * にする": goodLambda.replace("/index/GSI1", "/index/*"),
    "ログの置き場所でない * ": goodLambda.replace('"${aws_cloudwatch_log_group.api.arn}:*"', '"arn:aws:logs:*:*:*"'),
    "ログの置き場所を作る権限": goodLambda.replace('"logs:CreateLogStream"', '"logs:CreateLogGroup"'),
    "Resource が *": goodLambda.replace("[aws_dynamodb_table.audit.arn]", '["*"]'),
    // 操作は全部の文を合わせた一覧では許されていても、監査ログの表に付けたら止める（L4）
    "監査ログの表に書き換え（UpdateItem）": goodLambda.replace(
      '{ Action = ["dynamodb:PutItem", "dynamodb:Query"], Resource = [aws_dynamodb_table.audit.arn] }',
      '{ Action = ["dynamodb:PutItem", "dynamodb:Query", "dynamodb:UpdateItem"], Resource = [aws_dynamodb_table.audit.arn] }',
    ),
    "監査ログの表にまとめ読み（BatchGetItem）": goodLambda.replace(
      '{ Action = ["dynamodb:PutItem", "dynamodb:Query"], Resource = [aws_dynamodb_table.audit.arn] }',
      '{ Action = ["dynamodb:PutItem", "dynamodb:Query", "dynamodb:BatchGetItem"], Resource = [aws_dynamodb_table.audit.arn] }',
    ),
    "監査ログの表を本体の表の文に混ぜる": goodLambda.replace(
      'Resource = [aws_dynamodb_table.main.arn, "\${aws_dynamodb_table.main.arn}/index/GSI1"]',
      'Resource = [aws_dynamodb_table.main.arn, aws_dynamodb_table.audit.arn]',
    ),
  };
  it("CloudFront を通った印（部品の出力）の SSM は通り、ほかの出どころの値は止める（SC3-23）", () => {
    const ssm = (value) => `resource "aws_ssm_parameter" "origin_verify" {\n  value_wo = ${value}\n}`;
    const found = (value) => problems({ "serverless/ssm.tf": ssm(value) }).filter((x) => /SSM のパスワード/.test(x));
    assert.deepEqual(found("module.web_front.origin_secret"), []);
    assert.notDeepEqual(found("module.other.origin_secret"), []);
    assert.notDeepEqual(found("var.secret"), []);
  });
  it("EC2 の作り直しの条件に数えるのは、同じフォルダの SSM だけ（SC3-23。サーバーレスの SSM は EC2 と関係ない）", () => {
    const ec2 = `resource "aws_instance" "app" {\n  lifecycle {\n    replace_triggered_by = [aws_db_instance.main.id]\n  }\n}`;
    const ssm = `resource "aws_ssm_parameter" "origin_verify" {\n  value_wo = module.web_front.origin_secret\n}`;
    const found = (place) =>
      problems({ "infra/classic/ec2.tf": ec2, [place]: ssm }).filter((x) => /replace_triggered_by に aws_ssm_parameter\.origin_verify/.test(x));
    assert.deepEqual(found("infra/serverless/ssm.tf"), []);
    assert.equal(found("infra/classic/ssm.tf").length, 1);
  });
  it("サーバーレスの見本は通る", () => assert.deepEqual(problems({ [sl]: goodLambda }), []));
  for (const [name, text] of Object.entries(brokenLambda)) {
    it(`サーバーレス：${name}を見つける`, () =>
      assert.equal(problems({ [sl]: text }).length, 1, problems({ [sl]: text }).join("\n")));
  }
  it("従来型の場所では、サーバーレスの操作を許さない（ssm:GetParameter だけのまま）", () =>
    assert.ok(problems({ "classic/iam.tf": goodLambda }).length > 0));

  // T7 起動の手順（*.tftpl）：秘密の値を書かない
  const tpl = `#!/bin/bash
JWT_SECRET_KEY=$(aws ssm get-parameter --name "\${jwt_parameter}" --with-decryption --query Parameter.Value --output text)
POSTGRES_PASSWORD=$(aws ssm get-parameter --name "\${db_password_parameter}" --with-decryption --query Parameter.Value --output text)
export JWT_SECRET_KEY POSTGRES_PASSWORD
`;
  it("起動の手順の見本は通る", () => assert.deepEqual(templateProblems({ "u.tftpl": tpl }), []));
  const brokenTpl = {
    "秘密の値をそのまま書く": tpl.replace(/JWT_SECRET_KEY=\$\(aws ssm get-parameter[^\n]*/, "JWT_SECRET_KEY=abcdefabcdefabcdef"),
    "パスワードを変数から書く": tpl.replace(/POSTGRES_PASSWORD=\$\(aws ssm get-parameter[^\n]*/, "POSTGRES_PASSWORD=${db_password}"),
    ".env を書く": `${tpl}cat > /opt/app/.env <<EOF\nX=1\nEOF\n`,
    // KEY・TOKEN と小文字の名前も見る
    "KEY の名前の値を書く": `${tpl}docker run -e JWT_KEY=abc x\n`,
    "TOKEN の名前の値を書く": `${tpl}API_TOKEN=abc\n`,
    "小文字の名前の値を書く": `${tpl}db_password=abc\n`,
  };
  for (const [name, text] of Object.entries(brokenTpl)) {
    it(`起動の手順：${name}を見つける`, () => assert.equal(templateProblems({ "u.tftpl": text }).length, 1));
  }
  it("今の起動の手順に、決まりに反するものがない", () => {
    const t = readTemplates();
    assert.ok(Object.keys(t).length > 0, "infra/ に .tftpl がない");
    assert.deepEqual(templateProblems(t), []);
  });
});

// C2：文字列・heredoc の中の //・#・{ } を、コメントや波かっこと読み違えない
describe("Terraform の読み取り（C2）", () => {
  it("文字列の中の // と # はコメントではない（後ろの違反を見落とさない）", () => {
    const anyone = (text) => problems({ "x.tf": text }).filter((p) => p.includes("だれからでも"));
    const text = `resource "aws_vpc_security_group_ingress_rule" "r" {
  cidr_ipv4 = var.x == "#" ? "0.0.0.0/0" : "10.0.0.0/8"
  cidr_ipv6 = var.y == "//" ? "::/0" : null
}`;
    assert.equal(anyone(text).length, 1);
  });
  it("同じ行の文字列のあとの // と # はコメント", () => {
    const text = `resource "aws_vpc_security_group_ingress_rule" "db_from_app" {
  security_group_id            = aws_security_group.db.id # cidr_ipv4 = "0.0.0.0/0"
  referenced_security_group_id = aws_security_group.app.id // cidr_ipv6 = "::/0"
  ip_protocol                  = "tcp" /* "0.0.0.0/0" */
  from_port                    = 5432
  to_port                      = 5432
}`;
    assert.deepEqual(problems({ "x.tf": text }), []);
  });
  it("/* */ のコメントの中の言葉では止めない", () =>
    assert.deepEqual(problems({ "x.tf": `/* resource "aws_eip" "e" {} */\n` }), []));
  it("文字列の中の { } で、ブロックの切り出しがずれない", () => {
    const text = `resource "aws_ssm_parameter" "p" {
  description = "a } b"
  value = "x"
}`;
    assert.equal(problems({ "x.tf": text }).length, 1);
  });
  it("文字列の中の \${...} とその中の文字列で、ずれない", () => {
    const text = `resource "aws_ssm_parameter" "p" {
  description = "\${var.a == "}" ? "{" : "b"}"
  value = "x"
}`;
    assert.equal(problems({ "x.tf": text }).length, 1);
  });
  it("heredoc の中の { } # で、ずれない", () => {
    const text = `resource "aws_ssm_parameter" "p" {
  description = <<-EOT
    } # {
  EOT
  value = "x"
}`;
    assert.equal(problems({ "x.tf": text }).length, 1);
  });
  it("文字列の中の %{ } とその中の文字列で、ずれない", () => {
    const text = `resource "aws_ssm_parameter" "p" {
  description = "%{ if var.a == "}" }x%{ endif }"
  value = "x"
}`;
    assert.equal(problems({ "x.tf": text }).length, 1);
  });
  for (const escaped of ["$$" + "{", "%%{"]) {
    it(`${escaped} は文字のまま（式の始まりにしない）`, () => {
      // 正しく読めば、閉じの " で文字列が終わり、そのあとの # はコメント
      const text = `a = "${escaped}" # x`;
      const k = kinds(text);
      assert.equal(k[text.indexOf("#")], "x", k.join(""));
    });
  }
  it("文字列の中のエスケープした引用符で、文字列の終わりを読み違えない", () => {
    const text = `resource "aws_ssm_parameter" "p" {
  description = "a \\" } b"
  value = "x"
}`;
    assert.equal(problems({ "x.tf": text }).length, 1);
  });
});

/**
 * CI（Linux）と手元（Windows）の両方で、入れたプロバイダを lock file のハッシュで照合できるか。
 * h1 は展開したあとの中身のハッシュで、OS ごとに違う。Windows の h1 だけだと、CI の `init -lockfile=readonly` が
 * Linux の h1 を書き足せず、そのあとの validate・test が「チェックサムが合わない」で止まる。
 * 直し方：`terraform providers lock -platform=linux_amd64 -platform=windows_amd64`
 */
export const lockProblems = (text) => {
  const found = [];
  for (const m of text.matchAll(/provider\s+"([^"]+)"\s*\{([\s\S]*?)\n\}/g)) {
    const h1 = (m[2].match(/"h1:/g) ?? []).length;
    if (h1 < 2) found.push(`${m[1]}: h1 のハッシュが ${h1} 個（Linux と Windows の2つ以上が要る）`);
  }
  return found;
};

describe("プロバイダの lock file（SC3-19 PR 2）", () => {
  it("infra/classic の lock file に、各プロバイダの h1 が Linux と Windows の分ある", () => {
    const text = readFileSync(join(ROOT, "classic", ".terraform.lock.hcl"), "utf8");
    assert.ok(/provider\s+"/.test(text), "lock file にプロバイダがない");
    assert.deepEqual(lockProblems(text), []);
  });
  it("infra/modules/web_front の lock file に、各プロバイダの h1 が Linux と Windows の分ある（SC3-23。部品だけでテストを流すため）", () => {
    const text = readFileSync(join(ROOT, "modules", "web_front", ".terraform.lock.hcl"), "utf8");
    assert.ok(/provider\s+"/.test(text), "lock file にプロバイダがない");
    assert.deepEqual(lockProblems(text), []);
  });
  it("部品と、部品を使う2つの構成の lock file は、プロバイダの版が同じ（SC3-23 のレビュー1回目の4。部品のテストと実際に配る版をそろえる）", () => {
    const versions = (dir) =>
      Object.fromEntries(
        [...readFileSync(join(ROOT, dir, ".terraform.lock.hcl"), "utf8").matchAll(/provider\s+"([^"]+)"\s*\{\s*version\s*=\s*"([^"]+)"/g)].map((m) => [m[1], m[2]]),
      );
    const classic = versions("classic");
    assert.ok(Object.keys(classic).length > 0, "従来型の lock file から版を読めない");
    const front = versions(join("modules", "web_front"));
    assert.deepEqual(front, classic);
    // サーバーレスには、部品が使わないプロバイダ（archive）もあるので、部品が使うものだけを比べる
    const serverless = versions("serverless");
    assert.deepEqual(Object.fromEntries(Object.keys(front).map((name) => [name, serverless[name]])), front);
  });
  it("infra/serverless の lock file に、各プロバイダの h1 が Linux と Windows の分ある（SC3-22。CI の Linux で init が通らなかった）", () => {
    const text = readFileSync(join(ROOT, "serverless", ".terraform.lock.hcl"), "utf8");
    assert.ok(/provider\s+"/.test(text), "lock file にプロバイダがない");
    assert.deepEqual(lockProblems(text), []);
  });
  it("h1 が1つだけのプロバイダを見つける", () => {
    const text = `provider "registry.terraform.io/hashicorp/aws" {
  version = "6.74.0"
  hashes = [
    "h1:aaa=",
    "zh:bbb",
  ]
}
`;
    assert.equal(lockProblems(text).length, 1);
  });
});

describe("S3 ＋ CloudFront の決まり（SC3-20 の G1）", () => {
  const good = `
resource "aws_s3_bucket" "web" {
  bucket        = "ecu-sec-web-1"
  force_destroy = true
}
resource "aws_s3_bucket_public_access_block" "web" {
  bucket                  = aws_s3_bucket.web.id
  block_public_acls       = true
  block_public_policy     = true
  ignore_public_acls      = true
  restrict_public_buckets = true
}
resource "aws_cloudfront_distribution" "main" {
  enabled = true
  origin {
    origin_id = "web"
  }
}
resource "random_password" "origin_secret" {
  length = 48
}
`;
  const broken = {
    WAF: `${good}\nresource "aws_wafv2_web_acl" "w" {}`,
    "S3 の静的ウェブサイト": `${good}\nresource "aws_s3_bucket_website_configuration" "w" {}`,
    "S3 の ACL": `${good}\nresource "aws_s3_bucket_acl" "w" {}`,
    "S3 のバージョニング": `${good}\nresource "aws_s3_bucket_versioning" "w" {}`,
    "S3 のアクセスの記録": `${good}\nresource "aws_s3_bucket_logging" "w" {}`,
    "CloudFront のアクセスの記録": good.replace('origin_id = "web"\n  }', 'origin_id = "web"\n  }\n  logging_config {\n    bucket = "x"\n  }'),
    "公開を止める設定の false": good.replace("restrict_public_buckets = true", "restrict_public_buckets = false"),
    "公開を止める設定の書き忘れ": good.replace("  ignore_public_acls      = true\n", ""),
    "公開を止める設定のないバケット": `${good}\nresource "aws_s3_bucket" "other" {\n  bucket = "x"\n}`,
    // 記録に残る乱数の例外は、秘密のヘッダー（origin_secret）の1つだけ
    "ほかの名前の random_password": `${good}\nresource "random_password" "db" {\n  length = 16\n}`,
    // Terraform の名前には - も使える（\w だけで読むと素通りする）
    "- を含む名前の random_password": `${good}\nresource "random_password" "db-pass" {\n  length = 16\n}`,
    // 数が合っていても、公開を止める設定が別のバケットを指していれば見つける
    "公開を止める設定が別のバケットを指す": `${good}\nresource "aws_s3_bucket" "logs" {\n  bucket = "x"\n}\nresource "aws_s3_bucket_public_access_block" "logs" {\n  bucket                  = aws_s3_bucket.web.id\n  block_public_acls       = true\n  block_public_policy     = true\n  ignore_public_acls      = true\n  restrict_public_buckets = true\n}`,
  };
  it("見本の正しい書き方は通る", () => assert.deepEqual(problems({ "x.tf": good }), []));
  for (const [name, text] of Object.entries(broken)) {
    it(`${name}を見つける`, () => {
      assert.notEqual(text, good); // 置き換えが空振りしていない
      assert.equal(problems({ "x.tf": text }).length, 1, problems({ "x.tf": text }).join("\n"));
    });
  }
  it("今のファイルに、S3 のバケット・公開を止める設定・ディストリビューションがある（ないことで通らない）", () => {
    const text = Object.values(readTf()).map(code).join("\n");
    for (const type of ["aws_s3_bucket", "aws_s3_bucket_public_access_block", "aws_cloudfront_distribution"]) {
      assert.ok(blocks(text, type).length > 0, `${type} がない`);
    }
  });
});

// 同じ意味を別の形で書いても、決まりを通り抜けない（一覧：docs/test-plans/SC3-101.md）
describe("別の書き方で通り抜けない", () => {
  const CLASSIC = "classic/iam.tf";
  const SERVERLESS = "serverless/lambda.tf";
  const BOTH = [CLASSIC, SERVERLESS];
  const policy = (value) =>
    `resource "aws_iam_role_policy" "p" {\n  role = aws_iam_role.app.id\n  policy = ${value}\n}\n`;
  const doc = (statement, key = "Statement =") =>
    policy(`jsonencode({\n    Version = "2012-10-17"\n    ${key} ${statement}\n  })`);
  const stmt = (action, resource = "aws_ssm_parameter.db.arn", more = "") =>
    `{ Effect = "Allow", ${action}, Resource = [${resource}]${more} }`;
  const AUDIT = "aws_dynamodb_table.audit.arn";
  const CONDITION = ', Condition = { StringEquals = { "aws:RequestedRegion" = "ap-northeast-1" } }';
  const ok = stmt('Action = ["ssm:GetParameter"]');
  const count = (path, text, expected) => {
    const found = problems({ [path]: text });
    assert.equal(found.length, expected, found.join("\n") || "違反なし");
  };
  /** cases の1つずつ：[番号と説明, 置き場所の一覧, 中身, 違反の数] */
  const run = (cases) => {
    for (const [name, paths, text, expected] of cases)
      for (const path of paths) it(`${name}（${path}）：違反 ${expected}`, () => count(path, text, expected));
  };

  run([
    ["A1 許していない操作を文字列1つで", [CLASSIC], doc(`[${stmt('Action = "ssm:PutParameter"')}]`), 1],
    ["A2 許した操作を文字列1つで", [CLASSIC], doc(`[${stmt('Action = "ssm:GetParameter"')}]`), 0],
    ["A3 消す操作を文字列1つで", [SERVERLESS], doc(`[${stmt('Action = "dynamodb:DeleteItem"')}]`), 1],
    ["A4 監査ログの表の書き換えを文字列1つで", [SERVERLESS], doc(`[${stmt('Action = "dynamodb:UpdateItem"', AUDIT)}]`), 1],
    ["A5 許した操作を文字列1つで", [SERVERLESS], doc(`[${stmt('Action = "ssm:GetParameter"')}]`), 0],
    ["A6 Action が変数", BOTH, doc(`[${stmt("Action = var.actions")}]`), 1],
    ["A7 Action が関数", BOTH, doc(`[${stmt('Action = concat(["ssm:GetParameter"], var.more)')}]`), 1],
    ["A8 Action の配列の一部が変数", BOTH, doc(`[${stmt('Action = ["ssm:GetParameter", var.more]')}]`), 1],
    ["A8 監査ログの表の文で、配列の一部が変数", [SERVERLESS], doc(`[${stmt('Action = ["dynamodb:Query", var.more]', AUDIT)}]`), 1],
    ...["Action =", "Action :", '"Action" =', '"Action" :'].flatMap((key) => [
      [`A9 「${key}」で許していない操作`, [CLASSIC], doc(`[${stmt(`${key} ["ssm:PutParameter"]`)}]`), 1],
      [`A9 「${key}」で許した操作`, [CLASSIC], doc(`[${stmt(`${key} ["ssm:GetParameter"]`)}]`), 0],
    ]),
    ["A9 「\"Statement\" :」で許していない操作", [CLASSIC], doc(`[${stmt('"Action" : "ssm:PutParameter"')}]`, '"Statement" :'), 1],
    ["A9 「\"Statement\" :」で許した操作", [CLASSIC], doc(`[${ok}]`, '"Statement" :'), 0],
    ["A10 方針がファイル", BOTH, policy('file("p.json")'), 1],
    ["A10 方針が data", BOTH, policy("data.aws_iam_policy_document.x.json"), 1],
    ["A10 方針が local", BOTH, policy("local.p"), 1],
    ["A10 方針の中身が local", BOTH, policy("jsonencode(local.doc)"), 1],
    [
      "A10 方針が heredoc",
      BOTH,
      policy('<<-EOT\n    {"Statement":[{"Effect":"Allow","Action":["ssm:GetParameter"],"Resource":"x"}]}\n  EOT'),
      1,
    ],
    ["A11 文の1つに Action がない", BOTH, doc(`[${ok}, { Effect = "Allow", Resource = [aws_ssm_parameter.db.arn] }]`), 1],
    ["A11 文の1つに Action が2つ", BOTH, doc(`[${stmt('Action = ["ssm:GetParameter"], Action = ["ssm:GetParameter"]')}]`), 1],
    ["A12 文の並びを関数で足す", BOTH, doc(`concat([${ok}], local.more)`), 1],
    ["A12 文の並びの中に変数", BOTH, doc(`[${ok}, local.more]`), 1],
    ["A12 文の並びのあとに取り出しの式", BOTH, doc(`[${ok}][var.n]`), 1],
    ["A12 1つの文のあとに取り出しの式", BOTH, doc(`[${ok}[var.n]]`), 1],
    ["A13 監査ログの表の書き換えに条件を付ける", [SERVERLESS], doc(`[${stmt('Action = ["dynamodb:Query", "dynamodb:UpdateItem"]', AUDIT, CONDITION)}]`), 1],
    ["A13 監査ログの表の読み取りに条件を付ける", [SERVERLESS], doc(`[${stmt('Action = ["dynamodb:Query"]', AUDIT, CONDITION)}]`), 0],
    ["A14 角かっこなしの文で、許していない操作", BOTH, doc(stmt('Action = "ssm:PutParameter"')), 1],
    ["A14 角かっこなしの文で、許した操作", BOTH, doc(stmt('Action = "ssm:GetParameter"')), 0],
    ["A15 Action が空の配列", BOTH, doc(`[${stmt("Action = []")}]`), 1],
    ["A15 Action の一部が式", BOTH, doc(`[${stmt('Action = "${var.service}:GetParameter"')}]`), 1],
    ["A17 方針のあとに条件の式", BOTH, policy(`jsonencode({ Statement = [${ok}] }) == "" ? local.a : local.b`), 1],
    ["A17 文字列1つの Action のあとに条件の式", BOTH, doc(`[${stmt('Action = "ssm:GetParameter" == var.x ? var.a : var.b')}]`), 1],
    ["A17 配列の Action のあとに取り出しの式", BOTH, doc(`[${stmt('Action = ["ssm:GetParameter"][var.n]')}]`), 1],
    [
      "A17 Action が条件の中にだけある",
      BOTH,
      doc(`[{ Effect = "Allow", Resource = [aws_ssm_parameter.db.arn], Condition = { StringEquals = {\n Action = "ssm:GetParameter"\n } } }]`),
      1,
    ],
    ["A17 文が0個", BOTH, doc("[]"), 1],
    ["A18 Action と同じキーを、式で書いて足す", BOTH, doc(`[${stmt('Action = ["ssm:GetParameter"], (local.key) = ["ssm:PutParameter"]')}]`), 1],
    ["A18 Action と同じキーを、${…} の文字列で足す", BOTH, doc(`[${stmt('Action = ["ssm:GetParameter"], "${var.k}" = ["ssm:PutParameter"]')}]`), 1],
    ["A18 Statement と同じキーを、式で書いて足す", BOTH, doc(`[${ok}]\n    (local.key) = local.more`), 1],
    ["A16 方針を merge で足す", BOTH, policy(`jsonencode(merge({ Statement = [${ok}] }, local.more))`), 1],
  ]);

  // 同じブロックの3つの書き方。空の配列も、書き方を1つに決めているので止める
  const forms = (name) => ({
    "{ }": `${name} {\n    x = 1\n  }`,
    "= [{ }]": `${name} = [{ x = 1 }]`,
    dynamic: `dynamic "${name}" {\n    for_each = var.list\n    content {\n      x = 1\n    }\n  }`,
    "= []": `${name} = []`,
  });
  const inside = [
    ["B1〜B4・B9", "aws_security_group", ["ingress", "egress"]],
    ["B5・B6・B9", "aws_route_table", ["route"]],
    ["B7・B9", "aws_default_security_group", ["ingress", "egress"]],
    ["B7・B9", "aws_default_route_table", ["route"]],
    ["B8", "aws_iam_role", ["inline_policy"]],
    ["B8", "aws_cloudfront_distribution", ["logging_config"]],
  ];
  for (const [id, type, names] of inside)
    for (const name of names)
      for (const [form, text] of Object.entries(forms(name)))
        it(`${id} ${type} の ${name}（${form}）を見つける`, () =>
          count("x.tf", `resource "${type}" "r" {\n  a = 1\n  ${text}\n}\n`, 1));

  run([
    ["B10 引用符なしの dynamic", ["x.tf"], `resource "aws_security_group" "r" {\n  dynamic ingress {\n    for_each = [22]\n  }\n}\n`, 1],
    ["B10 引用符なしの resource", ["x.tf"], "resource aws_nat_gateway n {\n}\n", 1],
    ["B10 名前だけ引用符なしの resource", ["x.tf"], 'resource "aws_security_group" r {\n}\n', 1],
    ["C2 heredoc の中の resource という言葉", ["x.tf"], 'locals {\n  a = <<-EOT\n    resource x\n  EOT\n}\n', 0],
    [
      "C2 関係のないブロック・方針",
      ["x.tf"],
      `resource "aws_dynamodb_table" "t" {
  dynamic "attribute" {
    for_each = var.list
    content {
      name = attribute.value
    }
  }
}
resource "aws_lambda_function" "f" {
  logging_config {
    log_format = "Text"
  }
}
resource "aws_default_security_group" "d" {
  vpc_id = aws_vpc.main.id
}
resource "aws_iam_role" "r" {
  assume_role_policy = jsonencode({
    Statement = [{ Effect = "Allow", Action = "sts:AssumeRole", Principal = { Service = "ec2.amazonaws.com" } }]
  })
}
resource "aws_s3_bucket_policy" "b" {
  policy = jsonencode({
    Statement = [{ Effect = "Allow", Action = "s3:GetObject", Resource = "\${aws_s3_bucket.web.arn}/*" }]
  })
}
`,
      0,
    ],
  ]);
});

// 残りの抜け4つ（一覧：docs/test-plans/SC3-102.md）
describe("別の書き方で通り抜けない（残りの4つ）", () => {
  const CLASSIC = "classic/iam.tf";
  const SERVERLESS = "serverless/lambda.tf";
  const BOTH = [CLASSIC, SERVERLESS];
  const ADMIN = "arn:aws:iam::aws:policy/AdministratorAccess";
  const attach = (value) => `resource "aws_iam_role_policy_attachment" "a" {\n  role       = aws_iam_role.app.id\n  policy_arn = ${value}\n}\n`;
  const policy = (statements) =>
    `resource "aws_iam_role_policy" "p" {\n  role = aws_iam_role.app.id\n  policy = jsonencode({\n    Version = "2012-10-17"\n    Statement = [\n${statements}\n    ]\n  })\n}\n`;
  const stmt = (actions, resource) => `      { Effect = "Allow", Action = [${actions}], Resource = ${resource} },`;
  // 今の infra/serverless/lambda.tf と同じ形の4つの文
  const MAIN = stmt('"dynamodb:GetItem", "dynamodb:UpdateItem"', '[aws_dynamodb_table.main.arn, "${aws_dynamodb_table.main.arn}/index/GSI1", "${aws_dynamodb_table.main.arn}/index/GSI2"]');
  const AUDIT = stmt('"dynamodb:PutItem", "dynamodb:Query"', "[aws_dynamodb_table.audit.arn]");
  const SSM = stmt('"ssm:GetParameter"', "[aws_ssm_parameter.jwt_secret.arn, aws_ssm_parameter.origin_verify.arn]");
  const LOGS = stmt('"logs:CreateLogStream", "logs:PutLogEvents"', '["${aws_cloudwatch_log_group.api.arn}:*"]');
  const lambda = (...more) => policy([MAIN, AUDIT, SSM, LOGS, ...more].join("\n"));
  const count = (path, text, expected) => {
    const found = problems({ [path]: text });
    assert.equal(found.length, expected, found.join("\n") || "違反なし");
  };
  const run = (cases) => {
    for (const [name, paths, text, expected] of cases)
      for (const path of paths) it(`${name}（${path}）：違反 ${expected}`, () => count(path, text, expected));
  };

  run([
    // 1. policy_arn は、許した名前を値の全体として書いたときだけ通す
    ["P1 許した名前だけ", [CLASSIC], attach(`"${SSM_CORE}"`), 0],
    ["P2 条件の式で、許した名前が後ろ", [CLASSIC], attach(`var.admin ? "${ADMIN}" : "${SSM_CORE}"`), 1],
    ["P3 条件の式で、許した名前が前", [CLASSIC], attach(`var.ok ? "${SSM_CORE}" : "${ADMIN}"`), 1],
    ["P4 管理者の名前", [CLASSIC], attach(`"${ADMIN}"`), 1],
    ["P5 ${…} を前に足す", [CLASSIC], attach(`"\${var.prefix}${SSM_CORE}"`), 1],
    ["P5 local で渡す", [CLASSIC], attach("local.arn"), 1],
    [
      "P6 ほかの属性に許した名前がある",
      [CLASSIC],
      `resource "aws_iam_role_policy_attachment" "a" {\n  role       = aws_iam_role.app.id\n  policy_arn = "${ADMIN}"\n  # "${SSM_CORE}"\n  depends_on = [terraform_data.x] # "${SSM_CORE}"\n}\nresource "terraform_data" "x" {\n  input = "${SSM_CORE}"\n}\n`,
      1,
    ],
    [
      "P7 許した名前の行を heredoc の中に書く（レビューのあとに追加）",
      [CLASSIC],
      `resource "aws_iam_role_policy_attachment" "a" {\n  role       = aws_iam_role.app.id\n  policy_arn = "${ADMIN}"\n  lifecycle {\n    precondition {\n      condition     = true\n      error_message = <<EOT\npolicy_arn = "${SSM_CORE}"\nEOT\n    }\n  }\n}\n`,
      1,
    ],
    [
      "P7 許した名前の行を、いちばん外側の heredoc の中に書く（レビューのあとに追加）",
      [CLASSIC],
      `resource "aws_iam_role_policy_attachment" "a" {\n  role       = aws_iam_role.app.id\n  policy_arn = "${ADMIN}"\n  x = <<EOT\npolicy_arn = "${SSM_CORE}"\nEOT\n}\n`,
      1,
    ],
    [
      "P8 許した名前が外側にあり、heredoc の中に別の policy_arn の行がある（誤って止めない）",
      [CLASSIC],
      `resource "aws_iam_role_policy_attachment" "a" {\n  role       = aws_iam_role.app.id\n  policy_arn = "${SSM_CORE}"\n  lifecycle {\n    precondition {\n      condition     = true\n      error_message = <<EOT\npolicy_arn = "x"\nEOT\n    }\n  }\n}\n`,
      0,
    ],
    // 2. サーバーレスの方針の Resource は、決まった参照の形だけ
    ["R5 今の方針と同じ形", [SERVERLESS], lambda(), 0],
    [
      "R1 監査ログの表を名前の文字列で指して書き換える",
      [SERVERLESS],
      lambda(stmt('"dynamodb:UpdateItem"', '["${aws_dynamodb_table.main.arn}-audit"]')),
      1,
    ],
    ["R2 Resource が変数", [SERVERLESS], lambda(stmt('"dynamodb:GetItem"', "var.arns")), 1],
    ["R2 Resource が関数", [SERVERLESS], lambda(stmt('"dynamodb:GetItem"', "concat([aws_dynamodb_table.main.arn], var.more)")), 1],
    ["R3 許していない参照を1つ足す", [SERVERLESS], lambda(stmt('"dynamodb:GetItem"', "[aws_dynamodb_table.main.arn, aws_dynamodb_table.other.arn]")), 1],
    ["R4 角かっこなしの参照1つ", [SERVERLESS], lambda(stmt('"dynamodb:Query"', "aws_dynamodb_table.audit.arn")), 0],
    ["R6 Resource が空", [SERVERLESS], lambda(stmt('"dynamodb:GetItem"', "[]")), 1],
    ["R6 Resource がない", [SERVERLESS], lambda('      { Effect = "Allow", Action = ["dynamodb:GetItem"] },'), 1],
    ["R6 Resource のあとに取り出しの式", [SERVERLESS], lambda(stmt('"dynamodb:GetItem"', "[aws_dynamodb_table.main.arn][var.n]")), 1],
    // 従来型も、SSM のパラメータの参照だけ（レビューのあとにオーナーが範囲に足した。* を別の所の値から渡す書き方を止める）
    ["R7 従来型：SSM のパラメータの参照", [CLASSIC], policy(stmt('"ssm:GetParameter"', "[aws_ssm_parameter.db.arn, aws_ssm_parameter.jwt_secret.arn]")), 0],
    ["R7 従来型：参照1つを角かっこなしで", [CLASSIC], policy(stmt('"ssm:GetParameter"', "aws_ssm_parameter.db.arn")), 0],
    ["R8 従来型：Resource を local で渡す（local の中身が *）", [CLASSIC], `locals {\n  all = "*"\n}\n${policy(stmt('"ssm:GetParameter"', "[local.all]"))}`, 1],
    ["R8 従来型：Resource が変数", [CLASSIC], policy(stmt('"ssm:GetParameter"', "var.arns")), 1],
    ["R8 従来型：Resource が名前の文字列", [CLASSIC], policy(stmt('"ssm:GetParameter"', '["arn:aws:ssm:ap-northeast-1:111122223333:parameter/x"]')), 1],
    ["R8 従来型：Resource に DynamoDB の表", [CLASSIC], policy(stmt('"ssm:GetParameter"', "[aws_dynamodb_table.main.arn]")), 1],
    ["R8 従来型：Resource がない", [CLASSIC], policy('      { Effect = "Allow", Action = ["ssm:GetParameter"] },'), 1],
    // 4. 方針の文字列に \ があれば違反
    ["E1 Resource に \\u002a", BOTH, policy(stmt('"ssm:GetParameter"', '["\\u002a"]')), 1],
    ["E2 Action に \\u0050", BOTH, policy(stmt('"ssm:Get\\u0050arameter"', "[aws_ssm_parameter.db.arn]")), 1],
    ["E3 Resource に \\*", BOTH, policy(stmt('"ssm:GetParameter"', '["arn:aws:ssm:x:1:parameter/\\*"]')), 1],
    [
      "E5 条件の値に \\（ほかの決まりでは止まらない所）",
      BOTH,
      policy('      { Effect = "Allow", Action = ["ssm:GetParameter"], Resource = [aws_ssm_parameter.db.arn], Condition = { StringLike = { "ssm:x" = "a\\u002a" } } },'),
      1,
    ],
    ["E4 \\ のない方針", BOTH, policy(stmt('"ssm:GetParameter"', "[aws_ssm_parameter.db.arn]")), 0],
    ["C2 方針でないブロックの \\", ["x.tf"], 'locals {\n  a = "x\\\\y"\n}\nresource "aws_lambda_function" "f" {\n  description = "a\\"b"\n}\n', 0],
  ]);

  // 3. 印に - を含む heredoc を正しく読む（読み違えると、後ろのブロックが検査から消える）
  const after = 'resource "aws_instance" "app" {\n  key_name = "k"\n  lifecycle {\n    replace_triggered_by = [aws_db_instance.main.id]\n  }\n}\n';
  const heredoc = (open, close, body = '  { "a": "}" }') => `locals {\n  a = ${open}\n${body}\n${close}\n}\n${after}`;
  const sshKey = (text) => problems({ "x.tf": text }).filter((p) => p.includes("SSH の鍵の組"));
  it("H1 印に - を含む heredoc のあとのブロックを見逃さない", () =>
    assert.equal(sshKey(heredoc("<<END-POLICY", "END-POLICY")).length, 1));
  it("H1 印に - を含む heredoc の中の引用符1つは、後ろのブロックを隠さない", () =>
    assert.equal(sshKey(heredoc("<<END-POLICY", "END-POLICY", '  say "hi')).length, 1));
  it("H2 今まで読めていた印（END_POLICY・EOT）", () => {
    assert.equal(sshKey(heredoc("<<END_POLICY", "END_POLICY")).length, 1);
    assert.equal(sshKey(heredoc("<<EOT", "EOT")).length, 1);
  });
  it("H3 - や数字で始まる印は heredoc と読まない", () => {
    const k = kinds("a = <<-1X\nb\n");
    assert.equal(k[k.length - 2], "c");
  });
  it("H5 印に日本語の文字を使った heredoc のあとのブロックを見逃さない（2回目のレビューのあとに追加）", () => {
    assert.equal(sshKey(heredoc("<<終わり", "終わり", '  say "hi')).length, 1);
    assert.equal(sshKey(heredoc("<<-終わり-X", "  終わり-X", '  say "hi')).length, 1);
  });
  it("H4 前の空白を許す形（<<-）で、印に - を含む", () =>
    assert.equal(sshKey(heredoc("<<-END-POLICY", "    END-POLICY")).length, 1));
  it("H4 印に - を含む heredoc の中身は文字列", () => {
    const text = "a = <<END-X\n#y\nEND-X\nb = 1\n";
    const k = kinds(text);
    assert.equal(k[text.indexOf("#y")], "s");
    assert.equal(k[text.indexOf("b = 1")], "c");
  });
});
