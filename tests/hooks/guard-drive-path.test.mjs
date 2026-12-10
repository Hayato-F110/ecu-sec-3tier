// SC3-75 のテスト：Windows のプログラムに Git Bash の /c/ で始まる場所を渡すコマンドを止める
// （2026-12-10 にオーナーが承認。C:/… の書き方は通す）
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { findDrivePathRisk } from "../../.claude/hooks/guard-inline-backslash.mjs";

const hook = fileURLToPath(new URL("../../.claude/hooks/guard-inline-backslash.mjs", import.meta.url));
const run = (command, tool = "Bash") =>
  spawnSync(process.execPath, [hook], { input: JSON.stringify({ tool_name: tool, tool_input: { command } }), encoding: "utf8" });

describe("guard-inline-backslash：Windows のプログラムに /c/ の場所を渡さない（SC3-75）", () => {
  test("1：pytest の --junitxml=/c/… を止める（2026-12-02 に C:\\c を作った形）", () => {
    for (const c of [
      "uv run pytest --junitxml=/c/Users/x/tmp/a.xml",
      "cd backend && uv run pytest -q --junitxml=/c/Users/x/tmp/a.xml > ../tmp/a.txt",
      "MSYS_NO_PATHCONV=1 uv run pytest --junitxml=/d/x.xml",
    ])
      assert.notEqual(findDrivePathRisk(c), null, c);
  });
  test("2：node・python・terraform などの引数の /c/… を止める", () => {
    for (const c of [
      "node /c/Users/x/a.mjs",
      "python -I /d/x.py",
      "py /c/x.py",
      "terraform -chdir=/c/x/infra plan",
      "npx vitest run /c/x/a.test.ts",
      "echo ok; node.exe /c/x.mjs",
      "docker compose -f /c/x/docker-compose.yml up -d",
    ])
      assert.notEqual(findDrivePathRisk(c), null, c);
  });
  test("3：Git Bash の中だけで使う場所（cd・ls・cat など）は通す", () => {
    for (const c of ["cd /c/Users/x && ls /c/", "cat /c/x/a.txt", "mkdir -p /c/x/tmp/new", "test -f /c/x/a.md && echo ok"])
      assert.equal(findDrivePathRisk(c), null, c);
  });
  test("4：プロジェクトの中からの相対の場所・C:/… は通す（Q1）", () => {
    for (const c of [
      "uv run pytest --junitxml=../tmp/a.xml",
      "node C:/x/a.mjs",
      "python -I C:/Users/x/a.py",
      "node --test tests/hooks/",
      "gh pr checks 130 --watch",
      "node ../../../tmp/a.mjs https://example.com/c/x",
    ])
      assert.equal(findDrivePathRisk(c), null, c);
  });
  test("5：Windows のプログラムでないコマンドの引用符の中の文は通す", () => {
    for (const c of ['git commit -m "/c/ の話を直す"', "echo '/c/x'"]) assert.equal(findDrivePathRisk(c), null, c);
  });
  test("文がない入力では止めない", () => {
    for (const c of [undefined, null, "", 3]) assert.equal(findDrivePathRisk(c), null);
  });
  test("実際に動かす：Bash で止め（終了コード 2）、直し方を伝える。PowerShell では見ない", () => {
    const r = run("uv run pytest --junitxml=/c/Users/x/a.xml");
    assert.equal(r.status, 2);
    assert.match(r.stderr, /\/c\//);
    assert.match(r.stderr, /相対/);
    assert.equal(run("uv run pytest --junitxml=/c/Users/x/a.xml", "PowerShell").status, 0);
    assert.equal(run("uv run pytest --junitxml=../tmp/a.xml").status, 0);
  });
});
