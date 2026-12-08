// SC3-77：gh pr merge のとき、PR の最後のコミットが、PR の説明の「実施したテスト」の表のコミットと違えば止める。
// 実行：node --test tests/hooks/
// 起きたこと（2026-12-06、SC3-33）：実装のコミットを push せず、設計案の文書だけの PR（59bcfd1）をマージした。
// 説明の表には 2d985d6 と書いてあったが、マージの前に PR の最後のコミットと比べていなかった。
import assert from "node:assert/strict";
import { describe, test } from "node:test";

import { isPrMerge, mergeDecision, mergeTarget, run, testedCommits } from "../../.claude/hooks/guard-merge-head.mjs";

// PR の説明の見本（この PR の決まりの形：「### 実施したテスト」の表の1列目がコミット）
const body = (commits) => `## 何を変えるか

- 変えたこと

## 確かめたこと

### 実施したテスト

| コミット | 対象の中身のハッシュ | コマンド | 環境 | 結果 |
| --- | --- | --- | --- | --- |
${commits.map((c) => `| ${c} | \`backend\` abc1234 | \`uv run pytest\` | Windows 11 | 通った |`).join("\n")}

### NG から OK まで

| NG になったテスト | 原因 | 直したコミット | OK になった版 |
| --- | --- | --- | --- |
| テストA | 直す前 | 9999999 | 9999999 |

## 直しの証拠の表

| コミット | どの指摘の直しか | 何が変わるか | 戻すと落ちるテスト |
| --- | --- | --- | --- |
| 8888888 | 2回目の1 | 変わること | テストB |
`;
const HEAD = "2d985d6f0a1b2c3d4e5f60718293a4b5c6d7e8f9";

describe("guard-merge-head（SC3-77）", () => {
  test("gh pr merge のコマンドだけを対象にする（D1）", () => {
    assert.equal(isPrMerge("gh pr merge 121 --merge"), true);
    assert.equal(isPrMerge("cd x && gh pr merge --squash"), true);
    assert.equal(isPrMerge("GH_PROMPT_DISABLED=1 gh pr merge 5"), true);
    assert.equal(isPrMerge("gh pr view 121"), false);
    assert.equal(isPrMerge("gh pr create --title merge"), false);
    // heredoc の中の文字はコマンドとみなさない
    assert.equal(isPrMerge("cat <<'EOF'\ngh pr merge 1\nEOF"), false);
  });

  test("マージする PR の指定（番号・URL・ブランチ。なければ今のブランチ）", () => {
    assert.equal(mergeTarget("gh pr merge 121 --merge --delete-branch"), "121");
    assert.equal(mergeTarget("gh pr merge --merge 121"), "121");
    assert.equal(mergeTarget("gh pr merge https://github.com/o/r/pull/9 --squash"), "https://github.com/o/r/pull/9");
    assert.equal(mergeTarget("gh pr merge feature/SC3-1-x"), "feature/SC3-1-x");
    assert.equal(mergeTarget("gh pr merge --merge"), null);
    // 値を取る指定（--subject など）の値を、PR の指定と取り違えない
    assert.equal(mergeTarget('gh pr merge --subject "SC3-1 まとめ" 7'), "7");
    assert.equal(mergeTarget("gh pr merge -t x 8 --merge"), "8");
  });

  test("説明の「実施したテスト」の表の1列目のコミットだけを読む（D2）", () => {
    assert.deepEqual(testedCommits(body(["2d985d6", "`c85bbcc`"])), ["2d985d6", "c85bbcc"]);
    // 別の見出し（NG から OK まで）の表のコミットは読まない
    assert.equal(testedCommits(body(["2d985d6"])).includes("9999999"), false);
    // 直しの証拠の表（1列目がコミット）も読まない。読むと、直しのコミットが PR の最後なら、テストしていない版でも通る
    assert.deepEqual(testedCommits(body(["2d985d6"])), ["2d985d6"]);
    assert.equal(mergeDecision({ head: "8888888aaaa", body: body(["2d985d6"]) }).block, true);
    // 表がない（文書だけの PR）
    assert.deepEqual(testedCommits("## 何を変えるか\n\n文書だけ"), []);
    assert.deepEqual(testedCommits(""), []);
  });

  test("PR の最後のコミットが表のコミットと違えば止める（完了条件）", () => {
    // 12/6 の事故の形：表は 2d985d6、PR の最後は設計案の 59bcfd1
    const d = mergeDecision({ head: "59bcfd1aaaabbbbccccddddeeeeffff000011112", body: body(["2d985d6"]) });
    assert.equal(d.block, true);
    assert.match(d.message, /59bcfd1/);
    assert.match(d.message, /2d985d6/);
  });

  test("表のコミットのどれかが PR の最後のコミットと同じなら通す（短い形は前方一致。完了条件）", () => {
    assert.equal(mergeDecision({ head: HEAD, body: body(["2d985d6"]) }).block, false);
    assert.equal(mergeDecision({ head: HEAD, body: body(["c85bbcc", "2d985d6"]) }).block, false);
    // 大文字で書いても同じ
    assert.equal(mergeDecision({ head: HEAD, body: body(["2D985D6"]) }).block, false);
    assert.equal(mergeDecision({ head: HEAD, body: body([HEAD]) }).block, false);
  });

  test("表がない PR は通す（D3。完了条件）", () => {
    assert.equal(mergeDecision({ head: HEAD, body: "## 何を変えるか\n\n文書だけ" }).block, false);
  });

  test("PR の情報を読めなければ止める（D4）", () => {
    const failing = () => {
      throw new Error("gh: network down");
    };
    const r = run({ tool_input: { command: "gh pr merge 5 --merge" } }, failing);
    assert.equal(r.block, true);
    assert.match(r.message, /読めない|読めませんでした/);
    // 最後のコミットが空でも止める
    assert.equal(run({ tool_input: { command: "gh pr merge 5" } }, () => ({ headRefOid: "", body: "" })).block, true);
  });

  test("マージでないコマンドは PR を読まずに通す", () => {
    let called = false;
    const view = () => {
      called = true;
      return { headRefOid: HEAD, body: "" };
    };
    assert.equal(run({ tool_input: { command: "git status" } }, view).block, false);
    assert.equal(called, false);
  });

  test("読み出しには、コマンドの PR の指定を渡す", () => {
    let seen;
    const view = (target) => {
      seen = target;
      return { headRefOid: HEAD, body: body(["2d985d6"]) };
    };
    assert.equal(run({ tool_input: { command: "gh pr merge 121 --merge" } }, view).block, false);
    assert.equal(seen, "121");
    run({ tool_input: { command: "gh pr merge --merge" } }, view);
    assert.equal(seen, null);
  });
});
