// Terraform のファイルを、AWS につながずに確かめる（SC3-18。docs/test-plans/SC3-18.md の I4・I5）。
// 使い方：node --test tests/infra/
// 中身の値の確かめは infra/classic/tests/*.tftest.hcl（terraform test）。ここは「書いていないこと」を見る。
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = new URL("../../infra/", import.meta.url);

/** infra/ の下の .tf を全部読む（.terraform/ と tests/ は除く） */
const readTf = (dir = ROOT.pathname.replace(/^\/([A-Za-z]:)/, "$1")) => {
  const files = {};
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name !== ".terraform" && e.name !== "tests") Object.assign(files, readTf(p));
    } else if (e.name.endsWith(".tf")) files[p] = readFileSync(p, "utf8");
  }
  return files;
};

/** 行の終わりのコメント（# と //）を消す。文字列の中の # は今の書き方では使わない */
const code = (text) => text.replace(/(#|\/\/).*$/gm, "");

/** 1つの resource ブロックの中身（波かっこの対応で切り出す） */
const blocks = (text, type) => {
  const out = [];
  const re = new RegExp(`resource\\s+"${type}"\\s+"[^"]+"\\s*\\{`, "g");
  let m;
  while ((m = re.exec(text)) !== null) {
    let depth = 1;
    let i = re.lastIndex;
    for (; i < text.length && depth > 0; i++) {
      if (text[i] === "{") depth += 1;
      if (text[i] === "}") depth -= 1;
    }
    out.push(text.slice(re.lastIndex, i - 1));
  }
  return out;
};

// I4 費用ゼロのガードレール（CLAUDE.md）。IGW は Day 13 まで作らない
const FORBIDDEN = {
  aws_nat_gateway: "NAT Gateway（有料）",
  aws_eip: "Elastic IP（使っていない間も課金）",
  aws_secretsmanager_secret: "Secrets Manager（有料）",
  aws_internet_gateway: "IGW（Day 13 の ALB まで作らない）",
};

/** ファイルの中身から、決まりに反するものの一覧を返す */
export const problems = (files) => {
  const found = [];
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
      if (/^\s*value\s*=/m.test(b)) found.push(`${path}: SSM に value（記録に残る）`);
    }
    if (/resource\s+"random_password"/.test(text))
      found.push(`${path}: random_password の resource（記録に残る。ephemeral を使う）`);
    // 0.0.0.0/0・::/0 から受け付けない
    for (const b of blocks(text, "aws_vpc_security_group_ingress_rule")) {
      if (/0\.0\.0\.0\/0|::\/0/.test(b)) found.push(`${path}: だれからでも受け付ける規則`);
    }
  }
  return found;
};

describe("infra/ の Terraform の決まり（I4・I5）", () => {
  it("今のファイルに、決まりに反するものがない", () => {
    const files = readTf();
    assert.ok(Object.keys(files).length > 0, "infra/ に .tf がない");
    assert.deepEqual(problems(files), []);
  });

  // 見張りそのものの確かめ：1つずつ破ると、必ず見つかる
  const good = `
resource "aws_db_instance" "main" {
  password_wo = ephemeral.random_password.db.result
  tags = { a = "b" }
}
resource "aws_ssm_parameter" "p" {
  value_wo = ephemeral.random_password.db.result
}
resource "aws_vpc_security_group_ingress_rule" "r" {
  referenced_security_group_id = aws_security_group.app.id
}
`;
  const broken = {
    "NAT Gateway": `resource "aws_nat_gateway" "n" {}`,
    "Elastic IP": `resource "aws_eip" "e" {}`,
    "Secrets Manager": `resource "aws_secretsmanager_secret" "s" {}`,
    IGW: `resource "aws_internet_gateway" "i" {}`,
    "RDS の password": good.replace("password_wo =", "password ="),
    "Secrets Manager の管理": good.replace("tags =", "manage_master_user_password = true\n  tags ="),
    "SSM の value": good.replace("value_wo =", "value ="),
    "記録に残るパスワード": `resource "random_password" "db" {}`,
    "0.0.0.0/0": good.replace("referenced_security_group_id = aws_security_group.app.id", 'cidr_ipv4 = "0.0.0.0/0"'),
    "::/0": good.replace("referenced_security_group_id = aws_security_group.app.id", 'cidr_ipv6 = "::/0"'),
  };
  it("見本の正しい書き方は通る", () => assert.deepEqual(problems({ "x.tf": good }), []));
  for (const [name, text] of Object.entries(broken)) {
    it(`${name}を見つける`, () => assert.equal(problems({ "x.tf": text }).length, 1));
  }
  it("コメントの中の言葉では止めない", () =>
    assert.deepEqual(problems({ "x.tf": `# resource "aws_nat_gateway" は作らない\n${good}` }), []));
});
