// SC3-83：答えを求める途中のメッセージが届いたら、道具を呼ばずにその回の返答を終えて答えさせる Hook のテスト。
// 設計案は docs/test-plans/SC3-83.md（2026-12-10 にオーナーが承認：Q1 は言葉の一覧で見分ける。Q2 は、同じ日に
// 「読むだけの道具は通し、作業を進める道具を止める」に変えた）
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { asksForAnswer, findAnswerRequests } from "../../.claude/hooks/answer-first.mjs";

// 記録（jsonl）の形は answer-in-final のテストと同じ（2026-11-25 の会話の記録で確かめた）
const queued = (text, kind = "human") =>
  JSON.stringify({
    type: "attachment",
    attachment: { type: "queued_command", origin: { kind }, prompt: [{ type: "text", text }] },
  });
const stopSummary = JSON.stringify({ type: "system", subtype: "stop_hook_summary" });
const assistant = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "作業中" }] } });

const hook = fileURLToPath(new URL("../../.claude/hooks/answer-first.mjs", import.meta.url));
const dir = mkdtempSync(path.join(os.tmpdir(), "answer-first-"));
after(() => rmSync(dir, { recursive: true, force: true })); // 一時の記録を残さない（指摘8）
const runHook = (lines, toolName = "Bash") => {
  const file = path.join(dir, `t-${Math.random().toString(36).slice(2)}.jsonl`);
  writeFileSync(file, lines.join("\n"));
  return spawnSync(process.execPath, [hook], {
    input: JSON.stringify({ tool_name: toolName, tool_input: {}, transcript_path: file }),
    encoding: "utf8",
  });
};

describe("answer-first：答えを求めるメッセージか", () => {
  // 12/9・12/10 に、作業を続けてオーナーを待たせた実際のメッセージ
  for (const text of [
    "SC3-22 の残りを一覧化して",
    "一覧表で示して",
    "スプリント7の終了日を教えて。",
    "スプリント7は Jira にまだありません\n正しい?",
    "ふりかえりと tmp の片付け\nこれは未実施?",
    "今どこまで進んだ？",
    "残りの作業を見せて",
    "なぜ落ちたか説明して",
    "これで合ってる？", // 全角の？だけで終わる（言葉の一覧にない。レビュー1回目の指摘7）
  ]) {
    test(`答えを求める：${text.replace(/\n/g, " ")}`, () => assert.equal(asksForAnswer(text), true));
  }
  for (const text of [
    "OK",
    "3件とも「おすすめどおり」",
    "スプリント7の各作業項目の開始日と期限を更新して。",
    "スプリント7を開始した。",
    "効率を上げるところは3つあります\nOK",
    // 言葉を含むが、答えではなく作業を頼んでいる（レビュー1回目の指摘1）
    "残りの課題も進めて",
    "一覧を更新して",
    "表の列を足して",
    "説明は不要、続けて",
    "代表と発表の資料を直して",
    "?の記号を消して", // ? が行の途中（指摘7）
    // 貼り付け・コード・URL の中の ? や言葉（指摘4）
    "このログで CI を直して\n<pasted_content>\nGET /api/items?\n状況は failed\n</pasted_content>",
    "この URL を開いて https://example.com/a?b=1\n直して",
    "このコマンドで直して\n```\ngrep -n 'x?'\n```",
  ]) {
    test(`作業の依頼・返事は止めない：${text.replace(/\n/g, " ")}`, () => assert.equal(asksForAnswer(text), false));
  }
});

describe("answer-first：この回の記録から見つける", () => {
  test("答えを求めるメッセージが届いたあとは見つける", () => {
    assert.deepEqual(findAnswerRequests([stopSummary, assistant, queued("一覧表で示して")].join("\n")), ["一覧表で示して"]);
  });
  test("返答を終えた（区切りがある）次の回では見つけない", () => {
    assert.deepEqual(findAnswerRequests([queued("一覧表で示して"), stopSummary, assistant].join("\n")), []);
  });
  test("裏の作業の終わりの知らせ（task-notification）は数えない", () => {
    assert.deepEqual(findAnswerRequests([stopSummary, queued("残りを見せて", "task-notification")].join("\n")), []);
  });
});

describe("answer-first：Hook として動かす", () => {
  test("答えを求めるメッセージのあと、道具を呼ぶと止める（終了コード 2）", () => {
    const r = runHook([stopSummary, assistant, queued("終了日を教えて。")]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /返答を終えて答え/);
    assert.match(r.stderr, /終了日を教えて/);
  });
  // レビュー1回目の指摘2（2026-12-10 にオーナーが Q2 を変えた）：答えに要る読むだけの道具は通し、作業を進める道具は止める
  for (const tool of [
    "Read",
    "Grep",
    "Glob",
    "WebFetch",
    "WebSearch",
    "ToolSearch",
    "mcp__claude_ai_Atlassian_MCP__getJiraIssue",
    "mcp__claude_ai_Atlassian_MCP__searchJiraIssuesUsingJql",
    "mcp__claude_ai_Atlassian_MCP__listJiraIssueComments",
    "mcp__claude_ai_Atlassian_MCP__executeRead",
  ])
    test(`読むだけの道具は通す：${tool}`, () => {
      assert.equal(runHook([stopSummary, queued("一覧で見せて")], tool).status, 0);
    });
  for (const tool of [
    "Bash",
    "PowerShell",
    "Edit",
    "Write",
    "Agent",
    "Skill",
    "mcp__claude_ai_Atlassian_MCP__editJiraIssue",
    "mcp__claude_ai_Atlassian_MCP__executeWrite",
    "mcp__claude_ai_Atlassian_MCP__transitionJiraIssue",
  ])
    test(`作業を進める道具は止める：${tool}`, () => {
      assert.equal(runHook([stopSummary, queued("一覧で見せて")], tool).status, 2);
    });
  test("作業の依頼のあとは止めない", () => {
    assert.equal(runHook([stopSummary, queued("開始日と期限を更新して。")]).status, 0);
  });
  test("サブエージェントの道具（agent_id がある）は止めない（指摘3。2回目の指摘3で、止める道具 Bash で確かめる）", () => {
    const file = path.join(dir, "sub.jsonl");
    writeFileSync(file, [stopSummary, queued("終了日を教えて。")].join("\n"));
    const run = (extra) =>
      spawnSync(process.execPath, [hook], {
        input: JSON.stringify({ tool_name: "Bash", transcript_path: file, ...extra }),
        encoding: "utf8",
      });
    assert.equal(run({ agent_id: "a1" }).status, 0);
    assert.equal(run({}).status, 2);
  });
  // レビュー2回目の指摘4：裏の処理の進み具合を読む道具・MCP の読むだけの道具（小文字と _ の名前）も通す
  for (const tool of ["TaskOutput", "TaskList", "TaskGet", "BashOutput", "mcp__claude-artifacts__read_artifact", "mcp__claude-artifacts__list_files", "mcp__claude-artifacts__get_artifact"])
    test(`読むだけの道具は通す（2回目の指摘4）：${tool}`, () => {
      assert.equal(runHook([stopSummary, queued("一覧で見せて")], tool).status, 0);
    });
  // レビュー2回目の指摘1：answer-first が止めた回は、no-idle-stop が返答を終えるのを止めない（2つの Hook が逆を言わない）
  test("no-idle-stop：答えを求めるメッセージが届いた回は、裏の処理がなくても返答を終えてよい（2回目の指摘1）", () => {
    const noIdle = fileURLToPath(new URL("../../.claude/hooks/no-idle-stop.mjs", import.meta.url));
    const run = (lines) => {
      const file = path.join(dir, `idle-${Math.random().toString(36).slice(2)}.jsonl`);
      writeFileSync(file, lines.join("\n"));
      return spawnSync(process.execPath, [noIdle], {
        input: JSON.stringify({
          background_tasks: [],
          session_crons: [],
          last_assistant_message: "## 途中のメッセージへの答え\n- 一覧で見せて：表のとおり",
          transcript_path: file,
        }),
        encoding: "utf8",
      });
    };
    assert.equal(run([stopSummary, assistant, queued("一覧で見せて")]).status, 0);
    assert.equal(run([stopSummary, assistant, queued("開始日と期限を更新して。")]).status, 2);
  });
  test("止める文に「直す行だけ」を書く（設計案の 3）", () => {
    assert.match(runHook([stopSummary, queued("一覧で見せて")]).stderr, /直す行だけ/);
  });
  test("記録が読めないときは止めない（応答を止め続けないため）", () => {
    const r = spawnSync(process.execPath, [hook], {
      input: JSON.stringify({ tool_name: "Bash", transcript_path: path.join(dir, "ない.jsonl") }),
      encoding: "utf8",
    });
    assert.equal(r.status, 0);
  });
});
