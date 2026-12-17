// .claude/hooks/ の判定の関数のテスト。Node の標準のテスト機能だけを使う（追加の依存なし）。
// 実行：node --test tests/hooks/
// nori-adventure の tests/hooks/*.test.ts（Vitest）から、このプロジェクトで使う判定を選んで移した。
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { checkCli, checkTerraform } from "../../.claude/hooks/guard-aws-cost.mjs";
import {
  asTransition,
  doneDecision,
  evidenceTableOf,
  keyOf,
} from "../../.claude/hooks/guard-done-evidence.mjs";
import { findDestructive } from "../../.claude/hooks/guard-delete.mjs";
import { findInlineBackslashRisk } from "../../.claude/hooks/guard-inline-backslash.mjs";
import {
  findMissingJiraFields,
  findSprintAssignment,
  missingFieldsMessage,
  findSprintMove,
  JIRA_KEY,
} from "../../.claude/hooks/guard-jira-fields.mjs";
import {
  findCheckPipe,
  findLongForeground,
} from "../../.claude/hooks/guard-long-foreground.mjs";
import { findSkippedCheck } from "../../.claude/hooks/guard-no-verify.mjs";
import { findStash, isStashAway, stashDecision } from "../../.claude/hooks/guard-settings-stash.mjs";
import { findEnglishLines } from "../../.claude/hooks/japanese-reply.mjs";
import { findUndefinedTerms } from "../../.claude/hooks/plain-terms.mjs";
import {
  findCopyReason,
  findPathReason,
  findSecretInText,
} from "../../.claude/hooks/protect-secrets.mjs";
import {
  hasFixEvidenceTable,
  isCodeFile,
  jiraKeyDecision,
  pastTranscripts,
  prBodyOf,
  reviewDecision,
  reviewTarget,
} from "../../.claude/hooks/review-before-pr.mjs";
import { idleStopReason } from "../../.claude/hooks/no-idle-stop.mjs";
import { findWaitWithoutNext, waitStopReason } from "../../.claude/hooks/wait-needs-next.mjs";
import {
  findMissingAnswerSection,
  findMissingInterimLinks,
  findUnansweredMessages,
  HEADING,
  visibleReplies,
  queuedMessagesOfThisTurn,
} from "../../.claude/hooks/answer-in-final.mjs";

const ROOT = "C:/work/repo";

describe("protect-secrets", () => {
  test("秘密のファイルを止める", () => {
    for (const p of [".env", "backend/.env", ".env.local", "id_ed25519", "infra/terraform.tfstate",
      "infra/terraform.tfstate.backup", "infra/prod.tfvars", "~/.aws/credentials", "secrets/db.txt"]) {
      assert.notEqual(findPathReason(p, ROOT, ROOT), null, p);
    }
  });
  test("見本や普通のファイルは通す", () => {
    for (const p of ["env.example", "backend/app/main.py", "infra/main.tf", "infra/variables.tf"]) {
      assert.equal(findPathReason(p, ROOT, ROOT), null, p);
    }
  });
  test("鍵らしい文字列を見つける（テストの中では組み立てて書く）", () => {
    assert.notEqual(findSecretInText(`key = ${"AKIA"}${"A".repeat(16)}`), null);
    assert.notEqual(findSecretInText(`-----BEGIN ${"RSA PRIVATE"} KEY-----`), null);
    assert.equal(findSecretInText("password_hash = bcrypt.hash(pw)"), null);
  });
  // SC3-72：infra を丸ごと写すと、名前を書かなくても tfstate（RDS のパスワードが平文で入る）が写る
  test("infra のフォルダ・.terraform・* を写す・固めるコマンドを止める（SC3-72）", () => {
    for (const c of [
      "cp -r infra tmp/x",
      "cp -R infra/classic/ tmp/x/",
      "cp -a ./infra/classic tmp/x",
      "cp -f -r infra tmp/x",
      "cp -fr infra tmp/x",
      "cp infra/classic/* tmp/x/",
      "cp -t tmp/x -r infra/classic",
      "cp -r infra/classic/.terraform tmp/x",
      "cd backend && cp -r ../infra ../tmp/x",
      "rsync -a infra/ tmp/x/",
      "tar -czf tmp/x.tgz infra",
      "zip -r tmp/x.zip infra/classic",
      "Copy-Item -Recurse infra tmp/x",
      "Copy-Item -Path infra\\classic -Destination tmp\\x -Recurse",
      "copy-item infra/classic/*.* tmp/x",
      "cpi -r infra tmp/x",
      "Compress-Archive -Path infra -DestinationPath tmp/x.zip",
      "robocopy infra\\classic tmp\\x /E",
      "xcopy infra\\classic tmp\\x /E /I",
      "git status; cp -r infra tmp/x",
      "cp -r .claude/worktrees/SC3-19/infra tmp/x",
    ]) {
      assert.notEqual(findCopyReason(c, ROOT), null, c);
    }
  });
  // SC3-72 のレビュー1回目：親のフォルダごと写す、引数の書き方を変える、でのすり抜け
  test("infra を含む親のフォルダや、書き方を変えた写すコマンドも止める（SC3-72 レビュー1回目）", () => {
    for (const c of [
      "tar -czf tmp/repo.tgz .",
      "cp -r . tmp/x",
      "cd backend && cp -r .. ../tmp/x",
      "Compress-Archive -Path * -DestinationPath tmp/x.zip",
      "cp -r .claude/worktrees/SC3-19 tmp/x",
      "cp -r .claude/worktrees/* tmp/x",
      "robocopy infra\\classic tmp\\x /E /XF README.md",
      "robocopy infra\\classic tmp\\x /E /XD .git",
      "cp -rt tmp/x infra",
      "Copy-Item backend,infra tmp/x -Recurse",
      "Copy-Item -Path:infra -Destination:tmp/x -Recurse",
      "Copy-Item -Destin tmp/x infra",
      "Copy-Item -LiteralP infra -Destination tmp/x -Recurse",
      "C:\\Windows\\System32\\robocopy.exe infra tmp\\x /E",
      "tar -czf tmp/x.tgz -C infra .",
    ]) {
      assert.notEqual(findCopyReason(c, ROOT), null, c);
    }
    for (const c of [
      "tar -xzf tmp/backup.tgz -C infra/classic",
      "cp -r tests/infra tmp/x",
      "cp infra/classic/main.tf .",
      "Copy-Item -Path:infra/classic/main.tf -Destination:tmp/x",
      "robocopy infra\\classic tmp\\x *.tf /XF README.md",
      "scp -c aes128-ctr tmp/a.txt host:/tmp/",
    ]) {
      assert.equal(findCopyReason(c, ROOT), null, c);
    }
  });
  // SC3-72 のレビュー2回目：パイプで渡す、前置きのコマンド、find -exec、隣の作業場所
  test("パイプ・前置き・find -exec・infra を含むフォルダで写すコマンドも止める（SC3-72 レビュー2回目）", () => {
    const sibling = mkdtempSync(path.join(os.tmpdir(), "sc3-72-"));
    mkdirSync(path.join(sibling, "infra", "classic"), { recursive: true });
    try {
      for (const c of [
        "Get-ChildItem infra -Recurse | Copy-Item -Destination tmp/x",
        "Get-ChildItem infra/classic | Compress-Archive -DestinationPath tmp/x.zip",
        "gci -Path infra -Recurse | cpi -Destination tmp/x",
        "ls infra/classic | xargs -I{} cp -r infra/classic/{} tmp/x",
        "find infra -type f -exec cp {} tmp/x \\;",
        "find infra -type f | xargs cp -t tmp/x",
        "env cp -r infra tmp/x",
        "command cp -r infra tmp/x",
        "nohup cp -r infra tmp/x",
        "time cp -r infra tmp/x",
        `cp -r ${sibling} tmp/x`,
        "cp -r infra tmp/x 2>&1",
      ]) {
        assert.notEqual(findCopyReason(c, ROOT), null, c);
      }
    } finally {
      rmSync(sibling, { recursive: true, force: true });
    }
    for (const c of [
      "cp tmp/a.tf infra/classic/ 2>/dev/null",
      "cp tmp/a.tf infra/classic/ > tmp/log.txt",
      "Get-ChildItem infra/classic | Select-Object Name",
      "Get-ChildItem infra/classic/*.tf | Copy-Item -Destination tmp/x",
      "Get-ChildItem infra/classic -Filter *.tf | Copy-Item -Destination tmp/x",
      "find infra -name '*.tf' -exec cp {} tmp/x \\;",
      "find infra -type f | wc -l",
      "env FOO=1 node --test tests/hooks/",
    ]) {
      assert.equal(findCopyReason(c, ROOT), null, c);
    }
  });
  test("Hook を動かすと、infra を丸ごと写すコマンドを止め、.tf を選んで写すコマンドは通す（SC3-72）", () => {
    const hook = fileURLToPath(new URL("../../.claude/hooks/protect-secrets.mjs", import.meta.url));
    const run = (tool, command) =>
      spawnSync(process.execPath, [hook], {
        input: JSON.stringify({ tool_name: tool, tool_input: { command }, cwd: ROOT }),
        env: { ...process.env, CLAUDE_PROJECT_DIR: ROOT },
        encoding: "utf8",
      });
    const blocked = run("Bash", "cp -r infra tmp/x");
    assert.equal(blocked.status, 2, blocked.stderr);
    assert.match(blocked.stderr, /terraform\.tfstate が一緒に写る/);
    assert.equal(run("PowerShell", "Copy-Item -Recurse infra tmp/x").status, 2);
    assert.equal(run("Bash", "cp infra/classic/*.tf tmp/x/").status, 0);
  });
  test("名前・拡張子で選んで写すコマンドと、写さないコマンドは通す（SC3-72）", () => {
    for (const c of [
      "cp infra/classic/main.tf tmp/x/",
      "cp infra/classic/*.tf tmp/x/",
      "cp infra/classic/.terraform.lock.hcl tmp/x/",
      "cp tmp/x/main.tf infra/classic/",
      "Copy-Item infra/classic/ec2.tf -Destination tmp/x",
      "Copy-Item -Path tmp/a.tf -Destination infra/classic",
      "robocopy infra\\classic tmp\\x *.tf",
      "cp -r backend tmp/x",
      "ls infra/classic",
      "terraform -chdir=infra/classic plan",
      "git diff infra",
    ]) {
      assert.equal(findCopyReason(c, ROOT), null, c);
    }
  });
});

describe("guard-delete", () => {
  test("消す操作・履歴の書き換えを見つける", () => {
    assert.equal(findDestructive("rm -f a.txt", "Bash"), "rm");
    assert.equal(findDestructive("git reset --hard HEAD~1", "Bash"), "git reset --hard");
    assert.equal(findDestructive("git push --force origin x", "Bash"), "git push --force");
    assert.equal(findDestructive("Remove-Item tmp -Recurse", "PowerShell"), "Remove-Item");
  });
  test("例外（マージ済みのブランチの -d）とふつうの操作は通す", () => {
    assert.equal(findDestructive("git branch -d feature/SC3-1-x", "Bash"), null);
    assert.equal(findDestructive("git status && git diff", "Bash"), null);
  });
});

describe("guard-no-verify", () => {
  test("確認を飛ばす指定を止める", () => {
    assert.notEqual(findSkippedCheck('git commit --no-verify -m "x"'), null);
    assert.notEqual(findSkippedCheck("git commit -nm x"), null);
  });
  test("コミットの文の中の言葉では止めない", () => {
    assert.equal(findSkippedCheck('git commit -m "--no-verify を使わない"'), null);
  });
});

describe("guard-settings-stash", () => {
  const changed = [" M .claude/settings.json"];
  test("退避する git stash を見分ける", () => {
    for (const c of ["git stash", "git stash push -u", "git stash save x", "git stash -u", "git stash -p",
      "git -C ../x stash push", "git status && git stash"]) {
      assert.equal(isStashAway(c), true, c);
    }
  });
  test("退避しない操作は stash と見なさない", () => {
    for (const c of ["git stash list", "git stash show -p", "git stash apply abc", "git stash pop",
      "git status", 'git commit -m "git stash を使わない"']) {
      assert.equal(isStashAway(c), false, c);
    }
  });
  test(".claude/ に未コミットの変更があれば止める", () => {
    assert.notEqual(stashDecision("git stash push -u", changed), null);
  });
  test(".claude/ に変更がなければ通す", () => {
    assert.equal(stashDecision("git stash push -u", []), null);
  });
  test("退避しない操作は、変更があっても通す", () => {
    assert.equal(stashDecision("git stash list", changed), null);
  });
  // ここから SC3-94 のレビュー1回目の指摘
  test("指摘4：場所つきの git・かっこ・git の前の値つきの指定でも、退避の stash を見分ける", () => {
    for (const c of ["/usr/bin/git stash", '"C:\\Program Files\\Git\\bin\\git.exe" stash', "(git stash -u)",
      "echo $(git stash)", "{ git stash; }", "git --git-dir x stash", "git --work-tree x stash push"]) {
      assert.equal(isStashAway(c), true, c);
    }
    assert.equal(isStashAway("git --git-dir stash list"), false);
  });
  test("指摘3：stash が働く場所（-C の値・直前の cd）を取り出す", () => {
    assert.equal(findStash("git -C ../x stash push").dir, "../x");
    assert.equal(findStash("cd ../y && git stash").dir, "../y");
    assert.equal(findStash("git stash").dir, null);
    assert.equal(findStash("git stash list"), null);
  });
  test("指摘2：-a・--all は、変更が見えなくても止める（Git の対象外の設定も退避するため）", () => {
    for (const c of ["git stash -a", "git stash --all", "git stash push --all -m x"]) {
      assert.notEqual(stashDecision(c, []), null, c);
    }
  });
  // ここから SC3-94 のレビュー2回目の指摘
  test("2回目の指摘1：1つのコマンドに stash が2つあれば、あとの -a も見る", () => {
    assert.notEqual(stashDecision("git stash; git stash -a", []), null);
  });
  test("2回目の指摘3：-C は直前の cd の先から読み、いくつあればつなぐ", () => {
    assert.equal(findStash("cd a && git -C b stash").dir, "a/b");
    assert.equal(findStash("git -C a -C b stash").dir, "a/b");
    assert.equal(findStash("cd a && git -C C:/x stash").dir, "C:/x");
  });
  test("2回目の指摘3：--git-dir・--work-tree は場所を決められないので、いつも止める", () => {
    for (const c of ["git --git-dir=../x/.git --work-tree=../x stash", "git --work-tree ../x stash", "git --git-dir x stash"]) {
      assert.notEqual(stashDecision(c, []), null, c);
    }
  });
  test("2回目の指摘4：& で裏に回した次の git stash も見る", () => {
    assert.equal(isStashAway("git status & git stash"), true);
    assert.equal(isStashAway("echo x &git stash"), true);
    assert.equal(isStashAway("git status 2>&1 && git log"), false);
  });
  test("2回目の指摘5：--all の省略形（--al・--a）も -a とみなす", () => {
    for (const c of ["git stash push --al", "git stash --a"]) {
      assert.notEqual(stashDecision(c, []), null, c);
    }
    assert.equal(stashDecision("git stash push --keep-index", []), null);
  });
  describe("実際に動かす", () => {
    const hook = fileURLToPath(new URL("../../.claude/hooks/guard-settings-stash.mjs", import.meta.url));
    const work = mkdtempSync(path.join(os.tmpdir(), "sc3-94-"));
    after(() => rmSync(work, { recursive: true, force: true }));
    const git = (dir, ...args) =>
      spawnSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        encoding: "utf8",
      });
    const dirty = path.join(work, "dirty");
    const clean = path.join(work, "clean");
    for (const dir of [dirty, clean]) {
      mkdirSync(path.join(dir, ".claude"), { recursive: true });
      mkdirSync(path.join(dir, "backend"), { recursive: true });
      writeFileSync(path.join(dir, ".claude", "settings.json"), "{}\n");
      writeFileSync(path.join(dir, "backend", "a.txt"), "a\n");
      git(dir, "init", "-q");
      git(dir, "add", ".");
      git(dir, "commit", "-q", "-m", "init");
    }
    writeFileSync(path.join(dirty, ".claude", "settings.json"), '{"changed":true}\n');
    const run = (cwd, command, raw) =>
      spawnSync(process.execPath, [hook], {
        input: raw ?? JSON.stringify({ tool_name: "Bash", tool_input: { command }, cwd }),
        encoding: "utf8",
      }).status;
    test("指摘1：作業の場所がサブフォルダでも、.claude/ の変更を見つけて止める", () => {
      assert.equal(run(path.join(dirty, "backend"), "git stash"), 2);
    });
    test("指摘3：-C・cd で別の場所の stash を呼ぶと、その場所の変更で止める", () => {
      assert.equal(run(clean, `git -C ${dirty.replace(/\\/g, "/")} stash`), 2);
      assert.equal(run(clean, `cd ${dirty.replace(/\\/g, "/")} && git stash`), 2);
    });
    test("変更のない場所では通す", () => {
      assert.equal(run(clean, "git stash"), 0);
      assert.equal(run(path.join(clean, "backend"), "git stash"), 0);
    });
    test("指摘5：入力が読めないなど Hook が失敗したら、止める側に倒す", () => {
      assert.equal(run(clean, "", "{not json"), 2);
    });
  });
});

describe("guard-inline-backslash", () => {
  test("インラインのコードの Windows のパスを止める", () => {
    assert.notEqual(findInlineBackslashRisk(String.raw`python -c "open('C:\data\x.txt')"`), null);
  });
  test("ファイルを実行するのは通す", () => {
    assert.equal(findInlineBackslashRisk(String.raw`python tools\seed.py`), null);
  });
});

describe("guard-long-foreground", () => {
  test("長い処理を表で流すと止める", () => {
    assert.equal(findLongForeground("uv run pytest", false), "pytest");
    assert.equal(findLongForeground("cd backend && pytest -q", false), "pytest");
    assert.equal(findLongForeground("docker compose up", false), "docker compose up（-d なし）");
    assert.equal(findLongForeground("terraform -chdir=infra apply", false), "terraform plan / apply / destroy");
    assert.equal(findLongForeground("gh pr checks 3 --watch", false), "CI の見張り");
  });
  test("裏で動かす・すぐ終わるものは通す", () => {
    assert.equal(findLongForeground("uv run pytest", true), null);
    assert.equal(findLongForeground("docker compose up -d db", false), null);
    assert.equal(findLongForeground("docker compose ps", false), null);
    assert.equal(findLongForeground('git commit -m "pytest を足す"', false), null);
  });
  test("検査をパイプにつなぐと止める（終了コードが隠れる）", () => {
    assert.notEqual(findCheckPipe("uv run pytest | tail -5"), null);
    assert.equal(findCheckPipe("set -o pipefail; uv run pytest | tail -5"), null);
    assert.equal(findCheckPipe("uv run pytest > tmp/check.txt 2>&1"), null);
  });
});

describe("guard-jira-fields", () => {
  const base = { projectKey: JIRA_KEY, issueType: "ストーリー" };
  test("ポイント・期限・開始日がなければ止める", () => {
    assert.equal(findMissingJiraFields({ ...base, additional_fields: {} }).length, 3);
  });
  test("そろっていれば通す。よそのプロジェクトとエピックは見ない", () => {
    const ok = { customfield_10016: 3, duedate: "2026-12-01", customfield_10015: "2026-11-30" };
    assert.equal(findMissingJiraFields({ ...base, additional_fields: ok }).length, 0);
    // nori-adventure のポイントの欄（このプロジェクトにはない）を使ったら止める
    assert.equal(findMissingJiraFields({ ...base, additional_fields: { ...ok, customfield_10034: 3 } }).length, 1);
    assert.equal(findMissingJiraFields({ projectKey: "OTHER", additional_fields: {} }).length, 0);
    assert.equal(findMissingJiraFields({ ...base, issueType: "エピック", additional_fields: {} }).length, 0);
  });
  // SC3-80：createJiraIssue の今の書き方（fields の一覧。{id|key|name, value}）。2026-12-08 に道具の形が変わった
  const list = [
    { id: "customfield_10016", value: 2 },
    { key: "duedate", value: "2026-12-09" },
    { id: "customfield_10015", value: "2026-12-09" },
  ];
  test("SC3-80：fields の一覧で3つの欄がそろっていれば通す（完了条件）", () => {
    assert.deepEqual(findMissingJiraFields({ ...base, fields: list }), []);
    // 欄の名前で書いても読む（大文字・小文字は区別しない）
    const byName = [
      { name: "Story point estimate", value: 2 },
      { name: "期限", value: "2026-12-09" },
      { name: "開始日", value: "2026-12-09" },
    ];
    assert.deepEqual(findMissingJiraFields({ ...base, fields: byName }), []);
    assert.deepEqual(
      findMissingJiraFields({ ...base, fields: [{ name: "due date", value: "2026-12-09" }, list[0], list[2]] }),
      [],
    );
  });
  for (const [i, label] of [
    [0, "ポイント"],
    [1, "期限"],
    [2, "開始日"],
  ])
    test(`SC3-80：fields の一覧で${label}が抜けていれば止める（完了条件）`, () => {
      const without = list.filter((_, n) => n !== i);
      const reasons = findMissingJiraFields({ ...base, fields: without });
      assert.equal(reasons.length, 1);
      assert.match(reasons[0], new RegExp(label));
      // 値が空でも抜けと同じ
      const blank = list.map((e, n) => (n === i ? { ...e, value: "" } : e));
      assert.equal(findMissingJiraFields({ ...base, fields: blank }).length, 1);
    });
  test("SC3-80：fields の一覧に使わないポイントの欄があれば止める", () => {
    assert.equal(findMissingJiraFields({ ...base, fields: [...list, { id: "customfield_10034", value: 3 }] }).length, 1);
  });
  test("SC3-80：fields の一覧にスプリントの欄があれば止める（完了条件）", () => {
    for (const entry of [
      { id: "customfield_10020", value: 15 },
      { name: "Sprint", value: 15 },
      { name: "スプリント", value: "SC3 Sprint 6" },
    ])
      assert.equal(findSprintAssignment({ ...base, fields: [...list, entry] }).length, 1, JSON.stringify(entry));
    // 空のスプリントの欄は「指定しない」
    assert.equal(findSprintAssignment({ ...base, fields: [...list, { id: "customfield_10020", value: null }] }).length, 0);
    assert.equal(findSprintAssignment({ ...base, fields: list }).length, 0);
  });
  // SC3-80 レビュー1回目の指摘1：名前「Story Points」は、SC3 のポイントの欄（Story point estimate）と別の欄の名前。
  // ポイントの欄とみなさず、ポイントがないとして止める
  test("SC3-80：名前「Story Points」はポイントの欄とみなさない（レビュー1回目の指摘1）", () => {
    const reasons = findMissingJiraFields({ ...base, fields: [{ name: "Story Points", value: 3 }, list[1], list[2]] });
    assert.ok(reasons.some((r) => /ポイント/.test(r)), JSON.stringify(reasons));
  });
  // 指摘2：同じ欄を2回書くと、後の値だけで判断していた（スプリントの値を空の値で隠せた）
  test("SC3-80：同じ欄が2回あれば止める（レビュー1回目の指摘2）", () => {
    const hidden = [...list, { id: "customfield_10020", value: 15 }, { id: "customfield_10020", value: null }];
    assert.equal(findSprintAssignment({ ...base, fields: hidden }).length, 1);
    // 名前と ID で同じ欄を2回書いても止める（エピックでも）
    const twice = [...list, { name: "期限", value: "2026-12-10" }];
    assert.ok(findMissingJiraFields({ ...base, fields: twice }).some((r) => /2回/.test(r)));
    const epicHidden = [{ name: "Sprint", value: 15 }, { id: "customfield_10020", value: "" }];
    assert.equal(findSprintAssignment({ ...base, issueType: "エピック", fields: epicHidden }).length, 1);
  });
  // 指摘4（前からある）：空白だけの文字列・空の配列・空のオブジェクトも、抜けと同じ
  test("SC3-80：空白だけ・空の配列・空のオブジェクトの値は抜けとみなす（レビュー1回目の指摘4）", () => {
    for (const value of ["  ", [], {}]) {
      const blank = list.map((e, n) => (n === 1 ? { ...e, value } : e));
      assert.equal(findMissingJiraFields({ ...base, fields: blank }).length, 1, JSON.stringify(value));
    }
  });
  // レビュー2回目の指摘1：汎用の書き込み（executeWrite）の inputs に fields の一覧の形でスプリントを入れても止める
  test("SC3-80：汎用の書き込みの fields の一覧のスプリントも止める（レビュー2回目の指摘1）", () => {
    for (const entry of [
      { name: "Sprint", value: 15 },
      { id: "customfield_10020", value: 15 },
    ])
      assert.equal(
        findSprintMove("mcp__x__executeWrite", {
          name: "createJiraIssue",
          inputs: { projectKey: "SC3", fields: [...list, entry] },
        }).length,
        1,
        JSON.stringify(entry),
      );
    // 空のスプリントは通す
    assert.equal(
      findSprintMove("mcp__x__executeWrite", {
        name: "createJiraIssue",
        inputs: { projectKey: "SC3", fields: [...list, { name: "Sprint", value: null }] },
      }).length,
      0,
    );
  });
  // レビュー2回目の指摘2：欄の指定（id・key・name）の空の値・前後の空白・大文字小文字の違いですり抜けない
  test("SC3-80：欄の指定の空の値・空白・大文字小文字ですり抜けない（レビュー2回目の指摘2）", () => {
    for (const entry of [
      { id: "", name: "Sprint", value: 15 },
      { name: " Sprint ", value: 15 },
      { id: "customfield_10016", name: "Sprint", value: 15 },
    ])
      assert.equal(findSprintAssignment({ ...base, fields: [...list, entry] }).length, 1, JSON.stringify(entry));
    const twice = [...list, { id: "CUSTOMFIELD_10015", value: "" }];
    assert.ok(findMissingJiraFields({ ...base, fields: twice }).some((r) => /2回/.test(r)));
    // 同じ欄を id と name の両方で指定した1件は、2回とみなさない
    const both = [{ id: "customfield_10016", name: "Story point estimate", value: 2 }, list[1], list[2]];
    assert.deepEqual(findMissingJiraFields({ ...base, fields: both }), []);
  });
  test("SC3-80：止める文は、今の書き方（fields）を案内する", () => {
    const message = missingFieldsMessage(["期限（duedate） がない"]);
    assert.match(message, /fields の一覧/);
    // 今の道具では渡せない、前の書き方は案内しない
    assert.doesNotMatch(message, /additional_fields/);
  });
  test("スプリントに入れる操作を止める（入れるのはオーナー）", () => {
    assert.equal(findSprintAssignment({ ...base, assignToSprint: 12 }).length, 1);
    assert.equal(
      findSprintMove("mcp__x__editJiraIssue", { issueIdOrKey: `${JIRA_KEY}-3`, fields: { sprint: 1 } }).length,
      1,
    );
    assert.equal(findSprintMove("mcp__x__editJiraIssue", { issueIdOrKey: "OTHER-3", fields: { sprint: 1 } }).length, 0);
  });
});

describe("guard-aws-cost", () => {
  test("費用ゼロのガードレールに反する Terraform を止める", () => {
    assert.equal(checkTerraform('resource "aws_nat_gateway" "n" {}').block.length, 1);
    assert.equal(checkTerraform("  multi_az = true").block.length, 1);
    assert.equal(checkTerraform("  publicly_accessible = true").block.length, 1);
    assert.equal(checkTerraform("  from_port = 22\n  to_port = 22").block.length, 1);
    assert.equal(checkTerraform('resource "aws_secretsmanager_secret" "s" {}').block.length, 1);
  });
  test("大きなインスタンスは確認を出し、micro・small とコメントは通す", () => {
    assert.equal(checkTerraform('instance_class = "db.m5.large"').ask.length, 1);
    const ok = checkTerraform('instance_class = "db.t4g.micro"\ninstance_type = "t3.small"\n# multi_az = true');
    assert.deepEqual(ok, { block: [], ask: [] });
  });
  test("aws CLI の有料の操作を止める", () => {
    assert.equal(checkCli("aws ec2 create-nat-gateway --subnet-id x").length, 1);
    assert.equal(checkCli("aws sts get-caller-identity").length, 0);
  });
});

describe("guard-done-evidence", () => {
  const TABLE = ["| 完了条件 | 証拠 | 結果 |", "| --- | --- | --- |", "| テストが通る | [PR #3](https://github.com/o/r/pull/3) | 達成 |"].join("\n");
  // 会話の記録の形：道具の呼び出し（assistant）と、その結果（user）
  const comment = (key, body, id = "t1", isError = false) => [
    { message: { content: [{ type: "tool_use", id, name: "mcp__x__addOrEditJiraIssueComment", input: { issueIdOrKey: key, commentBody: body } }] } },
    { message: { content: [{ type: "tool_result", tool_use_id: id, is_error: isError, content: "ok" }] } },
  ];
  const done = (key) => ({ issueIdOrKey: key, transitionId: "31" });

  test("証拠の表のコメントがなければ止める", () => {
    assert.notEqual(doneDecision(done("SC3-8"), []), null);
    // 別の課題に書いた表は数えない
    assert.notEqual(doneDecision(done("SC3-8"), comment("SC3-9", TABLE)), null);
    // 失敗したコメントは数えない
    assert.notEqual(doneDecision(done("SC3-8"), comment("SC3-8", TABLE, "t1", true)), null);
    // 表でない文だけのコメントは数えない
    assert.notEqual(doneDecision(done("SC3-8"), comment("SC3-8", "完了条件はすべて満たしました")), null);
  });
  test("表に「未達」があれば止める", () => {
    const unmet = `${TABLE}\n| CI が緑 | なし | 未達 |`;
    assert.match(doneDecision(done("SC3-8"), comment("SC3-8", unmet)), /未達/);
  });
  test("表があれば通す。完了でない遷移・よそのプロジェクトは見ない", () => {
    assert.equal(doneDecision(done("SC3-8"), comment("sc3-8", TABLE)), null);
    assert.equal(doneDecision({ issueIdOrKey: "SC3-8", transitionName: "完了" }, comment("SC3-8", TABLE)), null);
    assert.equal(doneDecision({ issueIdOrKey: "SC3-8", transitionId: "21" }, []), null);
    assert.equal(doneDecision(done("OTHER-1"), []), null);
  });
  test("/code-review の指摘の直し", () => {
    // 指摘 1：番号の ID で指定したら、別の課題の表で通さずに止める
    const byId = comment("10050", TABLE);
    assert.match(doneDecision({ issueIdOrKey: "10023", transitionId: "31" }, byId), /課題キー/);
    // 指摘 2：見出しだけの表は数えない
    assert.notEqual(doneDecision(done("SC3-8"), comment("SC3-8", "| 完了条件 | 証拠 |\n| --- | --- |")), null);
    // 指摘 3：「完了」「done」を含む遷移の名前も見る
    assert.notEqual(doneDecision({ issueIdOrKey: "SC3-8", transitionName: "Review->Done" }, []), null);
    // 指摘 4：条件の文の中の「未達」では止めない。結果の列の「未達」では止める
    const wording = "| 完了条件 | 証拠 | 結果 |\n| --- | --- | --- |\n| 未達の行がないこと | [PR #5](https://github.com/o/r/pull/5) | 達成 |";
    assert.equal(doneDecision(done("SC3-8"), comment("SC3-8", wording)), null);
  });
  test("2 回目の /code-review の指摘の直し", () => {
    // 指摘 1・6：「未完了に戻す」「undone」は完了とみなさない。「完了にする」は完了とみなす
    assert.equal(doneDecision({ issueIdOrKey: "SC3-8", transitionName: "未完了に戻す" }, []), null);
    assert.equal(doneDecision({ issueIdOrKey: "SC3-8", transitionName: "Mark undone" }, []), null);
    assert.notEqual(doneDecision({ issueIdOrKey: "SC3-8", transitionName: "完了にする" }, []), null);
    // 指摘 2：汎用の書き込みの遷移と、状態の欄の編集も見る
    const viaExecute = asTransition("mcp__x__executeWrite", {
      name: "transitionIssue",
      inputs: { issueIdOrKey: "SC3-8", transition: { id: "31" } },
    });
    assert.notEqual(doneDecision(viaExecute, []), null);
    const viaEdit = asTransition("mcp__x__editJiraIssue", { issueIdOrKey: "SC3-8", fields: { resolution: "完了" } });
    assert.notEqual(doneDecision(viaEdit, []), null);
    assert.equal(asTransition("mcp__x__editJiraIssue", { issueIdOrKey: "SC3-8", fields: { summary: "x" } }), null);
    // 指摘 4：結果の列がないとき、「未達（理由）」も数える
    const noResult = "| 完了条件 | 証拠 | 状態 |\n| --- | --- | --- |\n| CI が緑 | なし | 未達（Day 11 で作る） |";
    assert.match(doneDecision(done("SC3-8"), comment("SC3-8", noResult)), /未達/);
    // 指摘 5：「完了条件（期待する結果）」の列を結果の列と取り違えない
    const tricky = "| 完了条件（期待する結果） | 証拠 | 結果 |\n| --- | --- | --- |\n| テストが通る | PR #3 | 未達 |";
    assert.match(doneDecision(done("SC3-8"), comment("SC3-8", tricky)), /未達/);
  });
  test("証拠の列に「PR #番号」を書いたら、その番号の PR の URL が要る（SC3-52）", () => {
    const row = (evidence) => `| 完了条件 | 証拠 | 結果 |\n| --- | --- | --- |\n| テストが通る | ${evidence} | 達成 |`;
    // 文字だけの「PR #42」は止める
    assert.match(doneDecision(done("SC3-8"), comment("SC3-8", row("PR #42（マージ済み）"))), /PR #42.*リンク/);
    // 番号の違う URL では止める
    const wrong = row("[PR #42](https://github.com/o/r/pull/41)");
    assert.match(doneDecision(done("SC3-8"), comment("SC3-8", wrong)), /PR #42/);
    // リンクの形・URL をそのまま書いた形は通す
    assert.equal(doneDecision(done("SC3-8"), comment("SC3-8", row("[PR #42](https://github.com/o/r/pull/42)"))), null);
    assert.equal(doneDecision(done("SC3-8"), comment("SC3-8", row("PR #42 https://github.com/o/r/pull/42"))), null);
    // 2つの PR のうち1つだけリンクがないときも止める
    const two = row("[PR #41](https://github.com/o/r/pull/41)・PR #42");
    assert.match(doneDecision(done("SC3-8"), comment("SC3-8", two)), /PR #42/);
    // PR を挙げない証拠（ファイル:行・CI の実行）は今までどおり通す。完了条件の列の「PR #」は見ない
    assert.equal(doneDecision(done("SC3-8"), comment("SC3-8", row("`tests/a.mjs:10`"))), null);
    const inCondition = "| 完了条件 | 証拠 | 結果 |\n| --- | --- | --- |\n| PR #9 の直しが通る | `tests/a.mjs:10` | 達成 |";
    assert.equal(doneDecision(done("SC3-8"), comment("SC3-8", inCondition)), null);
  });
  test("PR の書き方の揺れと、押せない URL も止める（SC3-52 のレビュー1回目）", () => {
    const row = (evidence) => `| 完了条件 | 証拠 | 結果 |\n| --- | --- | --- |\n| テストが通る | ${evidence} | 達成 |`;
    const blocked = (evidence) => doneDecision(done("SC3-8"), comment("SC3-8", row(evidence)));
    // 指摘1・8：小文字・全角の＃・Pull Request・PR-42・PR42
    for (const e of ["pr #42", "PR ＃42", "Pull Request #42 でマージ", "PR-42", "PR42"]) {
      assert.match(String(blocked(e)), /PR #42/, e);
    }
    // 指摘8：「#42」だけの形は、ほかの番号と見分けられないので数えない
    assert.equal(blocked("#42 の課題"), null);
    // 指摘2：逆引用符の中の URL は押せないので、リンクとみなさない
    assert.match(String(blocked("PR #42 `https://github.com/o/r/pull/42`")), /PR #42/);
    assert.equal(blocked("pr ＃42 https://github.com/o/r/pull/42"), null);
    // 指摘4：セルの中の \| で列をずらさない
    const piped = "| 完了条件 | 証拠 | 結果 |\n| --- | --- | --- |\n| a \\| b | PR #4 | 達成 |";
    assert.match(String(doneDecision(done("SC3-8"), comment("SC3-8", piped))), /PR #4/);
    // 指摘5：見出しが「完了条件（証拠の種類）」の列は、証拠の列とみなさない
    const header = "| 完了条件（証拠の種類） | 証拠 | 結果 |\n| --- | --- | --- |\n| PR #9 の直しが通る | `tests/a.mjs:10` | 達成 |";
    assert.equal(doneDecision(done("SC3-8"), comment("SC3-8", header)), null);
    // 指摘3：表がないときの知らせに、PR はリンクで書くことを入れる
    assert.match(doneDecision(done("SC3-8"), []), /PR は.*リンク/);
  });
  test("PR の数え方の直し（SC3-52 のレビュー2回目）", () => {
    const row = (evidence) => `| 完了条件 | 証拠 | 結果 |\n| --- | --- | --- |\n| テストが通る | ${evidence} | 達成 |`;
    const blocked = (evidence) => doneDecision(done("SC3-8"), comment("SC3-8", row(evidence)));
    // 指摘1：見出しのセルに「完了条件」と「証拠」が両方あっても、ほかの列の PR を見る
    const merged = "| 完了条件（証拠の種類） | 確認 | 結果 |\n| --- | --- | --- |\n| テストが通る | PR #42 | 達成 |";
    assert.match(String(doneDecision(done("SC3-8"), comment("SC3-8", merged))), /PR #42/);
    // 指摘2：PR を挙げたセルの、あとに続く「#番号」も PR とみなす
    assert.match(String(blocked("[PR #41](https://github.com/o/r/pull/41)・#42")), /PR #42/);
    assert.equal(blocked("[PR #41](https://github.com/o/r/pull/41)・[#42](https://github.com/o/r/pull/42)"), null);
    // 指摘3：「PR 2 本」は PR の番号とみなさない
    assert.equal(blocked("PR 2 本（[PR #41](https://github.com/o/r/pull/41)・[PR #42](https://github.com/o/r/pull/42)）"), null);
    // 指摘4：全角の数字も見る
    assert.match(String(blocked("PR #４２（マージ済み）")), /PR #42/);
    // 指摘5：先頭の 0 は数として比べる
    assert.equal(blocked("PR #042 https://github.com/o/r/pull/42"), null);
  });
  test("名前での完了の指定と、URL の課題キーを読む", () => {
    assert.notEqual(doneDecision({ issueIdOrKey: "SC3-8", transitionName: "Done" }, []), null);
    assert.equal(keyOf("https://example.atlassian.net/browse/SC3-12"), "SC3-12");
    assert.deepEqual(evidenceTableOf("| 項目 | 結果 |\n| --- | --- |\n| a | 未達 |"), { table: false, unmet: 0, unlinked: [] });
  });
});

describe("review-before-pr：最後のレビューのあとの直しと、直しの証拠の表", () => {
  const CWD = "C:/w/repo";
  const review = (id, timestamp = "2026-11-22T10:00:00Z") => [
    { cwd: CWD, timestamp, message: { content: [{ type: "tool_use", id, name: "Skill", input: { skill: "code-review" } }] } },
    { cwd: CWD, timestamp, message: { content: [{ type: "tool_result", tool_use_id: id, is_error: false, content: "ok" }] } },
  ];
  // このブランチの最初のコミットの時刻（これよりあとのレビューだけを、表での例外に数える）
  const branchStart = "2026-11-22T09:00:00Z";
  const commit = { cwd: CWD, message: { content: [{ type: "tool_use", id: "c", name: "Bash", input: { command: 'git commit -m "x"' } }] } };
  const base = { command: "gh pr create --body-file tmp/pr-body.md", cwd: CWD, diffFiles: [".claude/hooks/x.mjs"] };
  const TABLE = [
    "## 直しの証拠の表",
    "",
    "| コミット | どの指摘の直しか | 何が変わるか | 直しを戻すと落ちるテスト |",
    "| --- | --- | --- | --- |",
    "| abc123 | 2 回目の 1 | 完了の名前を広く見る | 指摘の直しのテスト |",
  ].join("\n");

  test("最後のコミットのあとにレビューがあれば通す", () => {
    assert.equal(reviewDecision({ ...base, entries: [commit, ...review("r1")] }).block, false);
  });
  test("レビューのあとに直したら止める。直しの証拠の表があれば通す", () => {
    const entries = [...review("r1"), commit];
    assert.equal(reviewDecision({ ...base, entries, branchStart }).block, true);
    assert.equal(reviewDecision({ ...base, entries, prBody: TABLE, branchStart }).block, false);
  });
  test("レビューを1回もしていなければ、表があっても止める", () => {
    assert.equal(reviewDecision({ ...base, entries: [commit], prBody: TABLE, branchStart }).block, true);
  });
  test("前の PR のときのレビュー（ブランチの最初のコミットより前）は数えない", () => {
    const entries = [...review("old", "2026-11-22T08:00:00Z"), commit];
    assert.equal(reviewDecision({ ...base, entries, prBody: TABLE, branchStart }).block, true);
    // ブランチの始まりが分からないときは、表での例外を使わない
    assert.equal(reviewDecision({ ...base, entries: [...review("r1"), commit], prBody: TABLE }).block, true);
  });
  test("表の見分け：見出しだけ・列が違う・中身の行がないものは表とみなさない", () => {
    assert.equal(hasFixEvidenceTable(TABLE), true);
    assert.equal(hasFixEvidenceTable("## 直しの証拠の表\n\nなし"), false);
    assert.equal(hasFixEvidenceTable("## 直しの証拠の表\n\n| 項目 | 結果 |\n| --- | --- |\n| a | b |"), false);
    assert.equal(hasFixEvidenceTable(TABLE.split("\n").slice(0, 4).join("\n")), false);
    // コードブロックの中の見本の表は数えない
    assert.equal(hasFixEvidenceTable(["```markdown", TABLE, "```"].join("\n")), false);
  });
  test("PR の説明を --body-file と --body から読む", () => {
    // 場所は大文字と小文字をそのまま使う（大文字と小文字を区別する OS でも読めるように）
    assert.equal(prBodyOf("gh pr create --body-file tmp/b.md", CWD, (f) => `read:${f}`), "read:C:/w/repo/tmp/b.md");
    // 前にある git commit -F（コミットの文のファイル）を、PR の説明と取り違えない
    assert.equal(
      prBodyOf("git commit -F tmp/msg.txt && gh pr create --body-file tmp/pr.md", CWD, (f) => `read:${f}`),
      "read:C:/w/repo/tmp/pr.md",
    );
    assert.equal(prBodyOf('gh pr create --title t --body "本文"', CWD), "本文");
    assert.equal(prBodyOf("gh pr create --fill", CWD), "");
  });

  // SC3-90：git の時刻（実行した時刻）とは、レビューの結果の時刻で比べる。呼び出しの時刻は「書いた時刻」で、
  // コミットと同じ返答で続けて呼ぶと、実行の順と逆になる。一覧は docs/test-plans/SC3-90.md
  describe("コミットと同じ返答で呼んだレビュー（SC3-90）", () => {
    const BRANCH = "feature/SC3-99-x";
    const timed = (called, done) => {
      const [call, result] = review("same", called);
      return [call, { ...result, timestamp: done }].map((e) => ({ ...e, gitBranch: BRANCH }));
    };
    // ブランチの最初のコミットは 09:00:00。SC3-28 では、呼び出しがその2秒前だった
    const sameReply = timed("2026-11-22T08:59:58Z", "2026-11-22T09:00:05Z");
    const past = (entries, extra = {}) =>
      reviewDecision({ ...base, entries: [], branchStart, branch: BRANCH, lastCommit: branchStart, pastEntries: [entries], ...extra }).block;

    test("A1 呼び出しが最初のコミットの2秒前でも、結果がそのあとなら、レビュー済みと数える（SC3-28 の形）", () => {
      const entries = [commit, ...sameReply, commit];
      assert.equal(reviewDecision({ ...base, entries, prBody: TABLE, branchStart }).block, false);
      // 表がなければ、今までどおり止める
      assert.equal(reviewDecision({ ...base, entries, branchStart }).block, true);
    });
    test("A2 前の会話でも、結果が最後のコミットのあとなら、表がなくても通す", () => {
      assert.equal(past(sameReply), false);
    });
    test("A3 結果もコミットより前なら、数えない", () => {
      const before = timed("2026-11-22T08:59:50Z", "2026-11-22T08:59:58Z");
      assert.equal(reviewDecision({ ...base, entries: [...before, commit], prBody: TABLE, branchStart }).block, true);
      assert.equal(past(before, { prBody: TABLE }), true);
    });
    test("A4 レビューのすぐあとに同じ返答でブランチを切り替えたら、結果が切り替えの呼び出しよりあとでも数えない", () => {
      const reviewed = timed("2026-11-22T12:00:00Z", "2026-11-22T12:00:05Z");
      const sw = {
        cwd: CWD,
        gitBranch: BRANCH,
        timestamp: "2026-11-22T12:00:01Z",
        message: { content: [{ type: "tool_use", id: "s", name: "Bash", input: { command: "git switch feature/SC3-98-y" } }] },
      };
      assert.equal(past(reviewed), false);
      // 切り替えが今の会話にあっても、前の会話にあっても同じ
      assert.equal(past(reviewed, { entries: [sw] }), true);
      assert.equal(past(reviewed, { pastEntries: [reviewed, [sw]] }), true);
    });
    test("A5 結果の時刻が分からないレビューは数えない", () => {
      const noTime = timed("2026-11-22T10:00:00Z", undefined);
      assert.equal(reviewDecision({ ...base, entries: [...noTime, commit], prBody: TABLE, branchStart }).block, true);
      assert.equal(past(noTime, { prBody: TABLE }), true);
    });
    // レビュー1回目の指摘1：git の時刻は秒で切り捨てる。09:00:00.800 のコミットは 09:00:00 になるので、
    // 09:00:00.300 に出た結果を「コミットのあと」とみなすと、レビューのあとの直しを通してしまう
    test("A6 結果がコミットと同じ秒の中なら、コミットのあとと数えない（git の時刻は秒で切り捨て）", () => {
      const sameSecond = timed("2026-11-22T08:59:50Z", "2026-11-22T09:00:00.300Z");
      // 最後のコミット（09:00:00）と同じ秒：表がなければ止める
      assert.equal(past(sameSecond), true);
      // ブランチの最初のコミットと同じ秒：表があっても、このブランチのレビューと数えない
      assert.equal(past(sameSecond, { prBody: TABLE }), true);
      assert.equal(reviewDecision({ ...base, entries: [...sameSecond, commit], prBody: TABLE, branchStart }).block, true);
      // 次の秒に出た結果は数える
      const nextSecond = timed("2026-11-22T08:59:50Z", "2026-11-22T09:00:01Z");
      assert.equal(past(nextSecond), false);
    });
  });

  // SC3-91：前の会話の記録でも、記録の中の順で比べる。一覧は docs/test-plans/SC3-91.md
  describe("レビューの途中のコミット・同じ時刻の切り替え（SC3-91）", () => {
    const BRANCH = "feature/SC3-99-x";
    const line = (timestamp, content, cwd = CWD) => ({ cwd, gitBranch: BRANCH, timestamp, message: { content: [content] } });
    const call = (id, at) => line(at, { type: "tool_use", id, name: "Skill", input: { skill: "code-review" } });
    const result = (id, at) => line(at, { type: "tool_result", tool_use_id: id, is_error: false, content: "ok" });
    const commitAt = (at, cwd = CWD) => line(at, { type: "tool_use", id: `c${at}`, name: "Bash", input: { command: 'git commit -m "x"' } }, cwd);
    const switchAt = (at) => line(at, { type: "tool_use", id: `s${at}`, name: "Bash", input: { command: `git switch ${BRANCH}` } });
    // git の最後のコミットは 12:00:02（記録のコミットの呼び出しの1秒後に実行された）
    const decide = (lists, extra = {}) =>
      reviewDecision({ ...base, entries: [], branchStart, branch: BRANCH, lastCommit: "2026-11-22T12:00:02Z", pastEntries: lists, ...extra }).block;

    test("A1 レビューの呼び出し → コミット → レビューの結果の順なら、レビュー済みと数えず止める", () => {
      const list = [call("r", "2026-11-22T12:00:00Z"), commitAt("2026-11-22T12:00:01Z"), result("r", "2026-11-22T12:00:10Z")];
      assert.equal(decide([list]), true);
    });
    test("A2 コミット → レビューの呼び出し → 結果（SC3-28 の形）なら通す", () => {
      const list = [commitAt("2026-11-22T12:00:01Z"), call("r", "2026-11-22T12:00:01Z"), result("r", "2026-11-22T12:00:10Z")];
      assert.equal(decide([list]), false);
    });
    test("A3 A1 のあとに、もう1回レビューしたら通す", () => {
      const list = [
        call("r", "2026-11-22T12:00:00Z"),
        commitAt("2026-11-22T12:00:01Z"),
        result("r", "2026-11-22T12:00:10Z"),
        call("r2", "2026-11-22T12:01:00Z"),
        result("r2", "2026-11-22T12:01:05Z"),
      ];
      assert.equal(decide([list]), false);
    });
    test("A4 間のコミットがほかの場所なら、レビューを数える", () => {
      const list = [call("r", "2026-11-22T12:00:00Z"), commitAt("2026-11-22T12:00:01Z", "C:/w/other"), result("r", "2026-11-22T12:00:10Z")];
      assert.equal(decide([list]), false);
    });
    test("B1 裏で動く形のレビュー（結果が始めた時刻）のあとにコミットしたら、表がなければ止める", () => {
      const list = [call("r", "2026-11-22T11:59:00Z"), result("r", "2026-11-22T11:59:00.500Z"), commitAt("2026-11-22T12:00:01Z")];
      assert.equal(decide([list]), true);
      assert.equal(decide([list], { prBody: TABLE }), false);
    });
    test("C1 同じ記録で、切り替えとレビューの呼び出しが同じ時刻、順は切り替えが先なら、数えて通す", () => {
      const list = [switchAt("2026-11-22T12:05:00Z"), call("r", "2026-11-22T12:05:00Z"), result("r", "2026-11-22T12:05:05Z")];
      assert.equal(decide([list]), false);
    });
    test("C2 同じ時刻で、順がレビューが先（レビュー → 切り替え）なら、数えずに止める", () => {
      const list = [call("r", "2026-11-22T12:05:00Z"), switchAt("2026-11-22T12:05:00Z"), result("r", "2026-11-22T12:05:05Z")];
      assert.equal(decide([list]), true);
    });
    test("A5 ブランチ名つきのレビューのあと、別のブランチへ切り替えてしたコミットは、そのレビューを古くしない（レビュー1回目の指摘1）", () => {
      const named = (id, at) =>
        line(at, { type: "tool_use", id, name: "Skill", input: { skill: "code-review", args: `origin/main...${BRANCH}` } });
      const toOther = line("2026-11-22T12:00:20Z", { type: "tool_use", id: "so", name: "Bash", input: { command: "git switch feature/SC3-98-y" } });
      const list = [named("r", "2026-11-22T12:00:03Z"), result("r", "2026-11-22T12:00:10Z"), toOther, commitAt("2026-11-22T12:00:30Z")];
      assert.equal(decide([list]), false);
      // 切り替えずに同じ場所でコミットしたら、今までどおり止める
      assert.equal(decide([[named("r", "2026-11-22T12:00:03Z"), result("r", "2026-11-22T12:00:10Z"), commitAt("2026-11-22T12:00:30Z")]]), true);
    });
    test("A6 1つの記録の行に「レビューの呼び出し → コミット」が並ぶと、止める（レビュー1回目の指摘2）", () => {
      const both = (at, order) => {
        const review = { type: "tool_use", id: "r", name: "Skill", input: { skill: "code-review" } };
        const commitUse = { type: "tool_use", id: "c", name: "Bash", input: { command: 'git commit -m "x"' } };
        return { cwd: CWD, gitBranch: BRANCH, timestamp: at, message: { content: order === "review-first" ? [review, commitUse] : [commitUse, review] } };
      };
      assert.equal(decide([[both("2026-11-22T12:00:01Z", "review-first"), result("r", "2026-11-22T12:00:10Z")]]), true);
      // 逆の並び（コミット → レビュー）なら通す
      assert.equal(decide([[both("2026-11-22T12:00:01Z", "commit-first"), result("r", "2026-11-22T12:00:10Z")]]), false);
      // 今の会話の記録でも同じ
      const now = (order) => reviewDecision({ ...base, entries: [both("2026-11-22T12:00:01Z", order), result("r", "2026-11-22T12:00:10Z")] }).block;
      assert.equal(now("review-first"), true);
      assert.equal(now("commit-first"), false);
    });
    test("A7 失敗したコミットの呼び出し（検査が落ちた・Hook に止められた）は、レビューを古くしない（レビュー2回目の指摘2）", () => {
      const failedCommit = commitAt("2026-11-22T12:00:30Z");
      const failedResult = line("2026-11-22T12:00:31Z", { type: "tool_result", tool_use_id: failedCommit.message.content[0].id, is_error: true, content: "ruff: 1 error" });
      const okResult = { ...failedResult, message: { content: [{ ...failedResult.message.content[0], is_error: false }] } };
      const reviewed = [call("r", "2026-11-22T12:00:03Z"), result("r", "2026-11-22T12:00:10Z")];
      assert.equal(decide([[...reviewed, failedCommit, failedResult]]), false);
      // 成功したコミットなら、今までどおり止める
      assert.equal(decide([[...reviewed, failedCommit, okResult]]), true);
      // 結果のないコミットの呼び出し（記録が途中で切れた）は、した側に倒す（止める）
      assert.equal(decide([[...reviewed, failedCommit]]), true);
    });
    test("C3 切り替えとレビューが別の記録で同じ時刻なら、数えずに止める", () => {
      const reviewed = [call("r", "2026-11-22T12:05:00Z"), result("r", "2026-11-22T12:05:05Z")];
      assert.equal(decide([reviewed, [switchAt("2026-11-22T12:05:00Z")]]), true);
    });
  });

  // SC3-48：前の会話のレビューも数える。最後のコミットの時刻は git から読む（lastCommit）
  describe("前の会話のレビュー（SC3-48）", () => {
    const BRANCH = "feature/SC3-99-x";
    const lastCommit = "2026-11-22T11:00:00Z";
    const past = ({ cwd = CWD, at = "2026-11-22T12:00:00Z", gitBranch = BRANCH, error = false } = {}) => [
      { cwd, gitBranch, timestamp: at, message: { content: [{ type: "tool_use", id: "p", name: "Skill", input: { skill: "code-review" } }] } },
      { cwd, gitBranch, timestamp: at, message: { content: [{ type: "tool_result", tool_use_id: "p", is_error: error, content: "ok" }] } },
    ];
    const decide = (pastEntries, extra = {}) =>
      reviewDecision({ ...base, entries: [], branchStart, branch: BRANCH, lastCommit, pastEntries: [pastEntries], ...extra }).block;

    test("最後のコミットのあとに前の会話でレビューしていれば、表がなくても通す", () => {
      assert.equal(decide(past()), false);
    });
    test("前の会話のレビューのあとにコミットがあれば止める。表があれば通す", () => {
      const before = past({ at: "2026-11-22T10:00:00Z" });
      assert.equal(decide(before), true);
      assert.equal(decide(before, { prBody: TABLE }), false);
    });
    test("ブランチの最初のコミットより前のレビューは、表があっても数えない", () => {
      assert.equal(decide(past({ at: "2026-11-22T08:00:00Z" }), { prBody: TABLE }), true);
    });
    test("ほかの作業場所のレビューは数えない", () => {
      assert.equal(decide(past({ cwd: "C:/w/repo/.claude/worktrees/b" }), { prBody: TABLE }), true);
    });
    test("同じ場所でも、ほかのブランチのレビューは数えない（元の場所はブランチを切り替えて使う）", () => {
      assert.equal(decide(past({ gitBranch: "feature/SC3-98-y" }), { prBody: TABLE }), true);
    });
    test("作業場所（worktree）では、記録のブランチ名がずれていても、その場所のレビューを数える", () => {
      const cwd = "C:/w/repo/.claude/worktrees/x";
      assert.equal(decide(past({ cwd, gitBranch: "main" }), { cwd }), false);
    });
    test("失敗したレビューは数えない", () => {
      assert.equal(decide(past({ error: true }), { prBody: TABLE }), true);
    });
    test("ブランチの始まり・最後のコミットの時刻・ブランチ名が分からなければ、前の会話のレビューで通さない", () => {
      assert.equal(decide(past(), { branchStart: null }), true);
      assert.equal(decide(past(), { lastCommit: null }), true);
      assert.equal(decide(past(), { branch: null }), true);
      const cwd = "C:/w/repo/.claude/worktrees/x";
      assert.equal(decide(past({ cwd }), { cwd, branch: null }), true);
    });
    test("同じコマンドでコミットするなら、前の会話のレビューだけでは通さない", () => {
      assert.equal(decide(past(), { command: 'git commit -m "x" && gh pr create --fill' }), true);
    });
    test("この会話でレビューのあとにコミットしたら（git の時刻が新しい）、前の会話のレビューでは通さない", () => {
      assert.equal(decide(past(), { entries: [commit], lastCommit: "2026-11-22T13:00:00Z" }), true);
    });
    test("この会話のコミットがほかのブランチだけなら（git の時刻が古いまま）、前の会話のレビューで通す", () => {
      assert.equal(decide(past(), { entries: [commit] }), false);
    });
    test("記録の重複の行（api-request-blob）は、コミットにもレビューにも数えない（レビュー2回目）", () => {
      const blob = (entry) => ({ ...entry, type: "api-request-blob", cwd: undefined, timestamp: undefined });
      const typed = (list) => list.map((e) => ({ ...e, type: "assistant" }));
      // コミット → レビューのあとに、同じコミットの重複の行
      assert.equal(reviewDecision({ ...base, entries: [...typed([commit, ...review("r1")]), blob(commit)] }).block, false);
      // レビュー → コミットのあとに、同じレビューの重複の行
      assert.equal(reviewDecision({ ...base, entries: [...typed([...review("r1"), commit]), blob(review("r1")[0])] }).block, true);
    });
    test("2つの記録に同じ id があっても、結果を取り違えない", () => {
      const failed = past({ error: true, at: "2026-11-22T12:30:00Z" });
      assert.equal(
        reviewDecision({ ...base, entries: [], branchStart, branch: BRANCH, lastCommit, pastEntries: [failed, past({ at: "2026-11-22T10:00:00Z" })] }).block,
        true,
      );
    });
  });

  // SC3-73：作業場所の下のフォルダ（backend など）で呼んだレビューも、その作業場所のレビューとして数える。
  // コミットも同じ比べ方にする（レビューだけ広げると、下のフォルダでのコミットを見落として未レビューの直しが通る）
  describe("下のフォルダのレビューとコミット（SC3-73）", () => {
    const WT = "C:/w/repo/.claude/worktrees/SC3-17";
    const reviewAt = (cwd, id = "s") => [
      { cwd, message: { content: [{ type: "tool_use", id, name: "Skill", input: { skill: "code-review" } }] } },
      { cwd, message: { content: [{ type: "tool_result", tool_use_id: id, is_error: false, content: "ok" }] } },
    ];
    const commitAt = (cwd, command = 'git commit -m "x"') => ({
      cwd,
      message: { content: [{ type: "tool_use", id: "c2", name: "Bash", input: { command } }] },
    });
    const decideAt = (place, entries) => reviewDecision({ ...base, cwd: place, entries }).block;

    test("作業場所の下のフォルダで呼んだレビューで通す", () => {
      assert.equal(decideAt(WT, [commitAt(WT), ...reviewAt(`${WT}/backend`)]), false);
      assert.equal(decideAt(CWD, [commitAt(CWD), ...reviewAt(`${CWD}/frontend/src`)]), false);
    });
    test("Windows の書き方（\\ 区切り・小文字のドライブ）の下のフォルダも同じに見る", () => {
      assert.equal(decideAt(WT, [commitAt(WT), ...reviewAt("c:\\w\\repo\\.claude\\worktrees\\SC3-17\\backend")]), false);
    });
    test("名前の先頭が同じ別の作業場所（SC3-17 と SC3-17b）のレビューは数えない", () => {
      assert.equal(decideAt(WT, [commitAt(WT), ...reviewAt(`${WT}b`)]), true);
      assert.equal(decideAt(WT, [commitAt(WT), ...reviewAt(`${WT}b/backend`)]), true);
    });
    test("リポジトリのいちばん上の PR に、作業場所（.claude/worktrees/ の下）のレビューは数えない", () => {
      assert.equal(decideAt(CWD, [commitAt(CWD), ...reviewAt(`${WT}/backend`)]), true);
      assert.equal(decideAt(CWD, [commitAt(CWD), ...reviewAt(WT)]), true);
    });
    test("下のフォルダでのコミットも、レビューのあとの直しに数える（止める）", () => {
      assert.equal(decideAt(WT, [...reviewAt(`${WT}/backend`), commitAt(`${WT}/backend`)]), true);
      assert.equal(decideAt(WT, [...reviewAt(WT), commitAt(WT, 'cd backend && git commit -m "x"')]), true);
      assert.equal(decideAt(WT, [...reviewAt(WT), commitAt(WT, 'git -C frontend commit -m "x"')]), true);
    });
    test("ほかの作業場所でのコミットは、この PR の直しに数えない", () => {
      assert.equal(decideAt(WT, [...reviewAt(WT), commitAt(`${WT}b/backend`)]), false);
      assert.equal(decideAt(CWD, [...reviewAt(CWD), commitAt(`${WT}/backend`)]), false);
    });
    test("下のフォルダから PR を出しても、作業場所のいちばん上で比べる（レビュー1回目の指摘 1）", () => {
      const fromSub = (entries) => reviewDecision({ ...base, cwd: `${WT}/backend`, placeDir: WT, entries }).block;
      // backend でレビュー → いちばん上で直してコミット → backend から PR：止める
      assert.equal(fromSub([...reviewAt(`${WT}/backend`), commitAt(WT)]), true);
      // いちばん上でコミット → いちばん上でレビュー → backend から PR：通す
      assert.equal(fromSub([commitAt(WT), ...reviewAt(WT)]), false);
      // git から読んだ場所は Windows の書き方でもよい
      assert.equal(
        reviewDecision({ ...base, cwd: `${WT}/backend`, placeDir: "C:\\w\\repo\\.claude\\worktrees\\SC3-17", entries: [commitAt(WT), ...reviewAt(WT)] }).block,
        false,
      );
    });
    test("作業場所の置き場そのもの・tmp/ の中（確かめ用の別のリポジトリ）のレビューは数えない（レビュー1回目の指摘 2・5）", () => {
      assert.equal(decideAt(CWD, [commitAt(CWD), ...reviewAt(`${CWD}/.claude/worktrees`)]), true);
      assert.equal(decideAt(CWD, [commitAt(CWD), ...reviewAt(`${CWD}/tmp/hook-tests-pr-1`)]), true);
      assert.equal(decideAt(WT, [commitAt(WT), ...reviewAt(`${WT}/tmp`)]), true);
      // .claude の中（worktrees でない所）は、その場所の下のフォルダとして数える
      assert.equal(decideAt(CWD, [commitAt(CWD), ...reviewAt(`${CWD}/.claude/hooks`)]), false);
    });
    test("前の会話の、下のフォルダのレビューも数える", () => {
      const at = "2026-11-22T12:00:00Z";
      const BRANCH = "feature/SC3-99-x";
      const past = [
        { cwd: `${WT}/backend`, gitBranch: BRANCH, timestamp: at, message: { content: [{ type: "tool_use", id: "p", name: "Skill", input: { skill: "code-review" } }] } },
        { cwd: `${WT}/backend`, gitBranch: BRANCH, timestamp: at, message: { content: [{ type: "tool_result", tool_use_id: "p", is_error: false, content: "ok" }] } },
      ];
      const decide = (cwd) =>
        reviewDecision({ ...base, cwd, entries: [], branchStart, branch: BRANCH, lastCommit: "2026-11-22T11:00:00Z", pastEntries: [past] }).block;
      assert.equal(decide(WT), false);
      assert.equal(decide(`${WT}b`), true);
    });
  });

  // SC3-66・76：レビューの引数の対象のブランチで見分ける。引数がなければ場所で数え、そのあとの切り替えで数えなおす
  describe("レビューの対象のブランチ（SC3-66・76）", () => {
    const MAIN = "c:\\w\\repo";
    const WT = "C:/w/repo/.claude/worktrees/SC3-33";
    const X = "feature/SC3-33-no-store";
    const reviewArgs = (cwd, args, id = "n") => [
      { cwd, message: { content: [{ type: "tool_use", id, name: "Skill", input: { skill: "code-review", ...(args === undefined ? {} : { args }) } }] } },
      { cwd, message: { content: [{ type: "tool_result", tool_use_id: id, is_error: false, content: "ok" }] } },
    ];
    const bash = (cwd, command, id = "b") => ({
      cwd,
      message: { content: [{ type: "tool_use", id, name: "Bash", input: { command } }] },
    });
    // repoRoot：元のリポジトリのいちばん上（git の共通の場所から）。ブランチ名つきのレビューは、この中だけで数える
    const decide = (entries, extra = {}) =>
      reviewDecision({ ...base, cwd: WT, placeDir: WT, branch: X, repoRoot: MAIN, entries, ...extra }).block;

    test("B1 元の場所の cwd で、PR のブランチを指したレビューを数える（cd と同じ返答で呼んだ形。SC3-76）", () => {
      assert.equal(decide([bash(WT, 'git commit -m "x"'), ...reviewArgs(`${MAIN}\\backend`, `origin/main...${X}`)]), false);
    });
    test("B2 同じ場所でも、ほかのブランチを指したレビューは数えない", () => {
      assert.equal(decide([bash(WT, 'git commit -m "x"'), ...reviewArgs(WT, "origin/main...feature/SC3-98-y")]), true);
    });
    test("B3 引数なしのレビューのあとに、同じ場所でブランチを切り替えたら数えない", () => {
      assert.equal(decide([bash(WT, 'git commit -m "x"'), ...reviewArgs(WT), bash(WT, "git switch feature/SC3-98-y")]), true);
      assert.equal(decide([bash(WT, 'git commit -m "x"'), ...reviewArgs(WT), bash(WT, "git checkout feature/SC3-98-y")]), true);
      assert.equal(decide([bash(WT, 'git commit -m "x"'), ...reviewArgs(WT), bash(MAIN, `cd ${WT} && git switch -c feature/z`)]), true);
    });
    test("B4 ファイルを戻す checkout は、切り替えに数えない", () => {
      assert.equal(decide([bash(WT, 'git commit -m "x"'), ...reviewArgs(WT), bash(WT, "git checkout -- a.txt")]), false);
    });
    test("B5 ほかの場所での切り替えは、この場所のレビューを消さない", () => {
      assert.equal(decide([bash(WT, 'git commit -m "x"'), ...reviewArgs(WT), bash(MAIN, "git switch main")]), false);
    });
    test("B6 引数から対象のブランチを読む", () => {
      for (const args of [`origin/main...${X}`, `origin/main..${X}`, X, `high origin/main...${X}`, `--comment ${X}`]) {
        assert.equal(reviewTarget(args), X, args);
      }
      for (const args of ["#105", "", undefined, "high", "--fix"]) assert.equal(reviewTarget(args), null, String(args));
      // レビュー1回目の1・2：ブランチ名でないもの（HEAD・コミットの番号・ファイルの住所）は対象にしない（場所で数える）
      for (const args of [
        "origin/main...HEAD",
        "high origin/main..@",
        "origin/main...0c337b7",
        "docs/test-plans/SC3-66.md",
        "../backend/app.py",
        "fix/x.py",
        "feature/SC3-1-x/../../a.txt",
      ]) {
        assert.equal(reviewTarget(args), null, args);
      }
    });
    test("B6b 対象がブランチ名でなければ、場所で数える（レビュー1回目の1）", () => {
      assert.equal(decide([bash(WT, 'git commit -m "x"'), ...reviewArgs(WT, "origin/main...HEAD")]), false);
      assert.equal(decide([bash(WT, 'git commit -m "x"'), ...reviewArgs(MAIN, "origin/main...HEAD")]), true);
    });
    test("B10 ブランチ名つきのレビューも、tmp/ の中・ほかのリポジトリでは数えない（レビュー1回目の3）", () => {
      const commit = bash(WT, 'git commit -m "x"');
      assert.equal(decide([commit, ...reviewArgs(`${MAIN}\\tmp\\hook-tests-pr-1`, `origin/main...${X}`)]), true);
      assert.equal(decide([commit, ...reviewArgs("C:/other/repo", `origin/main...${X}`)]), true);
      // 元の場所の下・ほかの作業場所の中は、同じリポジトリなので数える
      assert.equal(decide([commit, ...reviewArgs(`${MAIN}\\.claude\\worktrees\\SC3-20-docs`, `origin/main...${X}`)]), false);
      // 元のリポジトリが分からなければ、PR の場所の中だけで数える
      assert.equal(decide([commit, ...reviewArgs(MAIN, `origin/main...${X}`)], { repoRoot: null }), true);
      assert.equal(decide([commit, ...reviewArgs(WT, `origin/main...${X}`)], { repoRoot: null }), false);
    });
    test("B12 前の会話の引数なしのレビューも、そのあとに PR の場所で切り替えたら数えない（レビュー2回目の1）", () => {
      const past = (at) =>
        reviewArgs(WT, undefined, "p").map((e) => ({ ...e, gitBranch: "main", timestamp: at }));
      const sw = { ...bash(WT, "git switch feature/SC3-33-no-store", "s"), timestamp: "2026-11-22T13:00:00Z" };
      const run = (entries, at) =>
        reviewDecision({ ...base, cwd: WT, placeDir: WT, branch: X, repoRoot: MAIN, entries, branchStart, lastCommit: "2026-11-22T11:00:00Z", pastEntries: [past(at)] }).block;
      assert.equal(run([sw], "2026-11-22T12:00:00Z"), true);
      // 切り替えのあとのレビューは数える
      assert.equal(run([sw], "2026-11-22T14:00:00Z"), false);
      // 時刻のない切り替えの行が混ざっても、時刻のある切り替えで見る
      const noTime = { ...bash(WT, "git switch main", "s0") };
      assert.equal(run([noTime, sw], "2026-11-22T12:00:00Z"), true);
      // 前の会話の中の切り替えも見る
      const pastWithSwitch = [...past("2026-11-22T12:00:00Z"), { ...sw, timestamp: "2026-11-22T12:30:00Z" }];
      assert.equal(
        reviewDecision({ ...base, cwd: WT, placeDir: WT, branch: X, repoRoot: MAIN, entries: [], branchStart, lastCommit: "2026-11-22T11:00:00Z", pastEntries: [pastWithSwitch] }).block,
        true,
      );
    });
    test("B13 origin/feature/…（GitHub 側の写し）を指したレビューは、手元のブランチのレビューに数えない（レビュー2回目の2）", () => {
      assert.equal(reviewTarget(`origin/main...origin/${X}`), null);
      assert.equal(decide([bash(WT, 'git commit -m "x"'), ...reviewArgs(MAIN, `origin/main...origin/${X}`)]), true);
    });
    test("B14 1つのコマンドの中の、2つ目以降の切り替えも見る（レビュー2回目の3）", () => {
      assert.equal(decide([bash(WT, 'git commit -m "x"'), ...reviewArgs(WT), bash(WT, "git checkout -- a.txt && git switch feature/SC3-98-y")]), true);
    });
    test("B15 gh pr checkout も切り替えに数える（レビュー2回目の4）", () => {
      assert.equal(decide([bash(WT, 'git commit -m "x"'), ...reviewArgs(WT), bash(WT, "gh pr checkout 120")]), true);
    });
    test("B16 作業場所の中の tmp/ で呼んだ、ブランチ名つきのレビューも数えない（レビュー2回目の5）", () => {
      const commit = bash(WT, 'git commit -m "x"');
      assert.equal(decide([commit, ...reviewArgs(`${WT}/tmp/scratch`, `origin/main...${X}`)]), true);
      assert.equal(decide([commit, ...reviewArgs(`${MAIN}\\.claude\\worktrees\\SC3-20\\tmp\\x`, `origin/main...${X}`)]), true);
    });
    test("B17 左側に点を含む範囲も読む（レビュー2回目の7）", () => {
      assert.equal(reviewTarget(`v0.1...${X}`), X);
      assert.equal(reviewTarget(`HEAD~1..${X}`), X);
    });
    test("B11 PR のブランチの前置き（refs/heads/・origin/）をそろえて比べる（レビュー1回目の6）", () => {
      for (const branch of [`refs/heads/${X}`, `origin/${X}`]) {
        assert.equal(decide([bash(WT, 'git commit -m "x"'), ...reviewArgs(MAIN, `origin/main...${X}`)], { branch }), false, branch);
      }
    });
    test("B7 前の会話のレビューも、引数のブランチで見る（記録のブランチ名より引数を使う）", () => {
      const at = "2026-11-22T12:00:00Z";
      const past = (args) =>
        reviewArgs(MAIN, args, "p").map((e) => ({ ...e, gitBranch: "main", timestamp: at }));
      const run = (args) =>
        reviewDecision({ ...base, cwd: WT, placeDir: WT, branch: X, repoRoot: MAIN, entries: [], branchStart, lastCommit: "2026-11-22T11:00:00Z", pastEntries: [past(args)] }).block;
      assert.equal(run(`origin/main...${X}`), false);
      assert.equal(run("origin/main...feature/SC3-98-y"), true);
    });
    test("B18 前の会話で作業場所で ...HEAD と呼んだレビューと直しの証拠の表があれば通す（SC3-81。12/7 の SC3-27 の形）", () => {
      // 記録のブランチ名（gitBranch）は呼んだ場所とずれることがある（12/10 に分かった）ので、main にしておく
      const past = reviewArgs(WT, "high origin/main...HEAD", "p").map((e) => ({ ...e, gitBranch: "main", timestamp: "2026-11-22T12:00:00Z" }));
      const fix = { ...bash(WT, 'git commit -m "fix"', "f"), timestamp: "2026-11-22T13:00:00Z" };
      const run = (pastList, extra = {}) =>
        reviewDecision({
          ...base,
          cwd: WT,
          placeDir: WT,
          branch: X,
          repoRoot: MAIN,
          entries: [fix],
          branchStart,
          lastCommit: "2026-11-22T13:00:00Z",
          pastEntries: [pastList],
          prBody: TABLE,
          ...extra,
        }).block;
      assert.equal(run(past), false);
      // 表がなければ止める（最後のレビューのあとに直したため）
      assert.equal(run(past, { prBody: "" }), true);
    });
    test("B19 別のブランチの場所で ...HEAD と呼んだレビューでは通さない（SC3-81）", () => {
      const OTHER = "C:/w/repo/.claude/worktrees/SC3-98";
      const past = reviewArgs(OTHER, "high origin/main...HEAD", "p").map((e) => ({ ...e, gitBranch: X, timestamp: "2026-11-22T12:00:00Z" }));
      const fix = { ...bash(WT, 'git commit -m "fix"', "f"), timestamp: "2026-11-22T13:00:00Z" };
      const block = reviewDecision({
        ...base,
        cwd: WT,
        placeDir: WT,
        branch: X,
        repoRoot: MAIN,
        entries: [fix],
        branchStart,
        lastCommit: "2026-11-22T13:00:00Z",
        pastEntries: [past],
        prBody: TABLE,
      }).block;
      assert.equal(block, true);
      // 元の場所（main）で ...HEAD と呼んだレビューも数えない
      const atMain = reviewArgs(MAIN, "origin/main...HEAD", "q").map((e) => ({ ...e, gitBranch: X, timestamp: "2026-11-22T12:00:00Z" }));
      assert.equal(
        reviewDecision({ ...base, cwd: WT, placeDir: WT, branch: X, repoRoot: MAIN, entries: [fix], branchStart, lastCommit: "2026-11-22T13:00:00Z", pastEntries: [atMain], prBody: TABLE }).block,
        true,
      );
    });
    // 12/8 の形：前の会話で ...HEAD と呼び、そのあと同じ場所で古いコミットを取り出し、直して、表つきで PR を出す。
    // 12/8 は、取り出し・直し・PR が同じ会話（今の会話＝entries）にあった（記録 adcbe560 で確かめた）。where で置き場所を変える
    const at = (t) => (e) => ({ ...e, timestamp: t });
    const detachRun = (args, { where = "current", ...extra } = {}) => {
      const detach = at("2026-11-22T12:30:00Z")(bash(WT, "git checkout -q --detach 866ba2a && git log --oneline -1", "d"));
      const fix = at("2026-11-22T13:00:00Z")(bash(WT, 'git commit -m "fix"', "f"));
      const review = reviewArgs(WT, args, "p").map(at("2026-11-22T12:00:00Z"));
      return reviewDecision({
        ...base,
        cwd: WT,
        placeDir: WT,
        branch: X,
        repoRoot: MAIN,
        entries: where === "current" ? [detach, fix] : [fix],
        branchStart,
        lastCommit: "2026-11-22T13:00:00Z",
        pastEntries: [where === "current" ? review : [...review, detach]],
        prBody: TABLE,
        ...extra,
      }).block;
    };
    test("B21 古いコミットを取り出す（--detach）と、その前の ...HEAD のレビューは数えない。ブランチ名つきなら数える（SC3-81 の本当の原因。12/8）", () => {
      for (const where of ["current", "past"]) {
        assert.equal(detachRun("high origin/main...HEAD", { where }), true, where);
        assert.equal(detachRun(`high origin/main...${X}`, { where }), false, where);
      }
    });
    test("B22 取り出したまま --head なしで PR を出す（PR のブランチが分からない）と、ブランチ名つきのレビューでも通さない（B8 の決まりを 12/8 の形で確かめる）", () => {
      assert.equal(detachRun("high origin/main...HEAD", { branch: null }), true);
      assert.equal(detachRun(`high origin/main...${X}`, { branch: null }), true);
    });
    test("B8 PR のブランチが分からなければ、引数つきのレビューで通さない", () => {
      assert.equal(decide([bash(WT, 'git commit -m "x"'), ...reviewArgs(MAIN, `origin/main...${X}`)], { branch: null }), true);
    });
    test("B9 引数つきのレビューのあとに PR の場所でコミットしたら止める。表があれば通す", () => {
      const entries = [...reviewArgs(MAIN, `origin/main...${X}`), bash(WT, 'git commit -m "x"')];
      assert.equal(decide(entries, { branchStart }), true);
      const timed = entries.map((e) => ({ ...e, timestamp: "2026-11-22T10:00:00Z" }));
      assert.equal(decide(timed, { branchStart, prBody: TABLE }), false);
    });
  });

  describe("review-before-pr を実際に動かす（SC3-48）", () => {
    const work = fileURLToPath(new URL(`../../tmp/hook-tests-pr-${process.pid}/`, import.meta.url)).replace(/\\/g, "/");
    after(() => rmSync(work, { recursive: true, force: true }));
    const git = (...args) => {
      const r = spawnSync("git", ["-C", `${work}repo`, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
        encoding: "utf8",
        env: { ...process.env, GIT_COMMITTER_DATE: "2026-11-22T10:00:00Z", GIT_AUTHOR_DATE: "2026-11-22T10:00:00Z" },
      });
      assert.equal(r.status, 0, r.stderr);
    };
    const records = (at) =>
      [
        { cwd: `${work}repo`, gitBranch: "feature/x", timestamp: at, message: { content: [{ type: "tool_use", id: "p", name: "Skill", input: { skill: "code-review" } }] } },
        { cwd: `${work}repo`, gitBranch: "feature/x", timestamp: at, message: { content: [{ type: "tool_result", tool_use_id: "p", is_error: false }] } },
      ].map((e) => JSON.stringify(e)).join("\n") + "\n{壊れた行\n";
    // PR の説明は、1行目に Jira の課題がある見本を渡す（SC3-93。ないと、レビューの確かめの前に止まる）
    const run = (cwd = `${work}repo`, body = `${work}body.md`) =>
      spawnSync(process.execPath, [fileURLToPath(new URL("../../.claude/hooks/review-before-pr.mjs", import.meta.url))], {
        input: JSON.stringify({
          tool_name: "Bash",
          tool_input: { command: `gh pr create --body-file ${body}` },
          cwd,
          transcript_path: `${work}log/now.jsonl`,
        }),
        encoding: "utf8",
      }).status;

    test("記録のファイル2つ：前の会話でレビュー済みなら通り、なければ止まる", () => {
      mkdirSync(`${work}repo/backend`, { recursive: true });
      mkdirSync(`${work}log`, { recursive: true });
      writeFileSync(`${work}body.md`, "Jira の課題：[SC3-1]\n\n## 何を変えたか\n");
      git("init", "-q", "-b", "main");
      git("commit", "-q", "--allow-empty", "-m", "0");
      git("update-ref", "refs/remotes/origin/main", "HEAD");
      git("switch", "-q", "-c", "feature/x");
      writeFileSync(`${work}repo/backend/a.py`, "x = 1\n");
      git("add", "backend/a.py");
      git("commit", "-q", "-m", "1");
      writeFileSync(`${work}log/now.jsonl`, "{}\n");
      assert.equal(run(), 2);
      writeFileSync(`${work}log/before.jsonl`, records("2026-11-22T12:00:00Z"));
      assert.equal(run(), 0);
      // コミットより前のレビューでは通らない
      writeFileSync(`${work}log/before.jsonl`, records("2026-11-22T09:00:00Z"));
      assert.equal(run(), 2);
    });
    // SC3-73 のレビュー2回目：PR の場所を git から読む道（main() の placeDir）を通す
    test("backend/ から PR を出しても、いちばん上のレビューで通り、いちばん上のコミットのほうが新しければ止まる", () => {
      const line = (entry) => JSON.stringify(entry);
      const reviewAtTop = [
        line({ cwd: `${work}repo`, message: { content: [{ type: "tool_use", id: "n", name: "Skill", input: { skill: "code-review" } }] } }),
        line({ cwd: `${work}repo`, message: { content: [{ type: "tool_result", tool_use_id: "n", is_error: false }] } }),
      ];
      const commitAtTop = line({
        cwd: `${work}repo`,
        message: { content: [{ type: "tool_use", id: "k", name: "Bash", input: { command: 'git commit -m "x"' } }] },
      });
      writeFileSync(`${work}log/now.jsonl`, `${reviewAtTop.join("\n")}\n`);
      assert.equal(run(`${work}repo/backend`), 0);
      writeFileSync(`${work}log/now.jsonl`, `${[...reviewAtTop, commitAtTop].join("\n")}\n`);
      assert.equal(run(`${work}repo/backend`), 2);
      writeFileSync(`${work}log/now.jsonl`, "{}\n"); // 次のテストのために戻す
    });
    // レビュー1回目：マージのコミットの中で書いたコードは、レビューのあとのコミットとみなす
    test("レビューのあとのマージは、衝突を直したときだけ止まる", () => {
      const at = (time, ...args) => {
        const r = spawnSync("git", ["-C", `${work}repo`, "-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
          encoding: "utf8",
          env: { ...process.env, GIT_COMMITTER_DATE: time, GIT_AUTHOR_DATE: time },
        });
        return r.status;
      };
      writeFileSync(`${work}log/before.jsonl`, records("2026-11-22T12:00:00Z"));
      const onMain = (file, text, time) => {
        assert.equal(at(time, "switch", "-q", "main"), 0);
        mkdirSync(`${work}repo/backend`, { recursive: true });
        writeFileSync(`${work}repo/backend/${file}`, text);
        assert.equal(at(time, "add", `backend/${file}`), 0);
        assert.equal(at(time, "commit", "-q", "-m", file), 0);
        assert.equal(at(time, "update-ref", "refs/remotes/origin/main", "main"), 0);
        assert.equal(at(time, "switch", "-q", "feature/x"), 0);
      };
      onMain("b.py", "y = 1\n", "2026-11-22T12:30:00Z");
      assert.equal(at("2026-11-22T13:00:00Z", "merge", "-q", "--no-edit", "origin/main"), 0);
      assert.equal(run(), 0);
      // 同じファイルの離れた行を両方で変え、衝突なしでマージしたときも通す（レビュー2回目）
      const long = (first, last) => `${first}\n${"z = 0\n".repeat(30)}${last}\n`;
      writeFileSync(`${work}repo/backend/c.py`, long("a = 1", "b = 1"));
      assert.equal(at("2026-11-22T13:01:00Z", "add", "backend/c.py"), 0);
      assert.equal(at("2026-11-22T13:01:00Z", "commit", "-q", "-m", "c"), 0);
      assert.equal(at("2026-11-22T13:02:00Z", "push", "-q", ".", "HEAD:main"), 0);
      assert.equal(at("2026-11-22T13:02:00Z", "update-ref", "refs/remotes/origin/main", "main~0"), 0);
      writeFileSync(`${work}repo/backend/c.py`, long("a = 2", "b = 1"));
      writeFileSync(`${work}repo/backend/a.py`, "x = 5\n"); // 下の衝突のため
      assert.equal(at("2026-11-22T13:03:00Z", "commit", "-q", "-am", "c2"), 0);
      writeFileSync(`${work}log/before.jsonl`, records("2026-11-22T13:10:00Z"));
      onMain("c.py", long("a = 1", "b = 2"), "2026-11-22T13:20:00Z");
      assert.equal(at("2026-11-22T13:25:00Z", "merge", "-q", "--no-edit", "origin/main"), 0);
      assert.equal(run(), 0);
      onMain("a.py", "x = 2\n", "2026-11-22T13:30:00Z");
      assert.notEqual(at("2026-11-22T14:00:00Z", "merge", "-q", "--no-edit", "origin/main"), 0);
      writeFileSync(`${work}repo/backend/a.py`, "x = 3\n");
      assert.equal(at("2026-11-22T14:00:00Z", "add", "backend/a.py"), 0);
      assert.equal(at("2026-11-22T14:00:00Z", "commit", "-q", "--no-edit"), 0);
      assert.equal(run(), 2);
    });
    test("SC3-93 B1：レビュー済みでも、説明の1行目に Jira の課題がなければ止まる（終了コード 2）", () => {
      writeFileSync(`${work}log/before.jsonl`, records("2026-11-22T23:00:00Z"));
      assert.equal(run(), 0);
      writeFileSync(`${work}body-nokey.md`, "## 何を変えたか\n\nJira の課題：[SC3-1]\n");
      const r = spawnSync(process.execPath, [fileURLToPath(new URL("../../.claude/hooks/review-before-pr.mjs", import.meta.url))], {
        input: JSON.stringify({
          tool_name: "Bash",
          tool_input: { command: `gh pr create --body-file ${work}body-nokey.md` },
          cwd: `${work}repo`,
          transcript_path: `${work}log/now.jsonl`,
        }),
        encoding: "utf8",
      });
      assert.equal(r.status, 2);
      assert.match(r.stderr, /Jira の課題：\[SC3-/);
    });
    test("読む記録は、ブランチの始まりより後に変わった、今の会話でない jsonl だけ", () => {
      const dir = `${work}pick`;
      mkdirSync(`${dir}/sub.jsonl`, { recursive: true });
      for (const n of ["now.jsonl", "new.jsonl", "old.jsonl", "memo.txt"]) writeFileSync(`${dir}/${n}`, "{}\n");
      utimesSync(`${dir}/old.jsonl`, new Date("2026-11-01"), new Date("2026-11-01"));
      assert.deepEqual(
        pastTranscripts(`${dir}/now.jsonl`, branchStart).map((p) => p.split(/[\\/]/).pop()),
        ["new.jsonl"],
      );
      assert.deepEqual(pastTranscripts(`${dir}/now.jsonl`, null), []);
      assert.deepEqual(pastTranscripts(`${work}ない/now.jsonl`, branchStart), []);
    });
  });
});

describe("review-before-pr：PR の説明の1行目に Jira の課題（SC3-93）", () => {
  const blocks = (prBody, command = "gh pr create --body-file tmp/pr.md") =>
    jiraKeyDecision({ command, prBody, jiraKey: "SC3" }).block;

  test("A1 1行目が「Jira の課題：[SC3-93]」なら通す", () => {
    assert.equal(blocks("Jira の課題：[SC3-93]\n\n## 何を変えたか\n"), false);
  });
  test("A2 課題の行がなければ止める", () => {
    assert.equal(blocks("## 何を変えたか\n\n本文\n"), true);
  });
  test("A3 課題の行が2行目にだけあれば止める", () => {
    assert.equal(blocks("## 何を変えたか\nJira の課題：[SC3-93]\n"), true);
    assert.equal(blocks("\nJira の課題：[SC3-93]\n"), true);
  });
  test("A4 角かっこがなければ止める", () => {
    assert.equal(blocks("Jira の課題：SC3-93\n"), true);
    assert.equal(blocks("Jira の課題：[SC3-]\n"), true);
  });
  test("A5 課題を2つ以上続けても通す", () => {
    assert.equal(blocks("Jira の課題：[SC3-62]・[SC3-63]\n"), false);
  });
  test("A6 ほかのプロジェクトのキーは止める", () => {
    assert.equal(blocks("Jira の課題：[NORI-1]\n"), true);
    assert.equal(blocks("Jira の課題：[SC3-62]・[NORI-1]\n"), true);
    assert.equal(blocks("Jira の課題：[XSC3-1]\n"), true);
  });
  test("A7 半角のコロン・先頭の BOM・CRLF・行末の空白でも通す", () => {
    assert.equal(blocks("Jira の課題:[SC3-93]\n"), false);
    assert.equal(blocks("﻿Jira の課題：[SC3-93]\r\n本文\r\n"), false);
    assert.equal(blocks("Jira の課題：[SC3-93]  \n"), false);
  });
  test("A8 説明がない（--fill）・読めない（空）なら止める", () => {
    assert.equal(blocks("", "gh pr create --fill"), true);
    assert.equal(blocks("", "gh pr create --body-file tmp/ない.md"), true);
  });
  test("A9 文書だけの PR でも止める（差分を見ずに決める）", () => {
    // jiraKeyDecision は差分を受け取らない。コードを変えるかに関係なく、説明だけで決まる
    assert.equal(blocks("docs だけを直した\n"), true);
  });
  test("A10 止めたときの文に、正しい1行目の見本と --body-file がある", () => {
    const d = jiraKeyDecision({ command: "gh pr create --fill", prBody: "", jiraKey: "SC3" });
    assert.match(d.reason, /Jira の課題：\[SC3-数字\]/);
    assert.match(d.reason, /--body-file/);
  });
  test("C1 gh pr create でない命令・引用の中の gh pr create は見ない", () => {
    for (const command of [
      "gh pr merge 1 --merge",
      "gh pr edit 1 --body-file tmp/pr.md",
      "gh pr view 1",
      'echo "gh pr create --fill"',
      // 引用の中の ; | のあとの gh pr create（レビュー1回目の指摘1）
      'git grep -n "foo\\|gh pr create" HEAD -- tests',
      'echo "a; gh pr create --fill"',
      "rg 'x|gh pr create' .claude",
    ])
      assert.equal(jiraKeyDecision({ command, prBody: "", jiraKey: "SC3" }).block, false, command);
  });
  test("C2 引用の外の gh pr create は、引用の説明を付けても見る", () => {
    for (const command of [
      'gh pr create --title "a; b" --body "本文"',
      'cd "C:/w/repo" && gh pr create --body-file tmp/pr.md',
      'echo "x" && gh pr create --fill',
      // PowerShell の、\ で終わる引用の場所（\" を逃がしとみなすと、引用が後ろまで続いて素通りする。レビュー2回目の指摘1）
      'cd "C:\\Users\\x\\repo\\" && gh pr create --title "t" --body-file tmp/pr.md',
    ])
      assert.equal(jiraKeyDecision({ command, prBody: "", jiraKey: "SC3" }).block, true, command);
  });
});

describe("no-idle-stop（SC3-60）", () => {
  const stop = (text, extra = {}) =>
    idleStopReason({ last_assistant_message: text, background_tasks: [], session_crons: [], ...extra });

  test("裏の処理も「なし」の行もなければ止める", () => {
    assert.notEqual(stop("- 次：③の残り"), null);
    assert.notEqual(stop("待つ間に進める課題：SC3-15 の③"), null);
    assert.notEqual(stop(""), null);
  });
  test("起こしてくれる処理（動いているもの・予約）があれば通す", () => {
    assert.equal(stop("次：③", { background_tasks: [{ id: "a", type: "shell", status: "running" }] }), null);
    assert.equal(stop("次：③", { session_crons: [{ id: "c" }] }), null);
  });
  test("終わった処理は数えない", () => {
    for (const status of ["completed", "failed", "killed", "stopped", "cancelled"])
      assert.notEqual(stop("次：③", { background_tasks: [{ id: "a", status }] }), null, status);
  });
  test("課題ごとの理由がある「なし」は通す", () => {
    assert.equal(stop("進められる作業：なし（SC3-15：マージの答え待ち、SC3-30：SC3-15 のあと）"), null);
    assert.equal(stop("**進められる作業：なし（SC3-15：答え待ち）**"), null);
  });
  test("オーナーが止めた・使用量の上限も通す", () => {
    for (const why of ["オーナーが止めた", "使用量の上限", "1日の終わり", "確認だけの依頼", "残りの課題なし", "承認が要る問題で止めた"])
      assert.equal(stop(`進められる作業：なし（${why}）`), null, why);
    // 決めた言葉を含むだけの文は通さない
    assert.notEqual(stop("進められる作業：なし（1日の終わりではないが様子を見る）"), null);
    assert.notEqual(stop("進められる作業：なし（オーナーが止めたわけではない）"), null);
  });
  test("理由のない「なし」、課題のない理由、コードの中の行は止める", () => {
    assert.notEqual(stop("進められる作業：なし"), null);
    assert.notEqual(stop("進められる作業：なし（）"), null);
    assert.notEqual(stop("進められる作業：なし（答え待ち）"), null);
    assert.notEqual(stop("進められる作業：なし（SC3-15）"), null);
    assert.notEqual(stop("```\n進められる作業：なし（SC3-15：答え待ち）\n```"), null);
    assert.notEqual(stop("「進められる作業：なし（SC3-15：答え待ち）」と書けば通る"), null);
  });
  test("かっこの外の文を、理由と数えない", () => {
    assert.notEqual(stop("進められる作業：なし（）。次は SC3-30：実装（③）"), null);
    assert.notEqual(stop("進められる作業：なし（答え待ち）。SC3-30：明日（予定）"), null);
  });
  test("理由のない課題が1つでもあれば止める。URL は理由と数えない", () => {
    assert.notEqual(stop("進められる作業：なし（SC3-15：答え待ち、SC3-30、SC3-31）"), null);
    assert.notEqual(stop("進められる作業：なし（SC3-15 https://github.com/x/pull/53）"), null);
    assert.notEqual(stop("進められる作業：なし（SC3-15：https://github.com/x/pull/53）"), null);
    assert.notEqual(stop("進められる作業：なし（様子見、SC3-15：答え待ち）"), null);
    // URL のあとの、理由のない課題を見落とさない
    assert.notEqual(stop("進められる作業：なし（SC3-15：PR https://github.com/x/pull/53、SC3-30、SC3-31）"), null);
    // 中身のない理由
    for (const empty of ["…", "（）", "「」", "、"])
      assert.notEqual(stop(`進められる作業：なし（SC3-15：${empty}）`), null, empty);
  });
  test("ふつうの書き方の違いでは止めない", () => {
    for (const line of [
      "**進められる作業**：なし（SC3-15：答え待ち）",
      "**進められる作業：なし**（SC3-15：答え待ち）",
      "## 進められる作業：なし（SC3-15：答え待ち）",
      "進められる作業：なし（\n- SC3-15：答え待ち（PR #53）\n- SC3-30：SC3-15 のあと\n）",
      "待つ間に進める課題：なし（SC3-15：承認待ち）",
      "進められる作業：なし（SC3-15：答え待ち、SC3-16 のあと）",
      "進められる作業：なし（SC3-15・SC3-30：答え待ち）",
      "進められる作業：なし（[SC3-15](https://example.com/browse/SC3-15)：答え待ち）",
      "進められる作業：なし（\n1. SC3-15：答え待ち\n2. SC3-30：SC3-15 のあと\n）",
      "進められる作業：なし（SC3-15：https://github.com/x/pull/53 の答え待ち、SC3-30：答え待ち）",
      // 先に条件を満たさない行があっても、あとの行で通す
      "待つ間に進める課題：なし（レビュー待ち）\n進められる作業：なし（SC3-15：答え待ち）",
    ])
      assert.equal(stop(line), null, line);
  });
  test("止めたあとの再実行でも、条件を満たすまで止める", () => {
    assert.notEqual(stop("次：③", { stop_hook_active: true }), null);
    assert.equal(stop("進められる作業：なし（SC3-15：答え待ち）", { stop_hook_active: true }), null);
  });
  test("裏の処理が分からない（欄がない）ときは止めない", () => {
    assert.equal(idleStopReason({ last_assistant_message: "次：③" }), null);
    assert.equal(idleStopReason({}), null);
    assert.equal(idleStopReason({ last_assistant_message: "次：③", session_crons: [] }), null);
    assert.equal(idleStopReason({ last_assistant_message: "次：③", background_tasks: [] }), null);
  });
  test("settings.json の Stop に登録されている", () => {
    const s = JSON.parse(readFileSync(new URL("../../.claude/settings.json", import.meta.url), "utf8"));
    assert.ok(JSON.stringify(s.hooks.Stop).includes("no-idle-stop.mjs"));
  });
  test("道具として動かすと、終了コード 2 で止まり、理由が出る", () => {
    const run = (input) =>
      spawnSync(process.execPath, [fileURLToPath(new URL("../../.claude/hooks/no-idle-stop.mjs", import.meta.url))], {
        input: JSON.stringify(input),
        encoding: "utf8",
      });
    const blocked = run({ last_assistant_message: "次：③", background_tasks: [], session_crons: [] });
    assert.equal(blocked.status, 2);
    assert.match(blocked.stderr, /止めました/);
    assert.equal(run({ last_assistant_message: "次", background_tasks: [{ status: "running" }], session_crons: [] }).status, 0);
  });
});

describe("japanese-reply / plain-terms / wait-needs-next / review-before-pr", () => {
  test("英語だけの行を見つける", () => {
    assert.equal(findEnglishLines("Now I will run the tests here.").length, 1);
    assert.equal(findEnglishLines("テストを流します（`uv run pytest`）。").length, 0);
  });
  // 道具の前の確かめは、直前の道具の結果のあとに書いた文だけを見る（SC3-46 のレビュー2回目）
  const testDir = fileURLToPath(new URL(`../../tmp/hook-tests-${process.pid}/`, import.meta.url));
  after(() => rmSync(testDir, { recursive: true, force: true }));
  const said = (text) => ({ type: "assistant", message: { content: [{ type: "text", text }] } });
  const toolResult = { type: "user", message: { content: [{ type: "tool_result", content: "ok" }] } };
  const beforeTool = (entries) => {
    mkdirSync(testDir, { recursive: true });
    const path = `${testDir}transcript-${Math.random().toString(36).slice(2)}.jsonl`;
    writeFileSync(path, entries.map((e) => JSON.stringify(e)).join("\n") + "\n");
    return spawnSync(process.execPath, [fileURLToPath(new URL("../../.claude/hooks/japanese-reply.mjs", import.meta.url))], {
      input: JSON.stringify({ hook_event_name: "PreToolUse", tool_name: "Bash", transcript_path: path }),
      encoding: "utf8",
    });
  };
  test("japanese-reply：道具の直前の英語の行で止まる", () => {
    const r = beforeTool([toolResult, said("Now I will run the tests here.")]);
    assert.equal(r.status, 2);
    assert.match(r.stderr, /道具を呼ぶ前に止めました/);
  });
  test("japanese-reply：前の道具のために書いた英語の行と、日本語の行では止めない", () => {
    assert.equal(beforeTool([said("Now I will run the tests here."), toolResult]).status, 0);
    assert.equal(
      beforeTool([said("Now I will run the tests here."), toolResult, said("テストを流します。")]).status,
      0,
    );
  });
  test("説明なしの用語を見つける", () => {
    assert.deepEqual(findUndefinedTerms("HUD を直した", ["HUD"]), ["HUD"]);
    assert.deepEqual(findUndefinedTerms("HUD（上の表示）を直した", ["HUD"]), []);
  });
  test("待つと書いたら、待つ間に進める課題が要る", () => {
    assert.notEqual(findWaitWithoutNext("CI を裏で見張ります。"), null);
    assert.equal(findWaitWithoutNext("CI を裏で見張ります。\n待つ間に進める課題：SC3-5"), null);
  });
  test("wait-needs-next は、no-idle-stop が止める入力（裏の処理も予約もない）では見ない（SC3-46）", () => {
    const text = "オーナーの答えを待っています。";
    const input = (background_tasks, last_assistant_message = text, session_crons = []) => ({
      background_tasks,
      session_crons,
      last_assistant_message,
    });
    // 裏の処理が動いている間に、進める課題を書かずに待つ
    assert.notEqual(waitStopReason(input([{ status: "running" }])), null);
    assert.notEqual(waitStopReason(input([{ status: "completed" }, { status: "running" }])), null);
    assert.equal(waitStopReason(input([{ status: "running" }], `${text}\n待つ間に進める課題：SC3-5`)), null);
    // 裏の処理がないときは、no-idle-stop に任せる
    assert.equal(waitStopReason(input([])), null);
    assert.equal(waitStopReason(input([{ status: "completed" }])), null);
    // no-idle-stop が通すとき（予約がある・予約の欄がない）は、任せずにここで見る（SC3-46 のレビュー1回目）
    assert.notEqual(waitStopReason(input([], text, [{ id: "c1" }])), null);
    assert.notEqual(waitStopReason({ background_tasks: [], last_assistant_message: text }), null);
    // 一覧がない入力は分からないので、今までどおり文で見る
    assert.notEqual(waitStopReason(input(undefined)), null);
  });
  test("wait-needs-next を動かすと、終了コード 2 で止まる（SC3-46 のレビュー1回目）", () => {
    const run = (input) =>
      spawnSync(process.execPath, [fileURLToPath(new URL("../../.claude/hooks/wait-needs-next.mjs", import.meta.url))], {
        input: JSON.stringify({ last_assistant_message: "CI の緑を待っています。", session_crons: [], ...input }),
        encoding: "utf8",
      }).status;
    assert.equal(run({ background_tasks: [{ status: "running" }] }), 2);
    assert.equal(run({ background_tasks: [] }), 0);
    assert.equal(run({ background_tasks: [{ status: "running" }], stop_hook_active: true }), 0);
  });
  test("コードの場所を見分ける", () => {
    assert.equal(isCodeFile("backend/app/main.py"), true);
    assert.equal(isCodeFile("infra/main.tf"), true);
    assert.equal(isCodeFile("docs/handoff.md"), false);
  });
});

describe("settings.json のつなぎ方（SC3-46）", () => {
  const hooksDir = new URL("../../.claude/hooks/", import.meta.url);
  const settings = JSON.parse(readFileSync(new URL("../../.claude/settings.json", import.meta.url), "utf8"));
  const entries = Object.values(settings.hooks).flat();
  const wired = new Set(
    entries.flatMap((e) => e.hooks).map((h) => h.args?.[0]?.split("/").pop() ?? `args なし：${h.command}`),
  );
  // Hook として動かすファイルだけ（先頭の判定の行がある。補助の部品は数えない）
  const files = readdirSync(hooksDir).filter(
    (name) => name.endsWith(".mjs") && /process\.(argv\[1\]|stdin)/.test(readFileSync(new URL(name, hooksDir), "utf8")),
  );
  test("つないだ Hook と、Hook のファイルが1対1で合う", () => {
    assert.deepEqual([...wired].sort(), files.sort());
  });
  test("どの事象・どの対象に、どの Hook をつなぐか", () => {
    const actual = Object.entries(settings.hooks).flatMap(([event, list]) =>
      list.flatMap((e) => e.hooks.map((h) => `${event} ${e.matcher ?? ""} ${h.args?.[0]?.split("/").pop()}`)),
    );
    assert.deepEqual(actual.sort(), [
      "PostToolUse Bash|PowerShell main-checkout-stale.mjs",
      "PostToolUse Edit|Write|MultiEdit format-and-lint.mjs",
      "PostToolUse SubagentHandback save-agent-report.mjs",
      "PreToolUse * answer-first.mjs",
      "PreToolUse * japanese-reply.mjs",
      "PreToolUse Bash|PowerShell guard-commit.mjs",
      "PreToolUse Bash|PowerShell guard-delete.mjs",
      "PreToolUse Bash|PowerShell guard-inline-backslash.mjs",
      "PreToolUse Bash|PowerShell guard-long-foreground.mjs",
      "PreToolUse Bash|PowerShell guard-merge-head.mjs",
      "PreToolUse Bash|PowerShell guard-no-verify.mjs",
      "PreToolUse Bash|PowerShell guard-settings-stash.mjs",
      "PreToolUse Bash|PowerShell review-before-pr.mjs",
      "PreToolUse Edit|Write|MultiEdit|Bash|PowerShell guard-aws-cost.mjs",
      "PreToolUse Read|Edit|Write|MultiEdit|Grep|Glob|Bash|PowerShell protect-secrets.mjs",
      "PreToolUse mcp__.*__(createJiraIssue|editJiraIssue|executeWrite|transitionJiraIssue) guard-jira-fields.mjs",
      "PreToolUse mcp__.*__(transitionJiraIssue|executeWrite|editJiraIssue) guard-done-evidence.mjs",
      "SessionStart  main-checkout-stale.mjs",
      "Stop  answer-in-final.mjs",
      "Stop  japanese-reply.mjs",
      "Stop  link-paths.mjs",
      "Stop  no-idle-stop.mjs",
      "Stop  plain-terms.mjs",
      "Stop  wait-needs-next.mjs",
      "SubagentStop  save-agent-report.mjs",
    ]);
  });
  test("守りの Hook は、失敗・時間切れのときも止める側に倒す（onFailure: block）", () => {
    const hooks = entries.flatMap((e) => e.hooks);
    for (const name of ["protect-secrets.mjs", "guard-aws-cost.mjs", "guard-settings-stash.mjs"]) {
      const h = hooks.find((x) => x.args?.[0]?.endsWith(name));
      assert.equal(h?.onFailure, "block", name);
    }
  });
  test("外すと決めた Hook が残っていない", () => {
    for (const name of ["guard-cite-sources.mjs", "japanese-reminder.mjs"]) {
      assert.equal(wired.has(name), false, name);
      assert.equal(files.includes(name), false, name);
    }
    assert.equal(entries.some((e) => e.matcher === "Skill"), false);
  });
});

describe("answer-in-final", () => {
  // 記録（jsonl）の形は、2026-11-25 の会話の記録で確かめた：
  // 作業中に届いたメッセージは attachment.type = queued_command、前回の返答の終わりは system の stop_hook_summary
  const queued = (text, kind = "human") =>
    JSON.stringify({
      type: "attachment",
      attachment: { type: "queued_command", origin: { kind }, prompt: [{ type: "text", text }] },
    });
  const stopSummary = JSON.stringify({ type: "system", subtype: "stop_hook_summary" });
  const assistant = JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "作業中" }] } });

  test("この回に届いたメッセージだけを集める（前回の返答より前は数えない）", () => {
    const jsonl = [queued("前の回の質問"), stopSummary, assistant, queued("React って何?"), assistant, queued("表示されている?")].join("\n");
    assert.deepEqual(queuedMessagesOfThisTurn(jsonl), ["React って何?", "表示されている?"]);
  });
  test("裏の作業の終わりの知らせ（task-notification）は数えない", () => {
    const jsonl = [stopSummary, queued("<task-notification>…</task-notification>", "task-notification")].join("\n");
    assert.deepEqual(queuedMessagesOfThisTurn(jsonl), []);
  });
  test("prompt が文字列でも読める。壊れた行は飛ばす", () => {
    const line = JSON.stringify({
      type: "attachment",
      attachment: { type: "queued_command", origin: { kind: "human" }, prompt: "文字列の質問" },
    });
    assert.deepEqual(queuedMessagesOfThisTurn(["{壊れた", line].join("\n")), ["文字列の質問"]);
  });
  test("届いたメッセージがあり、最後の返答に見出しがなければ止める", () => {
    assert.notEqual(findMissingAnswerSection(["React って何?"], "作業の状況です。"), null);
    assert.notEqual(findMissingAnswerSection(["React って何?"], undefined), null);
  });
  test("見出しがあれば通す。届いたメッセージがなければ通す", () => {
    assert.equal(findMissingAnswerSection(["React って何?"], `${HEADING}\n\n| 用語 | 役割 |`), null);
    assert.equal(findMissingAnswerSection([], "作業の状況です。"), null);
  });
  test("Esc で止めた回（区切りの記録なし）のメッセージは、オーナーが新しく送ったメッセージで区切る", () => {
    const ownerPrompt = JSON.stringify({ type: "user", message: { content: [{ type: "text", text: "次の質問" }] } });
    const toolResult = JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", content: "結果" }] } });
    const jsonl = [queued("止めた回の質問"), ownerPrompt, assistant, toolResult, assistant].join("\n");
    assert.deepEqual(queuedMessagesOfThisTurn(jsonl), []);
    // 道具の結果・Claude Code が足す文（isMeta）では区切らない
    const meta = JSON.stringify({ type: "user", isMeta: true, message: { content: [{ type: "text", text: "x" }] } });
    assert.deepEqual(queuedMessagesOfThisTurn([ownerPrompt, queued("Q"), toolResult, meta].join("\n")), ["Q"]);
  });
  test("止めたあとの書き直しの回は、止めたあとに届いたメッセージだけを数える", () => {
    const jsonl = [queued("止めた理由の質問"), stopSummary, assistant, queued("書き直しの間の質問")].join("\n");
    assert.deepEqual(queuedMessagesOfThisTurn(jsonl), ["書き直しの間の質問"]);
  });
  test("見出しは行の始めで、下に中身が要る（引用・コードブロック・空の見出しは通さない）", () => {
    const q = ["React って何?"];
    assert.notEqual(findMissingAnswerSection(q, `「${HEADING}」は上に書きました。`), null);
    assert.notEqual(findMissingAnswerSection(q, `作業です。\n\n${HEADING}\n`), null);
    assert.notEqual(findMissingAnswerSection(q, `${HEADING}\n\n## 作業の状況\n完了`), null);
    assert.notEqual(findMissingAnswerSection(q, "```\n" + `${HEADING}\n答え\n` + "```"), null);
    assert.notEqual(findMissingAnswerSection(q, `#${HEADING}\n答え`), null);
    assert.equal(findMissingAnswerSection(q, `作業です。\n\n${HEADING}\n\n### React\n部品の仕組み`), null);
  });
  test("書き直しの回（acrossStops）は、Hook が止めた区切りを越えて回の始まりまで数える", () => {
    const ownerPrompt = JSON.stringify({ type: "user", message: { content: "最初の依頼" } });
    const jsonl = [queued("前の回"), ownerPrompt, queued("React って何?"), assistant, stopSummary, assistant].join("\n");
    assert.deepEqual(queuedMessagesOfThisTurn(jsonl), []);
    assert.deepEqual(queuedMessagesOfThisTurn(jsonl, { acrossStops: true }), ["React って何?"]);
  });
  test("命令（commandMode が prompt 以外）は数えない", () => {
    const bash = JSON.stringify({
      type: "attachment",
      attachment: { type: "queued_command", origin: { kind: "human" }, commandMode: "bash", prompt: "git status" },
    });
    const prompt = JSON.stringify({
      type: "attachment",
      attachment: { type: "queued_command", origin: { kind: "human" }, commandMode: "prompt", prompt: "質問" },
    });
    assert.deepEqual(queuedMessagesOfThisTurn([bash, prompt].join("\n")), ["質問"]);
  });
  test("Windows の改行（CRLF）と、見出しの付け足しを通す", () => {
    const q = ["React って何?"];
    assert.equal(findMissingAnswerSection(q, `作業です。\r\n\r\n${HEADING}\r\n\r\n答え\r\n`), null);
    assert.equal(findMissingAnswerSection(q, `${HEADING}（2件）\n\n答え`), null);
  });
  // ---- SC3-78：一つひとつに答えたか（docs/test-plans/SC3-78.md の B1〜B7） ----
  test("B1：2件届いて、答えが1件分だけなら止める（完了条件）", () => {
    const q = ["React って何?", "表示されている?"];
    const last = `作業です。\n\n${HEADING}\n- 「React って何?」→ 画面の部品の仕組みです。`;
    const result = findUnansweredMessages(q, last);
    assert.deepEqual(result, ["表示されている?"]);
  });
  test("B2：2件とも頭の言葉を引いて答えていれば通す（完了条件）", () => {
    const q = ["React って何?", "表示されている?"];
    const last = `${HEADING}\n- 「React って何?」→ 部品の仕組み\n- 「表示されている?」→ はい`;
    assert.deepEqual(findUnansweredMessages(q, last), []);
    // 空白の有無は区別しない。### の小見出しも1件と数える
    const sub = `${HEADING}\n### Reactって何?\n部品\n### 表示されている?\nはい`;
    assert.deepEqual(findUnansweredMessages(q, sub), []);
  });
  test("B3：2行あっても、同じメッセージの言葉だけなら止める", () => {
    const q = ["React って何?", "表示されている?"];
    const last = `${HEADING}\n- 「React って何?」→ 部品\n- 「React って何?」の続き → 仕組み`;
    assert.deepEqual(findUnansweredMessages(q, last), ["表示されている?"]);
  });
  test("B4：貼り付けだけのメッセージは、貼り付けの中の最初の言葉で見る", () => {
    const q = ['<pasted_content id="0c15">\nコストと使用状況 情報\n\n残りのクレジット\n$157.57\n</pasted_content id="0c15">'];
    assert.deepEqual(findUnansweredMessages(q, `${HEADING}\n- 「コストと使用状況 情報」→ 受け取りました`), []);
    assert.deepEqual(findUnansweredMessages(q, `${HEADING}\n- クレジットの値 → 受け取りました`), [q[0]]);
  });
  test("B4：文字のないメッセージ（画像だけ）は、数だけを見る", () => {
    const q = ["（文字なし。画像など）"];
    assert.deepEqual(findUnansweredMessages(q, `${HEADING}\n- 画像 → 見ました`), []);
    // 2件届いて答えが1行なら、数が足りないので止める（Q1）。足りない1件だけを出す（C7）
    assert.equal(findUnansweredMessages([q[0], q[0]], `${HEADING}\n- 画像 → 見ました`).length, 1);
  });
  // 合間の文のリンク：途中のメッセージが届いたあとに、合間の文（assistant の text）に書いたリンク
  const said = (text) => JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } });
  test("B5：合間に書いたリンクが最後の返答になければ止める", () => {
    const jsonl = [stopSummary, said("作業中"), queued("リンクが開かない"), said("開けるリンク：[a](docs/a.md)")].join("\n");
    assert.deepEqual(findMissingInterimLinks(jsonl, `${HEADING}\n- 「リンクが開かない」→ 上に書きました`), ["docs/a.md"]);
  });
  test("B6：同じリンクが最後の返答にあれば通す。届く前に書いたリンクは見ない", () => {
    const jsonl = [stopSummary, said("前のリンク [b](docs/b.md)"), queued("リンクが開かない"), said("[a](docs/a.md)")].join("\n");
    assert.deepEqual(findMissingInterimLinks(jsonl, `${HEADING}\n- 「リンクが開かない」→ [a](docs/a.md)`), []);
  });
  test("B7：途中のメッセージがなければ何もしない", () => {
    assert.deepEqual(findUnansweredMessages([], "作業です。"), []);
    const jsonl = [stopSummary, said("[a](docs/a.md)")].join("\n");
    assert.deepEqual(findMissingInterimLinks(jsonl, "作業です。"), []);
  });
  // ---- /code-review 1回目の指摘の直し（C1〜C7） ----
  test("C1：書き直しの回は、止められた前の返答と合わせて見る（直す行だけ書けば通る）", () => {
    const owner = JSON.stringify({ type: "user", message: { content: "依頼" } });
    const first = `${HEADING}\n- 「React って何?」→ 部品 [a](docs/a.md)`;
    const jsonl = [owner, queued("React って何?"), queued("表示されている?"), said(first), stopSummary].join("\n");
    const replies = visibleReplies(jsonl, `${HEADING}\n- 「表示されている?」→ はい`, { acrossStops: true });
    const q = queuedMessagesOfThisTurn(jsonl, { acrossStops: true });
    assert.equal(findMissingAnswerSection(q, replies), null);
    assert.deepEqual(findUnansweredMessages(q, replies), []);
    assert.deepEqual(findMissingInterimLinks(jsonl, replies, { acrossStops: true }), []);
  });
  test("C2：全角・半角の違い（？と?、Ｒと R）と、かぎかっこの有無は区別しない", () => {
    const q = ["表示されている?", "React って何?"];
    assert.deepEqual(findUnansweredMessages(q, `${HEADING}\n- 表示されている？→ はい\n- Ｒｅａｃｔって何？→ 部品`), []);
  });
  test("C3：表の行で答えても数える（区切りの行は数えない）", () => {
    const q = ["React って何?"];
    assert.deepEqual(findUnansweredMessages(q, `${HEADING}\n| 質問 | 答え |\n| --- | --- |\n| React って何? | 部品 |`), []);
    // 区切りの行だけでは、答えの数に入らない
    const img = ["（文字なし。画像など）"];
    assert.deepEqual(findUnansweredMessages(img, `${HEADING}\n| --- |\n見ました`), img);
  });
  test("C4：リンク先が最後の返答のどこかにあればよい。コードブロックの中は見ない。かっこを含むリンク先も読む", () => {
    const url = "https://github.com/o/r/pull/80";
    const jsonl = [stopSummary, queued("PR は?"), said(`[PR](${url}) と \`\`\`\n[x](docs/x.md)\n\`\`\``)].join("\n");
    assert.deepEqual(findMissingInterimLinks(jsonl, `${HEADING}\n- 「PR は?」→ <${url}>`), []);
    const wiki = "https://ja.wikipedia.org/wiki/X_(Y)";
    const j2 = [stopSummary, queued("意味は?"), said(`[X](${wiki} "題")`)].join("\n");
    assert.deepEqual(findMissingInterimLinks(j2, `${HEADING}\n- 「意味は?」→ 説明だけ`), [wiki]);
  });
  test("C5：URL と画像の札は、頭の言葉にしない", () => {
    const q = ["https://github.com/o/r/pull/80 これ見て", "[Image #1] この画面は?"];
    assert.deepEqual(findUnansweredMessages(q, `${HEADING}\n- [PR](https://github.com/o/r/pull/80) → 見ました`), q);
    assert.deepEqual(findUnansweredMessages(q, `${HEADING}\n- 「これ見て」→ 見ました\n- 「この画面は?」→ 一覧です`), []);
  });
  test("C6：字下げした箇条書きは、答えの数に入れない", () => {
    const img = ["（文字なし。画像など）", "（文字なし。画像など）"];
    assert.equal(findUnansweredMessages(img, `${HEADING}\n- 画像 → 見ました\n  - 補足1\n  - 補足2`).length, 1);
  });
  test("C7：同じ文のメッセージが重なっても、足りない分だけを出す", () => {
    const img = ["（文字なし。画像など）", "（文字なし。画像など）", "（文字なし。画像など）"];
    assert.equal(findUnansweredMessages(img, `${HEADING}\n- 1枚目\n- 2枚目`).length, 1);
  });
  // ---- /code-review 2回目（最後）の指摘の直し（D1〜D5） ----
  const toolUse = JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: {} }] } });
  test("D1：止められた前の返答のあとに道具を使ったら、その返答は見えないものとして合わせない", () => {
    const owner = JSON.stringify({ type: "user", message: { content: "依頼" } });
    const first = `${HEADING}\n- 「React って何?」→ 部品`;
    const opts = { acrossStops: true };
    // 止められた → 道具を使った → 見出しのない返答：前の返答は合間の文になったので、見出しがないとして止める
    const j1 = [owner, queued("React って何?"), said(first), stopSummary, toolUse].join("\n");
    assert.notEqual(findMissingAnswerSection(["React って何?"], visibleReplies(j1, "作業です。", opts)), null);
    // 合間の文 → 道具 → 文のない最後の記録で止められた：合間の文を、止められた返答として拾わない
    const j2 = [owner, queued("React って何?"), said(first), toolUse, stopSummary].join("\n");
    assert.equal(visibleReplies(j2, "作業です。", opts), "作業です。");
  });
  test("D2：書き直しで見出しなしの行だけを書いても、答えとして数える（前の返答の答えの節のあとに別の見出しがあっても）", () => {
    const owner = JSON.stringify({ type: "user", message: { content: "依頼" } });
    const first = `${HEADING}\n- 「React って何?」→ 部品\n\n## 次にやること\n- テスト`;
    const opts = { acrossStops: true };
    const jsonl = [owner, queued("React って何?"), queued("表示されている?"), said(first), stopSummary].join("\n");
    const q = queuedMessagesOfThisTurn(jsonl, opts);
    assert.deepEqual(findUnansweredMessages(q, visibleReplies(jsonl, "- 「表示されている?」→ はい", opts)), []);
  });
  test("D3：表の見出しの行と、横線（- - -）は答えの数に入れない", () => {
    const img = ["（文字なし。画像など）", "（文字なし。画像など）"];
    const table = `${HEADING}\n| 画像 | 見たこと |\n| --- | --- |\n| 1枚目 | 一覧画面 |`;
    assert.equal(findUnansweredMessages(img, table).length, 1);
    assert.equal(findUnansweredMessages(img, `${HEADING}\n- 画像 → 見ました\n- - -`).length, 1);
  });
  test("D4：英字の大文字・小文字は区別しない", () => {
    assert.deepEqual(findUnansweredMessages(["react って何?"], `${HEADING}\n- 「Reactって何?」→ 部品`), []);
  });
  test("D5：インラインのコード（`…`）の中のリンクの形は集めない", () => {
    const jsonl = [stopSummary, queued("書き方は?"), said("書き方は `[名前](docs/x.md)` です")].join("\n");
    assert.deepEqual(findMissingInterimLinks(jsonl, `${HEADING}\n- 「書き方は?」→ 上のとおり`), []);
  });
  test("文字のないメッセージ（画像だけ）は「文字なし」と出す", () => {
    const line = JSON.stringify({
      type: "attachment",
      attachment: { type: "queued_command", origin: { kind: "human" }, prompt: [{ type: "image" }] },
    });
    assert.deepEqual(queuedMessagesOfThisTurn(line), ["（文字なし。画像など）"]);
  });
});
