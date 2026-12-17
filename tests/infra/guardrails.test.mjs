// Terraform のファイルを、AWS につながずに確かめる（SC3-18。docs/test-plans/SC3-18.md の I4・I5）。
// 使い方：node --test tests/infra/
// 中身の値の確かめは infra/classic/tests/*.tftest.hcl（terraform test）。ここは「書いていないこと」を見る。
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// 空白・日本語を含むパスでも壊れないよう、URL の表記ではなくファイルのパスにする（レビュー1回目）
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
 * 1文字ずつの種類を返す："c"＝コード、"s"＝文字列・heredoc の中、"x"＝コメント（SC3-71 の C2）。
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
        // $${ と %%{ は「文字としての ${・%{」（レビュー2回目（PR 2））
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
      const m = /^<<-?([A-Za-z_][A-Za-z0-9_]*)[ \t]*\r?\n/.exec(text.slice(i));
      if (!m) {
        i += 1;
        continue;
      }
      // 終わりの印だけの行まで（前の空白は許す）を文字列として扱う
      const endRe = new RegExp(`^[ \\t]*${m[1]}[ \\t]*\\r?$`, "m");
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

// I4 費用ゼロのガードレール（CLAUDE.md）。IGW は SC3-19 から1つだけ（下で数える）
const FORBIDDEN = {
  aws_nat_gateway: "NAT Gateway（有料）",
  aws_eip: "Elastic IP（使っていない間も課金）",
  aws_secretsmanager_secret: "Secrets Manager（有料）",
  // 練習用の IAM ユーザー・鍵は Claude からは作らない（CLAUDE.md の費用ゼロのガードレール）
  aws_iam_user: "IAM ユーザー（Terraform で作らない）",
  aws_iam_access_key: "IAM のアクセスキー（Terraform で作らない）",
  // G1（SC3-20）：S3 ＋ CloudFront で使わないもの
  aws_wafv2_web_acl: "WAF（月 5 ドルから。IP の制限は CloudFront の関数で行う）",
  aws_s3_bucket_website_configuration: "S3 の静的ウェブサイト（CloudFront を通らずに公開される。OAC も使えない）",
  aws_s3_bucket_acl: "S3 の ACL（公開の入口になる。バケットポリシーだけで許す）",
  aws_s3_bucket_versioning: "S3 のバージョニング（古い版が残り、消し残しになる）",
  aws_s3_bucket_logging: "S3 のアクセスの記録（記録が溜まり、消し残しになる）",
};

// T3 SG の規則の表（SC3-19）。どの SG に、どの名前の規則を置いてよいか。ここにない規則は止める
// （規則を足すときは、この表と infra/classic/tests の相手・番号の確かめを一緒に直す）
const ALLOWED_RULES = {
  ingress: {
    db: ["db_from_app", "db_from_admin_shell"],
    app: ["app_from_alb"],
    alb: ["alb_from_cloudfront"], // SC3-20：CloudFront の出口の一覧からだけ（オーナーの IP は関数で見る）
  },
  egress: {
    app: ["app_to_db", "app_https"],
    alb: ["alb_to_app"],
    admin_shell: ["admin_shell_to_db"],
  },
};
const SSM_CORE = "arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore";
// サーバーレスの Lambda が使ってよい操作（backend/app/dynamo_repository.py が呼ぶものと、鍵・ログ。SC3-22）。
// 消す（DeleteItem）・全件読み（Scan）・ログの置き場所の作成（CreateLogGroup）は入れない
const SERVERLESS_ACTIONS = [
  '"dynamodb:GetItem"',
  '"dynamodb:BatchGetItem"', // 利用者の一覧で、ログインを止められている人をまとめて読む（SC3-92。本体の表だけ）
  '"dynamodb:Query"',
  '"dynamodb:PutItem"',
  '"dynamodb:UpdateItem"',
  '"dynamodb:ConditionCheckItem"', // 取引の中で「版が読んだ時のままか」だけを確かめる（共有のロックの代わり）
  '"ssm:GetParameter"',
  '"logs:CreateLogStream"',
  '"logs:PutLogEvents"',
];

/** ファイルの中身から、決まりに反するものの一覧を返す */
export const problems = (files) => {
  const found = [];
  // RDS のパスワードに使う「その場だけの値」（どのファイルに書いても見つける）
  const dbSecrets = Object.values(files)
    .flatMap((raw) => blocks(code(raw), "aws_db_instance"))
    .map((b) => /^\s*password_wo\s*=\s*(ephemeral\.random_password\.\w+)\.result/m.exec(b)?.[1])
    .filter(Boolean);
  // RDS にパスワードを渡しているのに、出どころ（その場だけの値）が読めない書き方は止める
  // （読めないと、下の「SSM を RDS のあとに書く」の確かめが素通りになる。レビュー1回目（PR 2））
  for (const [path, raw] of Object.entries(files)) {
    for (const b of blocks(code(raw), "aws_db_instance")) {
      if (
        /^\s*password_wo\s*=/m.test(b) &&
        !/^\s*password_wo\s*=\s*ephemeral\.random_password\.\w+\.result\s*$/m.test(b)
      )
        found.push(`${path}: RDS の password_wo は ephemeral.random_password.<名前>.result で直に書く`);
    }
  }
  // IGW は全部のファイルで1つだけ（レビュー2回目（PR 2）。ファイルごとに数えると、別のファイルの2つ目を見逃す）
  const igwCount = Object.values(files).reduce(
    (n, raw) => n + blocks(code(raw), "aws_internet_gateway").length,
    0,
  );
  if (igwCount > 1) found.push(`infra: IGW が ${igwCount} 個（1つだけにする）`);
  // 書き込みだけの値を持つ SSM（鍵を作り直すと値が変わる）。同じフォルダ（1つの構成）の中だけを見る
  const secretParams = (dir) =>
    Object.entries(files)
      .filter(([path]) => dirname(path) === dir)
      .flatMap(([, raw]) =>
        named(code(raw), "aws_ssm_parameter")
          .filter(({ body }) => /^\s*value_wo\s*=/m.test(body))
          .map(({ name }) => name),
      );
  for (const [path, raw] of Object.entries(files)) {
    const text = code(raw);
    for (const [type, why] of Object.entries(FORBIDDEN)) {
      if (new RegExp(`resource\\s+"${type}"`).test(text)) found.push(`${path}: ${why}`);
    }
    // I5 記録（state）に残る書き方を使わない
    for (const b of blocks(text, "aws_db_instance")) {
      if (/^\s*password\s*=/m.test(b)) found.push(`${path}: RDS に password（記録に残る）`);
      if (/^\s*manage_master_user_password\s*=\s*true/m.test(b))
        found.push(`${path}: manage_master_user_password（Secrets Manager）`);
    }
    for (const b of blocks(text, "aws_ssm_parameter")) {
      // insecure_value も記録に平文で残る（レビュー2回目）
      if (/^\s*(insecure_)?value\s*=/m.test(b))
        found.push(`${path}: SSM に value・insecure_value（記録に残る）`);
    }
    // 例外は CloudFront が付ける秘密のヘッダー（SC3-20 の D3。サーバーレスは API が確かめる。SC3-23）の1つだけ：CloudFront の custom_header と ALB の規則の
    // values には書き込みだけの引数がなく、ephemeral の値を渡せない（値はどう作っても state に残る）。
    // ダミーのデータを守る「自分の CloudFront から来たか」の印で、DB・JWT の鍵のような中身の鍵ではない
    // 名前は "…" の中を全部読む（Terraform の名前には - も使える。レビュー2回目）
    for (const m of text.matchAll(/resource\s+"random_password"\s+"([^"]+)"/g)) {
      if (m[1] !== "origin_secret")
        found.push(`${path}: random_password の resource（記録に残る。ephemeral を使う）`);
    }
    // 0.0.0.0/0・::/0 から受け付けない
    for (const b of blocks(text, "aws_vpc_security_group_ingress_rule")) {
      if (/0\.0\.0\.0\/0|::\/0/.test(b)) found.push(`${path}: だれからでも受け付ける規則`);
    }
    // SG の規則は、上の1つの書き方だけにする（ほかの書き方は上の確かめを通り抜けるため。レビュー1回目）
    if (/resource\s+"aws_security_group_rule"/.test(text))
      found.push(`${path}: aws_security_group_rule（規則は aws_vpc_security_group_*_rule で書く）`);
    for (const b of blocks(text, "aws_security_group")) {
      if (/^\s*(ingress|egress)\s*\{/m.test(b))
        found.push(`${path}: SG の中に書いた規則（規則は aws_vpc_security_group_*_rule で書く）`);
    }
    // IGW は1つだけ（SC3-19。count・for_each で増やさない。数は上で全部のファイルをまとめて数える）
    for (const b of blocks(text, "aws_internet_gateway")) {
      if (/^\s*(count|for_each)\s*=/m.test(b)) found.push(`${path}: IGW を count・for_each で増やせる`);
    }
    // T8 経路：経路表の中に経路を書かない。0.0.0.0/0 などの経路はパブリックの経路表にだけ置く
    for (const b of blocks(text, "aws_route_table")) {
      if (/^\s*route\s*\{/m.test(b)) found.push(`${path}: 経路表の中に書いた経路（aws_route で書く）`);
    }
    for (const b of blocks(text, "aws_route")) {
      if (!/^\s*route_table_id\s*=\s*aws_route_table\.public\.id\s*$/m.test(b))
        found.push(`${path}: パブリックの経路表でない経路表への経路（RDS のサブネットが外に出うる）`);
    }
    // T3 SG の規則：表にあるものだけ。受け付けは TCP で、番号を書き、22 番を含まない
    for (const dir of ["ingress", "egress"]) {
      for (const { name, body } of named(text, `aws_vpc_security_group_${dir}_rule`)) {
        const sg = /^\s*security_group_id\s*=\s*aws_security_group\.(\w+)\.id\s*$/m.exec(body)?.[1];
        if (!sg || !(ALLOWED_RULES[dir][sg] ?? []).includes(name)) {
          found.push(`${path}: SG の規則の表にない ${dir}（${sg ?? "SG が分からない"} の ${name}）`);
          continue;
        }
        if (dir !== "ingress") continue;
        const from = /^\s*from_port\s*=\s*(\d+)\s*$/m.exec(body)?.[1];
        const to = /^\s*to_port\s*=\s*(\d+)\s*$/m.exec(body)?.[1];
        if (!/^\s*ip_protocol\s*=\s*"tcp"\s*$/m.test(body) || from === undefined || to === undefined)
          found.push(`${path}: 受け付けの ${name} は TCP で、番号を数で書く`);
        else if (Number(from) <= 22 && 22 <= Number(to))
          found.push(`${path}: 受け付けの ${name} が 22 番（SSH）を含む。入るのは Session Manager`);
      }
    }
    // GitHub の URL はファイルに置かず、plan のときに渡す（ログイン名が人の名前を含みうる。CLAUDE.md の
    // 「人の名前を書かない」。レビュー2回目（PR 2））。文字列の中を見るので、コメントを消した text で探す
    if (/"https:\/\/github\.com\/[^"]+"/.test(text))
      found.push(`${path}: GitHub の URL（-var で渡す）`);
    // T4 EC2 に SSH の鍵の組を付けない（入るのは Session Manager）
    for (const b of blocks(text, "aws_instance")) {
      if (/^\s*key_name\s*=/m.test(b)) found.push(`${path}: EC2 に SSH の鍵の組（key_name）`);
      // 秘密の値は最初の起動でだけ読むので、鍵か RDS が変わったら EC2 を作り直す（レビュー1回目（PR 2））
      const triggers = /replace_triggered_by\s*=\s*\[([^\]]*)\]/.exec(b)?.[1] ?? "";
      const needed = ["aws_db_instance.main.id", ...secretParams(dirname(path)).map((n) => `aws_ssm_parameter.${n}`)];
      const missing = needed.filter((n) => !new RegExp(`(^|[\\s,])${n.replaceAll(".", "\\.")}\\s*(,|$)`).test(triggers));
      if (missing.length > 0)
        found.push(`${path}: 鍵や RDS が変わっても EC2 が作り直されない（replace_triggered_by に ${missing.join("・")} がない）`);
    }
    // T5 IAM：自分で書く方針は ssm:GetParameter だけ。管理ポリシーは Session Manager のものだけ
    // サーバーレス（infra/serverless/。SC3-22）の Lambda は、API が使う操作だけを許す
    const serverless = /(^|[\\/])serverless[\\/]/.test(path);
    for (const b of blocks(text, "aws_iam_role_policy")) {
      // ログの置き場所の中の流れ（log stream）を指す「:*」だけは、サーバーレスで許す（名前は Lambda が付ける）
      const checked = serverless ? b.replaceAll(/"\$\{aws_cloudwatch_log_group\.\w+\.arn\}:\*"/g, '"LOG_STREAMS"') : b;
      if (/"\*"|ssm:\*|"kms:|"iam:/.test(checked)) found.push(`${path}: IAM の方針に * ・ssm:* ・kms・iam`);
      // ワイルドカード（ssm:Get* など）・Not で始まる書き方・GetParameter でない action も止める（レビュー2回目（PR 2））
      else if (/\*|\bNot(Action|Resource|Principal)\b/.test(checked))
        found.push(`${path}: IAM の方針にワイルドカードか NotAction などがある`);
      else if (serverless) {
        const actions = [...checked.matchAll(/\bAction\s*=\s*\[([^\]]*)\]/g)].flatMap((m) =>
          m[1].split(",").map((a) => a.trim()).filter(Boolean),
        );
        const extra = actions.filter((a) => !SERVERLESS_ACTIONS.includes(a));
        if (extra.length > 0) found.push(`${path}: Lambda の役割に、API が使わない操作（${extra.join("・")}）`);
        // 監査ログの表（L4）を相手にする文は、追加（PutItem）と読み取り（Query）だけ。
        // 一覧で見るだけでは、本体の表のための操作が監査ログの表に付いても通るので、文ごとに見る
        const statements = checked.replaceAll(/\$\{([^}]*)\}/g, "$1").match(/\{[^{}]*\}/g) ?? [];
        for (const s of statements.filter((x) => /aws_dynamodb_table\.audit\b/.test(x))) {
          const acts = [...s.matchAll(/\bAction\s*=\s*\[([^\]]*)\]/g)].flatMap((m) =>
            m[1].split(",").map((a) => a.trim()).filter(Boolean),
          );
          const bad = acts.filter((a) => !['"dynamodb:PutItem"', '"dynamodb:Query"'].includes(a));
          if (bad.length > 0)
            found.push(`${path}: 監査ログの表に、追加と読み取りのほかの操作（${bad.join("・")}）`);
        }
      } else
        for (const m of b.matchAll(/\bAction\s*=\s*\[([^\]]*)\]/g)) {
          if (m[1].trim() !== '"ssm:GetParameter"')
            found.push(`${path}: IAM の方針の action は ssm:GetParameter だけ`);
        }
    }
    // 管理ポリシー・方針を、ほかの付け方で付けない（下の確かめを通り抜けるため。レビュー2回目（PR 2））
    for (const type of [
      "aws_iam_policy_attachment",
      "aws_iam_role_policies_exclusive",
      "aws_iam_role_policy_attachments_exclusive",
      "aws_iam_policy",
    ]) {
      if (blocks(text, type).length > 0) found.push(`${path}: ${type}（役割への付け方は2つだけにする）`);
    }
    for (const b of blocks(text, "aws_iam_role")) {
      if (/^\s*(managed_policy_arns\s*=|inline_policy\s*\{)/m.test(b))
        found.push(`${path}: 役割の中に書いた方針・管理ポリシー`);
    }
    // 起動の手順は .tftpl に書き、templatefile で読む（.tf に直に書くと、下の秘密の値の確かめを通り抜ける）
    for (const b of blocks(text, "aws_instance")) {
      if (/^\s*user_data(_base64)?\s*=/m.test(b) && !/^\s*user_data\s*=\s*local\.user_data\s*$/m.test(b))
        found.push(`${path}: 起動の手順は local.user_data（.tftpl）で渡す`);
    }
    for (const b of blocks(text, "aws_iam_role_policy_attachment")) {
      if (!b.includes(`"${SSM_CORE}"`)) found.push(`${path}: AmazonSSMManagedInstanceCore でない管理ポリシー`);
    }
    // RDS と SSM のパスワードをずらさない（レビュー1回目）。
    // 当てるのは、RDS のパスワードと同じ「その場だけの値」を使う SSM だけ（SC3-19 の T6。
    // JWT の鍵のように RDS と関係のない値には当てない。名前ではなく値の出どころで見る）
    for (const b of blocks(text, "aws_ssm_parameter")) {
      const source = /^\s*value_wo\s*=\s*(ephemeral\.random_password\.\w+)\.result/m.exec(b)?.[1];
      if (!/^\s*value_wo\s*=/m.test(b)) continue;
      if (source !== undefined && !dbSecrets.includes(source)) continue;
      // CloudFront を通った印（SC3-23）。RDS と関係のない値。書き方が完全に同じものだけを外す
      if (/^\s*value_wo\s*=\s*module\.web_front\.origin_secret\s*$/m.test(b)) continue;
      if (!/depends_on\s*=\s*\[\s*aws_db_instance\.main\s*\]/.test(b))
        found.push(`${path}: SSM のパスワードを RDS より先に書きうる（depends_on がない）`);
      if (!/replace_triggered_by\s*=\s*\[\s*aws_db_instance\.main\.id\s*\]/.test(b))
        found.push(`${path}: RDS を作り直しても SSM のパスワードが古いまま（replace_triggered_by がない）`);
    }
    // G1（SC3-20）：CloudFront のアクセスの記録は S3 に溜まり、消し残しと費用になる
    for (const b of blocks(text, "aws_cloudfront_distribution")) {
      if (/^\s*logging_config\s*\{/m.test(b)) found.push(`${path}: CloudFront のアクセスの記録（logging_config）`);
    }
    // S3 の公開を止める4つは、どれも true で書く（false・書き忘れは公開の入口になる）
    for (const b of blocks(text, "aws_s3_bucket_public_access_block")) {
      for (const key of ["block_public_acls", "block_public_policy", "ignore_public_acls", "restrict_public_buckets"]) {
        if (!new RegExp(`^\\s*${key}\\s*=\\s*true\\s*$`, "m").test(b))
          found.push(`${path}: S3 の公開を止める設定 ${key} が true でない`);
      }
    }
  }
  // S3 のバケットごとに、そのバケットを指す公開を止める設定があるか（全部のファイルで見る）。
  // 数だけでは、2つの設定が同じバケットを指すと見逃す（レビュー2回目）
  const all = (type) => Object.values(files).flatMap((raw) => named(code(raw), type));
  const blocked = new Set(
    all("aws_s3_bucket_public_access_block")
      .map(({ body }) => /^\s*bucket\s*=\s*aws_s3_bucket\.([\w-]+)\.id\s*$/m.exec(body)?.[1])
      .filter(Boolean),
  );
  for (const { name } of all("aws_s3_bucket")) {
    if (!blocked.has(name))
      found.push(`S3 のバケット ${name} に、公開を止める設定（aws_s3_bucket_public_access_block）がない`);
  }
  return found;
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
 * T7 起動の手順（user_data。EC2 の画面で読める）に秘密の値を書かない（SC3-19）。
 * PASSWORD・SECRET を名前に含む変数は、SSM から読む形（=$(aws ssm get-parameter …）だけ。
 * .env のファイルも作らない（起動の手順で秘密の値をファイルに書き出さない。Docker のコンテナの設定には残る：user_data.sh.tftpl の限界）
 */
export const templateProblems = (files) => {
  const found = [];
  for (const [path, text] of Object.entries(files)) {
    for (const line of text.split(/\r?\n/)) {
      // KEY・TOKEN と小文字の名前も見る（レビュー2回目（PR 2））
      const m = /\b\w*(PASSWORD|SECRET|TOKEN|KEY)\w*=(.*)$/i.exec(line);
      if (m && !m[2].startsWith("$(aws ssm get-parameter "))
        found.push(`${path}: 秘密の値を SSM から読まずに書いている（${line.trim().slice(0, 40)}）`);
    }
    if (/\.env\b/.test(text)) found.push(`${path}: .env のファイルを作る`);
  }
  return found;
};

/** provider "aws" に、全部のリソースに付ける札（default_tags）があるか（I6。レビュー1回目） */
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

// SC3-19（T3・T5・T6・T7・T8）：ALB・EC2・IAM を足したあとの決まり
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
    // レビュー1回目（PR 2）：鍵や RDS が変わっても EC2 が古い値のまま動かないように
    "EC2 が鍵の作り直しで作り直されない": `${good}\nresource "aws_instance" "app" {\n  ami = "x"\n}`,
    "EC2 が JWT の鍵の作り直しで作り直されない": `${good}\nresource "aws_instance" "app" {\n  lifecycle {\n    replace_triggered_by = [aws_db_instance.main.id, aws_ssm_parameter.db]\n  }\n}`,
    // レビュー1回目（PR 2）：RDS のパスワードを別の書き方にしたら、出どころが分からないとして止める
    "RDS のパスワードを local で渡す": good.replace(
      "password_wo = ephemeral.random_password.db.result",
      "password_wo = local.db_pw",
    ),
    "IAM ユーザー": `${good}\nresource "aws_iam_user" "u" {}`,
    // レビュー2回目（PR 2）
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
    // レビュー2回目（PR 2）：GitHub の URL（ログイン名＝人の名前を含みうる）をファイルに置かない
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

  // T5（サーバーレス。SC3-22）：Lambda の役割は、API が使う操作だけ。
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
    // 操作は全部の文を合わせた一覧では許されていても、監査ログの表に付けたら止める（L4。レビュー1回目の指摘1）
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
    // レビュー2回目（PR 2）：KEY・TOKEN と小文字の名前も見る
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

// C2（SC3-71）：文字列・heredoc の中の //・#・{ } を、コメントや波かっこと読み違えない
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
  // レビュー2回目（PR 2）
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
 * CI（Linux）と手元（Windows）の両方で、入れたプロバイダを lock file のハッシュで照合できるか（SC3-19 PR 2 の CI の失敗）。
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
    // レビュー2回目：Terraform の名前には - も使える（\w だけで読むと素通りする）
    "- を含む名前の random_password": `${good}\nresource "random_password" "db-pass" {\n  length = 16\n}`,
    // レビュー2回目：数が合っていても、公開を止める設定が別のバケットを指していれば見つける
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
