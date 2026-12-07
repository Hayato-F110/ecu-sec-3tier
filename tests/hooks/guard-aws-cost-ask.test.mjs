// SC3-79：terraform・aws の変える操作は、呼び方（置き場所つき・つないだ形・変数・スクリプトのファイル）によらず確認を出す。
// テストの一覧は docs/test-plans/SC3-79.md の A1〜A10。
// 実行：node --test tests/hooks/
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

import { checkAskCli, decideCli } from "../../.claude/hooks/guard-aws-cost.mjs";

const TF_BASH = "/c/Users/x/AppData/Local/Microsoft/WinGet/Packages/Hashicorp.Terraform/terraform.exe";
const TF_WIN = "C:\\Users\\x\\AppData\\Local\\Microsoft\\WinGet\\Packages\\Hashicorp.Terraform\\terraform.exe";

// スクリプトのファイルの中身を、テストの中だけで差し替える（ない場所は null）
const files = (map) => (file) => (Object.hasOwn(map, file) ? map[file] : null);
const none = files({});
const ask = (command, read = none) => checkAskCli(command, read).length > 0;

describe("guard-aws-cost：呼び方によらず確認を出す（SC3-79）", () => {
  test("A1：置き場所つきの terraform を && でつないでも確認を出す", () => {
    assert.ok(ask(`cd .. && echo start && '${TF_BASH}' -chdir=infra/classic apply -input=false plan.bin`));
  });
  test("A2：PowerShell の & '…\\terraform.exe' destroy も確認を出す", () => {
    assert.ok(ask(`& '${TF_WIN}' -chdir=infra/classic destroy`));
    assert.ok(ask(`Set-Location x; & "${TF_WIN}" apply`));
  });
  test("A3：変える操作（apply・destroy・import・state rm・force-unlock）", () => {
    for (const command of [
      "terraform apply",
      "terraform -chdir=infra/classic destroy -auto-approve",
      "terraform import aws_s3_bucket.a b",
      "terraform state rm aws_s3_bucket.a",
      "terraform force-unlock 1234",
      "TERRAFORM.EXE apply",
      "env TF_LOG=1 terraform apply",
      "TF_IN_AUTOMATION=1 terraform apply",
    ]) {
      assert.ok(ask(command), command);
    }
  });
  test("A4：変数に入れた置き場所で呼んでも確認を出す", () => {
    assert.ok(ask(`TF='${TF_BASH}'\n"$TF" -chdir=x destroy -auto-approve`));
    assert.ok(ask(`TF="${TF_BASH}"; \${TF} apply`));
    assert.ok(ask(`$tf = '${TF_WIN}'; & $tf apply`));
  });
  test("A5：スクリプトのファイルの中の呼び出しも見る", () => {
    const read = files({
      "tmp/x/destroy.sh": `#!/usr/bin/env bash\nset -euo pipefail\nTF='${TF_BASH}'\n"$TF" -chdir=infra/classic destroy -auto-approve \\\n  -var a=b > tmp/x/destroy.log 2>&1\n`,
      "tmp/x/apply.ps1": `$tf = '${TF_WIN}'\n& $tf -chdir=infra/classic apply plan.bin\n`,
      "tmp/x/plan.sh": `TF='${TF_BASH}'\n"$TF" -chdir=infra/classic plan -out=p.bin\n`,
    });
    assert.ok(ask("bash tmp/x/destroy.sh", read));
    assert.ok(ask("cd .. && sh tmp/x/destroy.sh", read));
    assert.ok(ask("./tmp/x/destroy.sh", read));
    assert.ok(ask("pwsh -File tmp/x/apply.ps1", read));
    assert.ok(ask("& ./tmp/x/apply.ps1", read));
    // plan だけのスクリプトは確認を出さない
    assert.ok(!ask("bash tmp/x/plan.sh", read));
  });
  test("A6：aws の変える操作も、置き場所つき・つないだ形で確認を出す", () => {
    for (const command of [
      "'/c/Program Files/Amazon/AWSCLIV2/aws.exe' ec2 terminate-instances --instance-ids i-1",
      "cd x && aws s3 rm s3://b/k",
      "aws.exe ssm delete-parameter --name /a",
      "aws --region ap-northeast-1 ec2 run-instances --image-id x",
      "aws s3 sync frontend/dist s3://b",
      "aws ssm put-parameter --name /a",
    ]) {
      assert.ok(ask(command), command);
    }
  });
  test("A7：terraform の読むだけ・確かめるだけの操作は何も出さない", () => {
    for (const command of [
      "terraform plan",
      `'${TF_BASH}' -chdir=x plan -destroy -out=p.bin`,
      "terraform test",
      "terraform fmt -check",
      "terraform validate",
      "terraform state list",
      "terraform show -json p.bin",
      "terraform init -backend=false",
    ]) {
      assert.ok(!ask(command), command);
    }
  });
  test("A8：aws の読むだけの操作と、名前が terraform・aws でないコマンドは見ない", () => {
    for (const command of [
      "aws sts get-caller-identity",
      "aws ec2 describe-instances",
      "aws s3 ls",
      'git commit -m "terraform apply の手順を直す"',
      "echo terraform destroy",
      "grep -n 'aws ec2 delete-vpc' docs/x.md",
      "node --test tests/hooks/",
    ]) {
      assert.ok(!ask(command), command);
    }
  });
  test("A9：読めないスクリプトのファイルは確認を出す", () => {
    assert.ok(ask("bash tmp/x/missing.sh"));
    assert.ok(ask("pwsh -File tmp/x/missing.ps1"));
  });
  test("A11：Hook を動かすと、確認（ask）の答えを返す。plan には何も返さない", () => {
    const hook = fileURLToPath(new URL("../../.claude/hooks/guard-aws-cost.mjs", import.meta.url));
    const run = (command, toolName = "Bash") =>
      spawnSync(process.execPath, [hook], {
        input: JSON.stringify({ tool_name: toolName, tool_input: { command }, cwd: process.cwd() }),
        encoding: "utf8",
      });
    const applied = run(`cd .. && '${TF_BASH}' -chdir=infra/classic apply plan.bin`);
    assert.equal(applied.status, 0);
    assert.equal(JSON.parse(applied.stdout).hookSpecificOutput.permissionDecision, "ask");
    const destroyed = run(`& '${TF_WIN}' -chdir=infra/classic destroy`, "PowerShell");
    assert.equal(JSON.parse(destroyed.stdout).hookSpecificOutput.permissionDecision, "ask");
    const planned = run(`'${TF_BASH}' -chdir=infra/classic plan`);
    assert.equal(planned.status, 0);
    assert.equal(planned.stdout, "");
  });
  test("A10：止める判定と確認の判定が両方当たれば、止めるほうにする", () => {
    assert.equal(decideCli("aws ec2 create-nat-gateway --subnet-id x", none).decision, "block");
    assert.equal(decideCli("terraform apply", none).decision, "ask");
    assert.equal(decideCli("terraform plan", none).decision, null);
  });
});
