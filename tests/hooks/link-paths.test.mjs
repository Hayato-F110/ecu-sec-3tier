// Hook link-paths（SC3-45）のテスト
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { findUnlinkedPaths } from "../../.claude/hooks/link-paths.mjs";

const FILES = new Set([
  "tmp/plan-SC3-14.md",
  "tmp/plan-SC3-15.md",
  "tmp/plans-sprint3.md",
  "docs/spec.md",
  "docs/test-plans",
  ".claude/hooks/a.mjs",
  "docs",
  "docs/計画 の写し.md",
]);
const find = (text) => findUnlinkedPaths(text, (p) => FILES.has(p));

describe("link-paths", () => {
  test("実例：2026-11-26 の返答の形を止める", () => {
    const text =
      "- SC3-13・34：テストの結果待ち\n" +
      "- SC3-14・15・30・32・35・38・39：設計案は作り済み（`tmp/plan-SC3-14.md`・`tmp/plan-SC3-15.md`・`tmp/plans-sprint3.md`）で、承認待ち";
    assert.deepEqual(find(text), ["tmp/plan-SC3-14.md", "tmp/plan-SC3-15.md", "tmp/plans-sprint3.md"]);
  });
  test("同じ返答にリンクがあれば通す（行番号・./・太字・逆引用符つきの名前も）", () => {
    for (const link of [
      "[仕様](docs/spec.md)",
      "[仕様](docs/spec.md#L10)",
      "[仕様](docs/spec.md:10)",
      "[仕様](./docs/spec.md)",
      "[`docs/spec.md`](docs/spec.md)",
      '[仕様](docs/spec.md "題")',
      "[仕様](<docs/spec.md>)",
    ])
      assert.deepEqual(find(`${link} を見てください。\`docs/spec.md\` の3行目です。`), [], link);
    assert.deepEqual(find("[ほか](docs/spec.md2) と `docs/spec.md`"), ["docs/spec.md"]);
  });
  test("一部だけリンクなら、残りを止める。同じパスは1回だけ数える", () => {
    assert.deepEqual(find("[a](docs/spec.md) `docs/spec.md` `tmp/plans-sprint3.md` `tmp/plans-sprint3.md`"), ["tmp/plans-sprint3.md"]);
  });
  test("行番号・./・\\ の区切り・終わりの / があっても見つける", () => {
    assert.deepEqual(find("`docs/spec.md:12`"), ["docs/spec.md"]);
    assert.deepEqual(find("`docs/spec.md:12-20`"), ["docs/spec.md"]);
    assert.deepEqual(find("`docs/spec.md#L3`"), ["docs/spec.md"]);
    assert.deepEqual(find("`./docs/spec.md`"), ["docs/spec.md"]);
    assert.deepEqual(find("`docs\\spec.md`"), ["docs/spec.md"]);
    assert.deepEqual(find("`docs/test-plans/`"), ["docs/test-plans"]);
    assert.deepEqual(find("``docs/spec.md``"), ["docs/spec.md"]);
  });
  test("実在しないパス・コードの識別子・コマンド・URL・スキルの名前は通す", () => {
    for (const s of ["docs/none.md", "origin/main", "app.main", "/start-day", "cat docs/spec.md", "https://x/docs/spec.md", "docs/*.md", "docs", "docs/", "docs/../docs/spec.md", "/docs/spec.md", "C:/docs/spec.md", "~/docs/spec.md"])
      assert.deepEqual(find(`\`${s}\` です`), [], s);
  });
  test("コードブロックの中と、逆引用符のない文は見ない", () => {
    assert.deepEqual(find("```\n`docs/spec.md`\n```"), []);
    assert.deepEqual(find("~~~\n`docs/spec.md`\n~~~"), []);
    assert.deepEqual(find("docs/spec.md を見る"), []);
  });
  test("レビュー1回目：絶対パス・GitHub・%の書き方のリンクも、そのパスへのリンクとみなす", () => {
    for (const link of [
      "[a](c:/Users/x/repo/docs/spec.md)",
      "[a](https://github.com/o/r/blob/main/docs/spec.md)",
      "[a](docs/%73pec.md)",
    ])
      assert.deepEqual(find(link + " `docs/spec.md`"), [], link);
    assert.deepEqual(find("[a](docs/%) `docs/spec.md`"), ["docs/spec.md"]);
    assert.deepEqual(find("[a](other-docs/spec.md) `docs/spec.md`"), ["docs/spec.md"]);
    assert.deepEqual(find("[a](x/docs/spec.md) `docs/spec.md`"), ["docs/spec.md"]);
    assert.deepEqual(find("`docs/spec.md:12:5`"), ["docs/spec.md"]);
  });
  test("プロジェクトの外へ出るパスは、実在しても見ない", () => {
    assert.deepEqual(findUnlinkedPaths("`../other/a.md` `docs/../../a.md`", () => true), []);
  });
  test("レビュー2回目：引用・タブの中のコードブロックと、/c/ の形のリンク", () => {
    assert.deepEqual(find("> ```\n> `docs/spec.md`\n> ```"), []);
    assert.deepEqual(find("\t```\n\t`docs/spec.md`\n\t```"), []);
    assert.deepEqual(find("[a](/c/x/docs/spec.md) `docs/spec.md`"), []);
  });
  test("文がない入力では止めない", () => {
    for (const t of [undefined, null, "", 3]) assert.deepEqual(find(t), []);
  });

  describe("実際に動かす", () => {
    const work = fileURLToPath(new URL(`../../tmp/hook-tests-link-${process.pid}/`, import.meta.url));
    after(() => rmSync(work, { recursive: true, force: true }));
    const run = (input, env = {}) => {
      mkdirSync(`${work}docs`, { recursive: true });
      writeFileSync(`${work}docs/spec.md`, "x");
      return spawnSync(process.execPath, [fileURLToPath(new URL("../../.claude/hooks/link-paths.mjs", import.meta.url))], {
        input: typeof input === "string" ? input : JSON.stringify(input),
        encoding: "utf8",
        env: { ...process.env, CLAUDE_PROJECT_DIR: work, ...env },
      });
    };
    test("実在するファイルをリンクなしで書くと終了コード 2。直し方を伝える", () => {
      const r = run({ last_assistant_message: "`docs/spec.md` を見てください" });
      assert.equal(r.status, 2);
      assert.match(r.stderr, /\[spec\.md\]\(docs\/spec\.md\)/);
    });
    test("プロジェクトの場所は CLAUDE_PROJECT_DIR を使い、なければ cwd を使う", () => {
      const text = { last_assistant_message: "`docs/spec.md`" };
      assert.equal(run({ ...text, cwd: `${work}docs` }).status, 2);
      assert.equal(run({ ...text, cwd: work }, { CLAUDE_PROJECT_DIR: "" }).status, 2);
      assert.equal(run({ ...text, cwd: `${work}docs` }, { CLAUDE_PROJECT_DIR: "" }).status, 0);
    });
    test("リンクつき・止めたあとの書き直し・読めない入力では止めない", () => {
      assert.equal(run({ last_assistant_message: "[`docs/spec.md`](docs/spec.md)" }).status, 0);
      assert.equal(run({ last_assistant_message: "`docs/spec.md`", stop_hook_active: true }).status, 0);
      assert.notEqual(run("{壊れた").status, 2);
    });
  });
});
