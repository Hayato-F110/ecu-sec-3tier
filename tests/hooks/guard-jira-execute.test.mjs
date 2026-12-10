// SC3-82 のテスト：汎用の書き込み（executeWrite）で課題を作るときも、3つの欄を確かめる。
// 元の場所（Hook が動く場所）が origin/main より古い版のときに、警告を出す（2026-12-10 にオーナーが承認。案 A）
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { createInputOf, JIRA_KEY } from "../../.claude/hooks/guard-jira-fields.mjs";
import { staleWarning } from "../../.claude/hooks/main-checkout-stale.mjs";

const hook = (name) => fileURLToPath(new URL(`../../.claude/hooks/${name}`, import.meta.url));
const runHook = (name, input, env = {}) =>
  spawnSync(process.execPath, [hook(name)], {
    input: JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, ...env },
  });

const FULL = [
  { id: "customfield_10016", value: 2 },
  { key: "duedate", value: "2026-12-12" },
  { id: "customfield_10015", value: "2026-12-12" },
];
const viaExecute = (inputs, name = "createJiraIssue") => ({
  tool_name: "mcp__claude_ai_Atlassian_MCP__executeWrite",
  tool_input: { name, cloudId: "x", inputs },
});

describe("guard-jira-fields：executeWrite で課題を作る（SC3-82）", () => {
  test("作る操作の入力を取り出す：createJiraIssue はそのまま、executeWrite は inputs", () => {
    const input = { projectKey: JIRA_KEY, issueType: "Task", fields: FULL };
    assert.deepEqual(createInputOf("mcp__x__createJiraIssue", input), input);
    assert.deepEqual(createInputOf("mcp__x__executeWrite", { name: "createJiraIssue", inputs: input }), input);
    assert.deepEqual(createInputOf("mcp__x__executeWrite", { name: " CreateJiraIssue ", inputs: input }), input);
  });
  test("3：課題を作る操作ではない（リンク・コメントなど）は取り出さない", () => {
    for (const name of ["createJiraIssueLink", "createJiraIssueRemoteIssueLink", "addCommentToJiraIssue"])
      assert.equal(createInputOf("mcp__x__executeWrite", { name, inputs: { projectKey: JIRA_KEY } }), null, name);
    assert.equal(createInputOf("mcp__x__editJiraIssue", { projectKey: JIRA_KEY }), null);
  });
  test("1：ポイントが抜けた課題を作ると止める", () => {
    const r = runHook("guard-jira-fields.mjs", viaExecute({ projectKey: JIRA_KEY, issueType: "Task", fields: FULL.slice(1) }));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /ポイント/);
  });
  test("2：3つの欄がそろった課題は通す。よそのプロジェクト・エピックも通す", () => {
    assert.equal(runHook("guard-jira-fields.mjs", viaExecute({ projectKey: JIRA_KEY, issueType: "Task", fields: FULL })).status, 0);
    assert.equal(runHook("guard-jira-fields.mjs", viaExecute({ projectKey: "OTHER", issueType: "Task" })).status, 0);
    assert.equal(runHook("guard-jira-fields.mjs", viaExecute({ projectKey: JIRA_KEY, issueType: "Epic" })).status, 0);
  });
  test("3：課題を作る操作ではない executeWrite は通す", () => {
    const r = runHook("guard-jira-fields.mjs", viaExecute({ inwardIssue: `${JIRA_KEY}-1`, outwardIssue: `${JIRA_KEY}-2` }, "createJiraIssueLink"));
    assert.equal(r.status, 0);
  });
  test("4：形が読めない課題の作成（inputs がない・プロジェクトのキーが読めない）は止める", () => {
    for (const inputs of [undefined, "壊れた", { project: { key: JIRA_KEY }, issueType: "Task" }]) {
      const r = runHook("guard-jira-fields.mjs", viaExecute(inputs));
      assert.equal(r.status, 2, JSON.stringify(inputs));
      assert.match(r.stderr, /読めない/);
    }
  });
  test("executeWrite で作るときも、スプリントの指定を止める", () => {
    const r = runHook("guard-jira-fields.mjs", viaExecute({ projectKey: JIRA_KEY, issueType: "Task", fields: FULL, assignToSprint: 46 }));
    assert.equal(r.status, 2);
    assert.match(r.stderr, /スプリント/);
  });
});

describe("main-checkout-stale：元の場所が古い版なら警告する（SC3-82）", () => {
  const work = fileURLToPath(new URL(`../../tmp/hook-tests-stale-${process.pid}/`, import.meta.url));
  after(() => rmSync(work, { recursive: true, force: true }));
  const git = (...args) => {
    const r = spawnSync("git", ["-C", work, ...args], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  // 古い版 old と新しい版 new を作り、origin/main を new に置く
  mkdirSync(work, { recursive: true });
  git("init", "-q");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "old");
  const oldCommit = git("rev-parse", "HEAD");
  writeFileSync(`${work}a.txt`, "x");
  git("add", "a.txt");
  git("-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "-m", "new");
  const newCommit = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/main", newCommit);

  test("6：HEAD が origin/main を含まない（古い版を取り出した）なら警告の文を返す", () => {
    git("checkout", "-q", "--detach", oldCommit);
    const w = staleWarning(work);
    assert.match(w, /古い/);
    assert.match(w, /Hook/);
    assert.match(w, new RegExp(oldCommit.slice(0, 7)));
  });
  test("7：HEAD が origin/main を含むなら何も返さない", () => {
    git("checkout", "-q", "--detach", newCommit);
    assert.equal(staleWarning(work), "");
  });
  test("origin/main がない・Git でない場所では何も返さない", () => {
    assert.equal(staleWarning(`${work}nai`), "");
  });
  test("実際に動かす：古い版なら、追加の文脈（additionalContext）で Claude に伝える。止めない", () => {
    git("checkout", "-q", "--detach", oldCommit);
    for (const event of ["SessionStart", "PostToolUse"]) {
      const r = runHook("main-checkout-stale.mjs", { hook_event_name: event }, { CLAUDE_PROJECT_DIR: work });
      assert.equal(r.status, 0);
      const out = JSON.parse(r.stdout);
      assert.equal(out.hookSpecificOutput.hookEventName, event);
      assert.match(out.hookSpecificOutput.additionalContext, /古い/);
    }
    git("checkout", "-q", "--detach", newCommit);
    const r = runHook("main-checkout-stale.mjs", { hook_event_name: "PostToolUse" }, { CLAUDE_PROJECT_DIR: work });
    assert.equal(r.status, 0);
    assert.equal(r.stdout, "");
  });
});
