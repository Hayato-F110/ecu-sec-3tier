// SC3-23：画面と API の入口の部品（infra/modules/web_front）に移したときの決まり。
// 中身の値の確かめは infra/modules/web_front/tests/web_front.tftest.hcl（terraform test）。ここは書き漏れを見る。
// 流し方：node --test tests/infra/
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const INFRA = fileURLToPath(new URL("../../infra/", import.meta.url));

// 部品へ移した資源（SC3-20 で従来型の根に作っていたもの）。moved がないと、次の apply で消して作り直しになる
export const MOVED = [
  "aws_s3_bucket.web",
  "aws_s3_bucket_public_access_block.web",
  "aws_s3_bucket_policy.web",
  "aws_cloudfront_origin_access_control.web",
  "aws_cloudfront_function.api_viewer",
  "aws_cloudfront_function.web_viewer",
  "aws_cloudfront_response_headers_policy.security",
  "random_password.origin_secret",
  "aws_cloudfront_distribution.main",
];

/** .tf の文字から moved の from → to を読む（# と // の行は除く） */
export const movedPairs = (text) => {
  const plain = text
    .split("\n")
    .filter((l) => !/^\s*(#|\/\/)/.test(l))
    .join("\n");
  const pairs = {};
  for (const m of plain.matchAll(/moved\s*\{([^}]*)\}/g)) {
    const from = m[1].match(/from\s*=\s*([\w.]+)/)?.[1];
    const to = m[1].match(/to\s*=\s*([\w.]+)/)?.[1];
    if (from && to) pairs[from] = to;
  }
  return pairs;
};

/** 足りない moved を並べる */
export const movedProblems = (text, list = MOVED) =>
  list.filter((a) => movedPairs(text)[a] !== `module.web_front.${a}`).map((a) => `${a} の moved がない（module.web_front.${a} へ）`);

const readDir = (dir) =>
  readdirSync(dir)
    .filter((n) => n.endsWith(".tf"))
    .map((n) => readFileSync(join(dir, n), "utf8"))
    .join("\n");

describe("部品へ移した資源の moved（SC3-23）", () => {
  it("従来型に、移した9つの資源すべての moved がある", () => {
    assert.deepEqual(movedProblems(readDir(join(INFRA, "classic"))), []);
  });
  it("従来型の根には、移した資源を残さない（二重に作らない）", () => {
    const text = readDir(join(INFRA, "classic"));
    for (const a of MOVED) {
      const [type, name] = a.split(".");
      assert.doesNotMatch(text, new RegExp(`^resource\\s+"${type}"\\s+"${name}"`, "m"), a);
    }
  });
  it("1つ足りないと見つける", () => {
    const text = MOVED.slice(1)
      .map((a) => `moved {\n  from = ${a}\n  to   = module.web_front.${a}\n}`)
      .join("\n");
    assert.deepEqual(movedProblems(text), [`${MOVED[0]} の moved がない（module.web_front.${MOVED[0]} へ）`]);
  });
  it("行き先が違う・書き消した moved は数えない", () => {
    assert.equal(movedProblems(`moved {\n  from = aws_s3_bucket.web\n  to   = module.other.aws_s3_bucket.web\n}`, ["aws_s3_bucket.web"]).length, 1);
    assert.equal(movedProblems(`# moved {\n#  from = aws_s3_bucket.web\n#  to   = module.web_front.aws_s3_bucket.web\n# }`, ["aws_s3_bucket.web"]).length, 1);
  });
});
