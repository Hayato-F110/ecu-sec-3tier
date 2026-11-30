// Hook guard-commit（SC3-64）のテスト。実例は会話の記録から写した（場所の名前だけ短くした）。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { findCommitRisk } from "../../.claude/hooks/guard-commit.mjs";

const stops = (command, about, tool = "Bash") => {
  const reason = findCommitRisk(command, tool);
  assert.notEqual(reason, null, `止まるはず：${command}`);
  assert.match(reason, about, command);
};
const passes = (command, tool = "Bash") => assert.equal(findCommitRisk(command, tool), null, `通るはず：${command}`);

const CHAIN = /&&/;
const ADD = /git add/;
const CD = /cd/;

describe("guard-commit：検査とコミットのつなぎ方", () => {
  test("実例：検査を「;」でつないで落ちたままコミットした形（789c22d、2026-11-29）を止める", () => {
    stops(
      "npx prettier --write src/AssessmentForm.test.tsx > /dev/null; npm run lint; npm test; npm run build; git add src/a.tsx && git commit -q -F msg.txt",
      CHAIN,
    );
  });
  test("実例：検査のあとに echo や grep をはさんでコミットした形を止める", () => {
    stops(
      "node --test tests/hooks/ > tmp/h.txt 2>&1; echo exit=$?; grep -E '^ℹ (tests|pass|fail)' tmp/h.txt && git add -u && git commit -q -F - <<'EOF'\nSC3-49 直し\nEOF\ngit log -1",
      CHAIN,
    );
  });
  test("「&&」以外のつなぎ（; 改行 || | & ）を止める", () => {
    for (const joiner of ["; ", "\n", " || ", " | ", " & ", " |& "]) stops(`npm test${joiner}git commit -m x`, CHAIN);
    stops("npm test | tail -3 && git commit -m x", CHAIN);
    stops("npm run lint; npm test && git commit -m x", CHAIN);
    stops("(npm test; echo ok) && git commit -m x", CHAIN);
    stops("npm test; (git add a.py && git commit -m x)", CHAIN);
    stops("npm test\n\ngit commit -m x", CHAIN);
  });
  test("どの検査でも止める", () => {
    for (const check of [
      "pytest -q",
      "uv run pytest",
      "uv run --frozen pytest tests/a.py",
      "python -m pytest",
      "npm test",
      "npm run test",
      "npm --prefix frontend test",
      "npm run lint",
      "npm run build",
      "npx vitest run",
      "npx eslint src",
      "uv run ruff check .",
      "ruff format --check .",
      "node --test tests/hooks/",
      "CI=1 npm test",
      "timeout 60 npm test",
    ]) {
      stops(`${check}; git commit -m x`, CHAIN);
      passes(`${check} && git commit -m x`);
    }
  });
  test("「&&」でつないだ形は通す（改行・かっこ・リダイレクトつきも）", () => {
    passes("npm test > tmp/a.txt 2>&1 && git add a.py && git commit -m x");
    passes("npm test &> tmp/a.txt && git commit -m x");
    passes("npm test &&\n  git commit -m x");
    passes("npm test && \\\n  git commit -m x");
    passes("(npm run lint && npm test) && git commit -m x");
    passes("echo start; npm test && git commit -m x; git log -1");
  });
  test("検査がない・検査がコミットのあとにある・コミットがないなら通す", () => {
    passes("git add a.py && git commit -m x; git log -1");
    passes("git commit -m x && npm test; echo $?");
    passes("npm test; echo $?");
    passes("npm ci; git commit -m x");
    passes("ruff format .; git commit -m x");
  });
  test("引用・heredoc・注釈・引数の中の語では止めない", () => {
    passes('git commit -m "npm test; git commit を止める"');
    passes("git commit -F - <<'EOF'\nnpm test; git commit\nEOF\ngit log -1");
    passes('echo "npm test"; git commit -m x');
    passes("grep pytest a.txt; git commit -m x");
    passes("npm test; echo 'git commit'");
    passes("# don't npm test; x\ngit commit -m x");
    passes("git log --grep commit; npm test");
  });
  test("heredoc の開始と同じ行のつなぎも見る", () => {
    stops("npm test; git commit -F - <<'EOF' && git push\n本文\nEOF", CHAIN);
    stops("cat > tmp/m.txt <<'EOF'\n本文\nEOF\nnpm test\ngit commit -F tmp/m.txt", CHAIN);
  });
  test("git の前の指定（-c・-C・--no-pager）があっても見る", () => {
    stops("npm test; git -c core.x=1 commit -m x", CHAIN);
    stops("npm test; git --no-pager commit -m x", CHAIN);
  });
  test("PowerShell：バックスラッシュのパスと、ヒアストリングの中の語", () => {
    stops("npm test; git commit -m x", CHAIN, "PowerShell");
    passes("npm test && git commit -m 'x'", "PowerShell");
    passes("git commit -m @'\nnpm test; git commit\n'@\ngit log -1", "PowerShell");
    stops('Get-Item "C:\\work\\"; npm test; git commit -m x', CHAIN, "PowerShell");
  });
});

describe("guard-commit：git add は名前で指定する", () => {
  test("実例：git add -A でコミットした形（7071d09、2026-11-30）を止める", () => {
    stops('git add -A && git commit -q -m "SC3-30 レビュー1回目の指摘を直す" && git status -sb', ADD);
  });
  test("-A・--all・. と、その組み合わせを止める", () => {
    for (const a of ["-A", "--all", ".", "./", "-Av", "-vA", "-A backend frontend", "-- .", '"."', "-f ."]) stops(`git add ${a}`, ADD);
    stops("git status; git add .", ADD);
    stops("git -c core.x=1 add -A", ADD);
  });
  test("ファイル名・フォルダ名・-u・-p と、ほかの命令・引用の中の語は通す", () => {
    for (const c of [
      "git add a.py docs/b.md",
      "git add ./a.py",
      "git add .gitignore .claude/settings.json",
      "git add -u",
      "git add -- -A.txt",
      "git commit -m 'git add -A は使わない'",
      "echo 'git add .'",
      "npm add .",
      "git log -A",
    ])
      passes(c);
  });
});

describe("guard-commit：cd と git を同じコマンドに書かない", () => {
  test("実例と、ほかの移り方を止める", () => {
    stops('cd /c/Users/x/repo/.claude/worktrees/a && git status --short', CD);
    stops("cd /c/x; git log", CD);
    stops("cd backend && uv run pytest\ngit diff", CD);
    stops("(cd frontend && npm ci) && git add a.ts", CD);
    stops("git status && cd ..", CD);
    stops("pushd x && git log", CD);
    stops('Set-Location "C:\\x y"; git log', CD, "PowerShell");
    stops("Push-Location x; git log", CD, "PowerShell");
    stops("sl x; git log", CD, "PowerShell");
  });
  test("cd だけ・git だけ・引用の中の語・git でない語は通す", () => {
    passes("cd /c/x");
    passes("cd backend && uv run pytest");
    passes("git status && git log");
    passes('git commit -m "cd と git を分ける"');
    passes("cd x && ls .git");
    passes("cd x && gh pr view 1");
    passes("git log -- cd");
    passes("cd x && echo 'git log'");
  });
  test("1つのコマンドに複数の理由があれば、全部を伝える", () => {
    const reason = findCommitRisk("cd x && npm test; git add -A; git commit -m x", "Bash");
    for (const about of [CHAIN, ADD, /cd/]) assert.match(reason, about);
  });
});

describe("guard-commit を実際に動かす", () => {
  const run = (input) =>
    spawnSync(process.execPath, [fileURLToPath(new URL("../../.claude/hooks/guard-commit.mjs", import.meta.url))], {
      input: typeof input === "string" ? input : JSON.stringify(input),
      encoding: "utf8",
    });
  test("終了コード 2 で止まり、直し方を伝える。ほかの道具・通す形では 0", () => {
    const r = run({ tool_name: "Bash", tool_input: { command: "git add -A" } });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /止めました/);
    assert.equal(run({ tool_name: "PowerShell", tool_input: { command: "git add -A" } }).status, 2);
    assert.equal(run({ tool_name: "Bash", tool_input: { command: "git add a.py" } }).status, 0);
    assert.equal(run({ tool_name: "Read", tool_input: { command: "git add -A" } }).status, 0);
    assert.equal(run({ tool_name: "Bash" }).status, 0);
  });
  test("入力が読めないときは止めない", () => {
    assert.notEqual(run("{壊れた").status, 2);
  });
});
