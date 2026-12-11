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
  test("6：場所つきで呼ぶプログラム・版つきの python・足した道具も見る（レビュー1回目の指摘1・6）", () => {
    for (const c of [
      '"C:/Users/x/AppData/Local/Microsoft/WinGet/Links/terraform.exe" -chdir=/c/x/infra/classic plan',
      "/c/Program\\ Files/nodejs/node.exe /c/x/a.mjs",
      "python3.12 /c/x/a.py",
      "pip install -r /c/x/req.txt",
      "alembic -c /c/x/alembic.ini upgrade head",
      "pnpm test /c/x",
      "vitest run /c/x/a.test.ts",
    ])
      assert.notEqual(findDrivePathRisk(c), null, c);
  });
  test("7：引用符で囲んだ場所・= や : のあとの場所も止める（指摘2）", () => {
    for (const c of [
      'uv run pytest --junitxml="/c/Users/x/tmp/a.xml"',
      "uv run pytest --junitxml='/c/Users/x/tmp/a.xml'",
      "uv run pytest --cov-report=xml:/c/x/cov.xml",
      'node "/c/Users/x/a b.mjs"',
    ])
      assert.notEqual(findDrivePathRisk(c), null, c);
  });
  test("8：引用符の中の文・ヒアドキュメントの中身は、別のコマンドとして読まない（指摘3・4）", () => {
    for (const c of [
      'gh pr create --title "SC3-75 Git Bash の /c/ の場所を止める" --body-file tmp/b.md',
      'git commit -m "直す | node /c/x/a.mjs の例"',
      "git commit -m 'a; uv run pytest --junitxml=/c/x.xml'",
      "cat > tmp/a.md <<'EOF'\nnode /c/x/a.mjs\nEOF",
      'cat > tmp/a.md <<EOF\nuv run pytest --junitxml=/c/x.xml\nEOF\necho ok',
    ])
      assert.equal(findDrivePathRisk(c), null, c);
    // ヒアドキュメントのあとのコマンドは見る
    assert.notEqual(findDrivePathRisk("cat > tmp/a.md <<'EOF'\nabc\nEOF\nnode /c/x/a.mjs"), null);
  });
  test("9：前に付ける命令・かっこ・制御の語のあとのプログラムも見る（指摘5）", () => {
    for (const c of [
      "(uv run pytest --junitxml=/c/x/a.xml)",
      "{ node /c/x/a.mjs; }",
      "timeout 300 uv run pytest --junitxml=/c/x/a.xml",
      "time node /c/x/a.mjs",
      "env X=1 node /c/x/a.mjs",
      "nohup node /c/x/a.mjs",
      "exec node /c/x/a.mjs",
      "for f in a; do node /c/x/$f.mjs; done",
      "if true; then python /c/x.py; fi",
      "! node /c/x/a.mjs",
    ])
      assert.notEqual(findDrivePathRisk(c), null, c);
  });
  test("10：つなぎ先のファイル（> や <）は Git Bash が開くので通す（指摘7）", () => {
    for (const c of [
      "node tools/a.mjs > /c/Users/x/tmp/out.txt",
      "node tools/a.mjs >> /c/x/out.txt 2> /c/x/err.txt",
      "node tools/a.mjs 2>/c/x/err.txt",
      "python a.py < /c/x/in.txt",
    ])
      assert.equal(findDrivePathRisk(c), null, c);
  });
  test("11：行の終わりの \\ でつないだコマンド・# の書き込み・前の命令の選択肢も見る（レビュー2回目の指摘1・3・4）", () => {
    for (const c of [
      "cd backend && \\\n  uv run pytest --junitxml=/c/Users/x/a.xml",
      "MSYS_NO_PATHCONV=1 \\\n uv run pytest --junitxml=/c/x.xml",
      "node \\\n/c/x/a.mjs",
      "# don't write /c/ here\nnode /c/x/a.mjs",
      'echo ok # "quoted\nnode /c/x/a.mjs',
      "env -i node /c/x/a.mjs",
      "time -p node /c/x/a.mjs",
      "xargs -n1 node /c/x/a.mjs",
      "timeout -s KILL 300 uv run pytest --junitxml=/c/x.xml",
      "winpty node /c/x/a.mjs",
    ])
      assert.notEqual(findDrivePathRisk(c), null, c);
    // # が語の途中なら書き込みの印ではない（URL の #）
    assert.notEqual(findDrivePathRisk("node a#b /c/x/a.mjs"), null);
  });
  test("12：<<< や引用符の中の << はヒアドキュメントではない。終わりの行がなければ隠さない（指摘2・7）", () => {
    for (const c of [
      'python a.py <<< "data"\nnode /c/x/a.mjs',
      // あとに同じ名前の行があっても、ヒアドキュメントと読まない
      'python a.py <<< "data"\nnode /c/x/a.mjs\ndata',
      'git commit -m "note <<EOF"\nuv run pytest --junitxml=/c/x.xml',
      'git commit -m "note <<EOF"\nuv run pytest --junitxml=/c/x.xml\nEOF',
      "cat <<EOF\nabc\nnode /c/x/a.mjs",
    ])
      assert.notEqual(findDrivePathRisk(c), null, c);
    // \EOF の形のヒアドキュメントの中身は読まない
    assert.equal(findDrivePathRisk("cat > tmp/a.md <<\\EOF\nnode /c/x/a.mjs\nEOF"), null);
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
