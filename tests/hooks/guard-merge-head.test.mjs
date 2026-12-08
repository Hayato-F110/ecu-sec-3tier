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
    const view = (pr) => {
      seen = pr;
      return { headRefOid: HEAD, body: body(["2d985d6"]) };
    };
    assert.equal(run({ tool_input: { command: "gh pr merge 121 --merge" } }, view).block, false);
    assert.equal(seen.target, "121");
    run({ tool_input: { command: "gh pr merge --merge" } }, view);
    assert.equal(seen.target, null);
  });
});

// /code-review 2回目（最後）の指摘の直し（テストを先に書いた）
describe("guard-merge-head：レビュー2回目の指摘（SC3-77）", () => {
  const ok = () => ({ headRefOid: HEAD, body: body(["2d985d6"]) });
  const seenBy = () => {
    const seen = [];
    return { seen, view: (pr) => (seen.push(pr), ok()) };
  };

  test("指摘1：行の続きのあとの --auto・--repo も見る", () => {
    assert.equal(run({ tool_input: { command: "gh pr merge 121 `\n  --auto --merge" } }, ok).block, true);
    assert.equal(run({ tool_input: { command: "gh pr merge 121 \\\n  --auto" } }, ok).block, true);
    const { seen, view } = seenBy();
    run({ tool_input: { command: "gh pr merge 121 \\\r\n --repo o/other" } }, view);
    assert.equal(seen[0].repo, "o/other");
  });

  test("指摘2：シェルの指定・-ec・シェルに渡す heredoc・Invoke-Expression の中も見る。中の push も外に伝える", () => {
    for (const command of [
      'pwsh -NoProfile -Command "gh pr merge 121"',
      "bash -ec 'gh pr merge 121'",
      "bash <<'EOF'\ngh pr merge 121\nEOF",
      'Invoke-Expression "gh pr merge 121"',
      "iex 'gh pr merge 121'",
    ])
      assert.equal(isPrMerge(command), true, command);
    assert.equal(run({ tool_input: { command: "bash -c 'git push origin x' && gh pr merge 5" } }, ok).block, true);
    // シェルでないコマンドの heredoc は、今までどおり外す
    assert.equal(isPrMerge("cat <<'EOF'\ngh pr merge 121\nEOF"), false);
  });

  test("指摘3：$(gh …)・引用符の gh・住所つきの gh.exe も見る", () => {
    for (const command of [
      "echo $(gh pr merge 121)",
      '"gh" pr merge 121',
      "& 'gh' pr merge 121",
      "C:/Tools/GitHub/gh.exe pr merge 5",
      "/usr/bin/gh pr merge 5",
    ])
      assert.equal(isPrMerge(command), true, command);
  });

  test("指摘4：「コミット｜値」の表で、1行目がコミットの行でも読む", () => {
    const kv = "### 実施したテスト\n\n| コミット | `cca205b` |\n| --- | --- |\n| コマンド | `uv run pytest` |\n";
    assert.deepEqual(testedCommits(kv), ["cca205b"]);
    assert.equal(mergeDecision({ head: "cca205b1111", body: kv }).block, false);
  });

  test("指摘5：Set-Location -Path・Git Bash の /c/…・~ の場所を正しく渡す", () => {
    const { seen, view } = seenBy();
    run({ tool_input: { command: "Set-Location -Path x; gh pr merge 5" } }, view);
    assert.equal(seen[0].dir, "x");
    run({ tool_input: { command: "cd /c/Users/a && gh pr merge 5" } }, view);
    assert.equal(seen[1].dir, "c:/Users/a");
    run({ tool_input: { command: "cd ~/w && gh pr merge 5" } }, view);
    assert.equal(seen[2].dir.startsWith("~"), false, seen[2].dir);
  });

  test("指摘6：前の区切りで設定した GH_REPO も渡す", () => {
    const { seen, view } = seenBy();
    run({ tool_input: { command: "$env:GH_REPO='o/other'; gh pr merge 5" } }, view);
    assert.equal(seen[0].repo, "o/other");
    run({ tool_input: { command: "export GH_REPO=o/x; gh pr merge 5" } }, view);
    assert.equal(seen[1].repo, "o/x");
  });

  test("指摘7：太字の「実施したテスト」も節として読む", () => {
    const bold = "**実施したテスト**\n\n| コミット | 結果 |\n| --- | --- |\n| 2d985d6 | 通った |\n";
    assert.deepEqual(testedCommits(bold), ["2d985d6"]);
    assert.equal(mergeDecision({ head: "59bcfd1aaaa", body: bold }).block, true);
  });

  test("指摘8：引用符の中の \\\" で引用符を終わらせない", () => {
    assert.equal(isPrMerge('git commit -m "SC3-77 \\"x\\"; gh pr merge 1 を止める"'), false);
    // エスケープした引用符が1つだけのとき（組にならない）
    assert.equal(isPrMerge('git commit -m "a \\"; gh pr merge 1"'), false);
    // PowerShell の `" も同じ
    assert.equal(isPrMerge('git commit -m "a `"; gh pr merge 1"'), false);
  });

  test("指摘9：節の2つ目の表は、その表の列の名前で読む", () => {
    const two =
      "### 実施したテスト\n\n| 項目 | 値 |\n| --- | --- |\n| 環境 | Windows |\n\n| 対象 | コミット |\n| --- | --- |\n| API | 2d985d6 |\n";
    assert.deepEqual(testedCommits(two), ["2d985d6"]);
  });
});

// /code-review 1回目の指摘の直し（テストを先に書いた）
describe("guard-merge-head：レビュー1回目の指摘（SC3-77）", () => {
  const ok = () => ({ headRefOid: HEAD, body: body(["2d985d6"]) });
  const views = (map) => (pr) => map[pr.target];

  test("指摘1：見出しに続きがある・「コミット｜値」の表でも読む。節があるのにコミットがなければ止める", () => {
    // 見本の PR #51 の形
    const model = "### 実施したテスト（再現できるように）\n\n| 項目 | 値 |\n| --- | --- |\n| コミット | `cca205b` |\n| コマンド | `uv run pytest` |\n";
    assert.deepEqual(testedCommits(model), ["cca205b"]);
    // 列の名前が「コミット」の列を読む（1列目でなくても）
    const second = "### 実施したテスト\n\n| 対象 | コミット | 結果 |\n| --- | --- | --- |\n| API | 2d985d6 | 通った |\n";
    assert.deepEqual(testedCommits(second), ["2d985d6"]);
    // 節はあるが、コミットが1つもない → 止める（文書だけの PR とみなさない）
    const empty = "### 実施したテスト\n\n手元で流した。\n";
    assert.equal(mergeDecision({ head: HEAD, body: empty }).block, true);
  });

  test("指摘2：同じ呼び出しで push のあとにマージする・--auto は止める", () => {
    for (const command of [
      "git push origin feature/SC3-1-x && gh pr merge 5 --merge",
      "git -C x push; gh pr merge 5",
      "gh pr merge 5 --auto --merge",
    ])
      assert.equal(run({ tool_input: { command } }, ok).block, true, command);
    // マージのあとの push（別の操作）は止めない
    assert.equal(run({ tool_input: { command: "gh pr merge 5 --merge && git push origin main" } }, ok).block, false);
  });

  test("指摘3：1つのコマンドのすべてのマージを見る", () => {
    const view = views({ 120: ok(), 121: { headRefOid: "59bcfd1aaaa", body: body(["2d985d6"]) } });
    assert.equal(run({ tool_input: { command: "gh pr merge 120 --merge && gh pr merge 121 --merge" } }, view).block, true);
  });

  test("指摘4：PowerShell の {}・gh.exe・大文字・gh の前置きの指定・シェルに渡す文字も見る", () => {
    for (const command of [
      "if ($LASTEXITCODE -eq 0) { gh pr merge 121 --merge }",
      "if ($ok) {gh pr merge 121}",
      "GH.exe pr merge 121",
      "gh -R o/r pr merge 121",
      'bash -c "gh pr merge 121 --merge"',
      "pwsh -Command 'gh pr merge 121'",
      "gh\tpr\tmerge 121",
    ])
      assert.equal(isPrMerge(command), true, command);
    assert.equal(mergeTarget("if ($x) { gh pr merge 121 --merge }"), "121");
  });

  test("指摘5：--repo・GH_REPO・先頭の cd を、PR を読むときに渡す", () => {
    let seen;
    const view = (pr) => {
      seen = pr;
      return ok();
    };
    run({ tool_input: { command: "gh pr merge 5 --repo o/other --merge" } }, view);
    assert.equal(seen.repo, "o/other");
    run({ tool_input: { command: "gh -R o/x pr merge 5" } }, view);
    assert.equal(seen.repo, "o/x");
    run({ tool_input: { command: "GH_REPO=o/y gh pr merge 5" } }, view);
    assert.equal(seen.repo, "o/y");
    run({ tool_input: { command: "cd .claude/worktrees/SC3-1 && gh pr merge --merge" } }, view);
    assert.equal(seen.dir, ".claude/worktrees/SC3-1");
  });

  test("指摘6・7：引用符の中の文字はコマンドとみなさない。CRLF の heredoc も外す", () => {
    assert.equal(isPrMerge('git commit -m "SC3-77 Hook を足す (gh pr merge の前に止める)"'), false);
    assert.equal(isPrMerge("echo 'a; gh pr merge 1'"), false);
    assert.equal(isPrMerge("cat <<'EOF'\r\ngh pr merge 1\r\nEOF"), false);
    // EOF のあとに CRLF と次のコマンドが続く形（Windows で書いたスクリプト）
    assert.equal(isPrMerge("cat <<'EOF' > a.txt\r\ngh pr merge 1\r\nEOF\r\necho done"), false);
    assert.equal(mergeTarget('gh pr merge --subject "SC3-1 a; b" 7 --merge'), "7");
  });
});
