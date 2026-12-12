// SC3-20 の F1・F2：CloudFront Functions（端の拠点で動く小さな関数）の中身のテスト。
// infra/modules/web_front/functions/*.js（SC3-23 で部品へ移した）は Terraform の templatefile で「${owner_ip}」にオーナーの IP を埋めて配る。
// ここでは同じように IP を埋めて、関数を呼んで確かめる（AWS にはつながない）。
// 書き方：https://docs.aws.amazon.com/AmazonCloudFront/latest/DeveloperGuide/functions-event-structure.html
// 流し方：node --test tests/infra/
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, test } from "node:test";

const OWNER = "203.0.113.10"; // 文書用の IP の範囲（RFC 5737）
const dir = new URL("../../infra/modules/web_front/functions/", import.meta.url);

/** templatefile と同じく ${owner_ip} を埋め、handler を取り出す */
const load = (name, ip = OWNER) => {
  const source = readFileSync(new URL(name, dir), "utf8");
  assert.equal(source.split("${owner_ip}").length, 2, `${name} の \${owner_ip} は1か所`);
  // 関数のコードはリポジトリの中のファイルで、テストの中だけで動かす
  return new Function(`${source.replace("${owner_ip}", ip)}\nreturn handler;`)();
};

const event = (ip, uri = "/") => ({
  viewer: { ip },
  request: { method: "GET", uri, headers: {}, querystring: {}, cookies: {} },
});

const FUNCTIONS = ["api-viewer.js", "web-viewer.js"];

describe("F1 オーナーの IP と完全に一致するときだけ通す（2つの関数の両方）", () => {
  for (const name of FUNCTIONS) {
    test(`${name}：オーナーの IP は通す（要求をそのまま返す）`, () => {
      const handler = load(name);
      const out = handler(event(OWNER, "/api/health"));
      assert.equal(out.statusCode, undefined);
      assert.ok(out.uri.startsWith("/"));
    });

    for (const ip of [
      "203.0.113.11", // 隣（最後の数字が違う）
      "203.0.113.100", // 同じ頭（前方一致の誤りを見つける）
      "203.0.113.1", // 頭だけ同じ
      "2001:db8::10", // IPv6
      "", // 空
      "10.0.0.1", // 内部の範囲
    ]) {
      test(`${name}：${ip || "（空）"} は 403`, () => {
        const out = load(name)(event(ip, "/api/health"));
        assert.equal(out.statusCode, 403);
        assert.equal(out.uri, undefined); // 要求ではなく応答を返す
      });
    }

    test(`${name}：viewer がない要求も 403（例外で落ちない）`, () => {
      const out = load(name)({ request: { uri: "/", headers: {} } });
      assert.equal(out.statusCode, 403);
    });
  }
});

describe("F2 画面用の関数：画面の中の住所を /index.html に読み替える", () => {
  const web = load("web-viewer.js");
  // 画面のファイルは index.html と /assets/ の下だけ（frontend に public のフォルダはない）。
  // 住所に「.」があっても画面の住所なら読み替える（レビュー2回目。S3 の 403 の XML が出ないように）
  for (const uri of ["/", "/ecus/3", "/ecus/3/", "/matrix", "/matrix/ecus/12", "/ecus/v1.2", "/users/a.b", "/favicon.ico"]) {
    test(`${uri} は /index.html`, () => {
      assert.equal(web(event(OWNER, uri)).uri, "/index.html");
    });
  }
  for (const uri of ["/index.html", "/assets/x.js", "/assets/x", "/assets/"]) {
    test(`${uri} はそのまま`, () => {
      assert.equal(web(event(OWNER, uri)).uri, uri);
    });
  }

  test("API 用の関数は、末尾のスラッシュだけを外す（それ以外の住所は変えない）", () => {
    const api = load("api-viewer.js");
    for (const uri of ["/api/ecus", "/api/ecus/3", "/api/matrix.csv"]) {
      assert.equal(api(event(OWNER, uri)).uri, uri);
    }
    // API が「スラッシュを外した住所」へ転送すると、CloudFront → ALB が HTTP なので転送先が http:// になる
    // （レビュー1回目）。拠点で先に外し、API に転送を出させない
    for (const [uri, want] of [
      ["/api/ecus/", "/api/ecus"],
      ["/api/ecus/3/", "/api/ecus/3"],
      ["/api/ecus//", "/api/ecus"],
    ]) {
      assert.equal(api(event(OWNER, uri)).uri, want);
    }
  });
});
