// SC3-67：返答を止める Hook の文に「直す行だけを書く」を入れる・sleep をくり返す待ちを前で動かさない
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { findLongForeground } from "../../.claude/hooks/guard-long-foreground.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const dir = mkdtempSync(path.join(os.tmpdir(), "fix-only-"));
after(() => rmSync(dir, { recursive: true, force: true }));

const run = (hook, input) =>
  spawnSync(process.execPath, [path.join(ROOT, ".claude/hooks", hook)], {
    input: JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, CLAUDE_PROJECT_DIR: ROOT },
  });

let count = 0;
const transcript = (entries) => {
  count += 1;
  const file = path.join(dir, `${count}.jsonl`);
  writeFileSync(file, entries.map((e) => JSON.stringify(e)).join("\n"));
  return file;
};
const owner = { type: "user", message: { content: "進めて" } };
const says = (text) => ({ type: "assistant", message: { content: [{ type: "text", text }] } });
const stopped = { type: "system", subtype: "stop_hook_summary" };
const queued = (prompt) => ({ type: "attachment", attachment: { type: "queued_command", prompt, commandMode: "prompt", origin: { kind: "human" } } });

// 止まる返答（bad）と、そのあとに書く、直す行だけの返答（fix）
const running = { background_tasks: [{ status: "running" }], session_crons: [] };
const idle = { background_tasks: [], session_crons: [] };
const CASES = [
  { hook: "japanese-reply.mjs", bad: "I will check the result now.", fix: "結果を確かめます。" },
  { hook: "link-paths.mjs", bad: "`docs/spec.md` を直しました。", fix: "[spec.md](docs/spec.md)" },
  { hook: "link-paths.mjs", name: "開けないリンク", bad: "[x](no-such-file.md) を見てください。", fix: "[README.md](README.md)" },
  { hook: "plain-terms.mjs", bad: null, fix: null },
  { hook: "wait-needs-next.mjs", bad: "CI を裏で待ちます。", fix: "待つ間に進める課題：SC3-67（テスト）", more: running },
  { hook: "no-idle-stop.mjs", bad: "終わりました。", fix: "進められる作業：なし（SC3-67：オーナーの答え待ち）", more: idle },
  {
    hook: "answer-in-final.mjs",
    name: "見出しがない",
    bad: "作業を終えました。",
    fix: "## 途中のメッセージへの答え\n\n- 「今の状況は?」：テスト中です。",
    queue: "今の状況は?",
  },
  {
    hook: "answer-in-final.mjs",
    name: "答えが足りない",
    bad: "## 途中のメッセージへの答え\n\n- 別のこと",
    fix: "- 「今の状況は?」：テスト中です。",
    queue: "今の状況は?",
  },
];
const terms = JSON.parse(
  (await import("node:fs")).readFileSync(path.join(ROOT, ".claude/hooks/plain-terms.json"), "utf8"),
).terms;
const term = CASES.find((c) => c.hook === "plain-terms.mjs");
term.bad = `${terms[0].term}を直しました。`;
term.fix = `${terms[0].term}（一言の意味）です。`;

describe("返答を止める Hook は、直す行だけを書かせる（SC3-67）", () => {
  for (const { hook, name, bad, fix, more, queue } of CASES) {
    test(`${hook}${name ? `（${name}）` : ""}：止める文に入っていて、直す行だけで通る`, () => {
      const before = [owner, ...(queue ? [queued(queue)] : [])];
      const first = run(hook, {
        hook_event_name: "Stop",
        transcript_path: transcript([...before, says(bad)]),
        last_assistant_message: bad,
        cwd: ROOT,
        ...more,
      });
      assert.equal(first.status, 2, first.stderr);
      assert.match(first.stderr, /直す行だけを書いてください（返答の全文を出し直さない）/);

      const second = run(hook, {
        hook_event_name: "Stop",
        stop_hook_active: true,
        transcript_path: transcript([...before, says(bad), stopped, says(fix)]),
        last_assistant_message: fix,
        cwd: ROOT,
        ...more,
      });
      assert.equal(second.status, 0, second.stderr);
    });
  }
  describe("ほかの Hook に止められて直す行だけを書いた回の no-idle-stop（レビュー1回目の1）", () => {
    const call = (entries, last) =>
      run("no-idle-stop.mjs", {
        hook_event_name: "Stop",
        stop_hook_active: true,
        transcript_path: transcript([owner, ...entries, says(last)]),
        last_assistant_message: last,
        ...idle,
      });
    const closing = "`docs/spec.md` を直しました。\n\n進められる作業：なし（1日の終わり）";
    const fix = "[spec.md](docs/spec.md)";
    test("止められた返答に「なし」の行があれば通す", () => {
      assert.equal(call([says(closing), stopped], fix).status, 0);
    });
    test("止められた返答にもなければ止める", () => {
      assert.equal(call([says("`docs/spec.md` を直しました。"), stopped], fix).status, 2);
    });
    test("そのあとに道具を使ったら、前の返答の「なし」は使わない", () => {
      const tool = { type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: {} }] } };
      assert.equal(call([says(closing), stopped, tool], fix).status, 2);
    });
  });
  test("Stop につないだ Hook を全部見ている", () => {
    const settings = JSON.parse(
      spawnSync(process.execPath, ["-p", "require('fs').readFileSync('.claude/settings.json','utf8')"], { cwd: ROOT, encoding: "utf8" }).stdout,
    );
    const hooks = settings.hooks.Stop.flatMap((g) => g.hooks).map((h) => path.posix.basename(h.args.at(-1)));
    assert.deepEqual([...new Set(CASES.map((c) => c.hook))].sort(), hooks.sort());
  });
});

describe("guard-long-foreground：sleep をくり返す待ち（SC3-67）", () => {
  const LOOPS = [
    ["Bash", "for i in $(seq 1 60); do grep -q passed out.txt && break; sleep 1; done; tail out.txt"],
    ["Bash", "for i in 1 2 3\ndo\n  gh pr checks 1\n  sleep 6\ndone"],
    ["Bash", "while ! curl -fs http://127.0.0.1:8000; do sleep 2; done"],
    ["Bash", "until docker info; do /usr/bin/sleep 2; done"],
    ["Bash", "cd backend && until [ -f x ]; do sleep 0.5; done"],
    ["PowerShell", "while (-not (Test-Path x)) { Start-Sleep -Seconds 2 }"],
    ["PowerShell", "foreach ($i in 1..10) { if (Test-Path x) { break }; Start-Sleep 5 }"],
    ["PowerShell", "for ($i = 0; $i -lt 9; $i++) { gh pr checks 1; sleep 5 }"],
    ["PowerShell", "do { Start-Sleep -Milliseconds 500 } until (Test-Path x)"],
    ["PowerShell", "1..10 | ForEach-Object { Start-Sleep 1 }"],
    ["PowerShell", "1..10 | % { start-sleep 1 }"],
    // レビュー1回目の2〜4
    ["Bash", "while sleep 5; do gh pr checks 1 && break; done"],
    ["Bash", "until sleep 5; do true; done"],
    ["Bash", "while true; do case $(cat s.txt) in ok) break;; *) sleep 10;; esac; done"],
    ["Bash", "for i in 1 2; do if sleep 5; then true; fi; done"],
    ["Bash", "# don't stop\nuntil [ -f x ]; do sleep 2; done; echo 'ok'"],
    ["Bash", "for i in 1 2; do for j in 1 2; do true; done; sleep 5; done"],
    ["PowerShell", 'Set-Location "C:\\work\\"; while (-not (Test-Path x)) { Start-Sleep 2 }; Write-Output "ok"'],
    ["PowerShell", "<# don't #> while ($true) { Start-Sleep 5 }; 'ok'"],
    ["PowerShell", "$r = foreach ($i in 1..60) { gh pr checks 1; Start-Sleep 5 }"],
    ["PowerShell", ":wait while ($true) { Start-Sleep 5 }"],
    ["PowerShell", "1..60 | ForEach-Object -ThrottleLimit 1 -Parallel { Start-Sleep 5 }"],
    // レビュー2回目の1・4・5・6
    ["Bash", "while true; do\ncase $(cat status.txt) in\ndone) break;;\nesac\nsleep 5\ndone"],
    ["Bash", "while true; do case $(cat s) in failed|done) break;; esac; sleep 5; done"],
    ["Bash", "x=$(for i in 1 2; do true; done); for i in 1 2; do sleep 5; done"],
    ["Bash", "echo don\\'t stop; until [ -f x ]; do sleep 2; done; echo 'ok'"],
    ["Bash", "time until [ -f x ]; do sleep 2; done"],
    ["Bash", "while true; do command sleep 5; done"],
    ["PowerShell", "Set-Location C:\\work\\\nwhile (-not (Test-Path x)) { Start-Sleep 2 }"],
    ["PowerShell", "$t = @'\ndon't\n'@\nwhile ($true) { Start-Sleep 5 }\n'ok'"],
  ];
  for (const [tool, command] of LOOPS) {
    test(`${tool}：前では止め、裏では通す：${command.split("\n")[0].slice(0, 50)}`, () => {
      const call = (background) =>
        run("guard-long-foreground.mjs", { tool_name: tool, tool_input: { command, run_in_background: background } });
      const front = call(false);
      assert.equal(front.status, 2, front.stderr);
      assert.match(front.stderr, /sleep をくり返す待ち/);
      assert.equal(call(true).status, 0);
    });
  }
  test("くり返しでない sleep・sleep のないくり返し・文章の中の言葉は通す", () => {
    for (const command of [
      "sleep 2; gh run list",
      "for f in a b; do cat $f; done",
      "for f in a b; do cat $f; done; sleep 1",
      "foreach ($d in 'a','b') { Get-Item $d }; Start-Sleep 1",
      "Get-ChildItem | ForEach-Object { $_.Name }",
      'git commit -m "for の中の sleep をやめる"',
      "git commit -F - <<'EOF'\nwhile true; do sleep 1; done\nEOF",
      "grep -rn sleep .claude",
      "for f in a b; do cat $f; done # sleep 5 は要らない",
    ]) {
      assert.equal(findLongForeground(command, false), null, command);
      assert.equal(findLongForeground(command, false, "PowerShell"), null, command);
    }
    // レビュー2回目の2・3
    for (const command of [
      "git commit -m @'\nSC3-67 Don't poll\nwhile ($true) { Start-Sleep 5 }\n'@",
      'git commit -m @"\n5" の待ち\nwhile ($true) { Start-Sleep 5 }\n"@',
      "while (Test-Path x) { Remove-Item x }; Start-Sleep 2; Write-Output done",
    ]) {
      assert.equal(findLongForeground(command, false, "PowerShell"), null, command);
    }
    assert.equal(findLongForeground("x=$(for i in 1 2; do true; done); sleep 2; echo done", false), null);
    assert.equal(findLongForeground('Write-Output "while (1) { `"; Start-Sleep 5 }"', false, "PowerShell"), null);
  });
});
