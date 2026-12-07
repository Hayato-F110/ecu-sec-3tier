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
  test("A3：変える操作（apply・destroy・import）は確認、settings で禁じている state rm・force-unlock は止める", () => {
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
  // ---- /code-review 1回目の指摘の直し（R1〜R9） ----
  test("R1：閉じない引用符（コメントの don't など）のあとの呼び出しも見る", () => {
    const read = files({ "tmp/x/d.sh": `# don't run twice\nTF=${TF_BASH}\n"$TF" destroy -auto-approve\n` });
    assert.ok(ask("bash tmp/x/d.sh", read));
    assert.ok(ask("echo it\\'s && terraform apply"));
    assert.ok(ask("cat > n.txt <<'EOF'\nit's done\nEOF\nterraform apply"));
    // 引用符は行をまたがせないので、2行目の閉じの引用符のあとが見えなくなる。変える操作が並んでいれば確認を出す
    assert.ok(ask('git commit -m "a\nb" && terraform apply'));
    // terraform の名前だけの複数行のコミットのメッセージでは出さない（毎回の確認を避ける）
    assert.ok(!ask('git commit -m "SC3-79 terraform の確かめ\n\n本文"'));
  });
  test("R2：決まった語・包む命令・サブシェル・& のうしろの呼び出しも見る", () => {
    for (const command of [
      "if true; then terraform apply plan.bin; fi",
      "nohup terraform destroy -auto-approve > log &",
      "(cd infra/classic && terraform apply)",
      "terraform plan & terraform apply",
      "echo $(terraform apply -auto-approve)",
      "echo `terraform destroy`",
      "time terraform apply",
      "timeout 600 terraform destroy",
      "sudo -E terraform apply",
      "for d in a; do terraform -chdir=$d destroy; done",
      "{ terraform apply; }",
    ]) {
      assert.ok(ask(command), command);
    }
  });
  test("R3：source・.・パイプでシェルに渡す・cmd /c・iex で流すスクリプトも見る", () => {
    const read = files({ "tmp/x/d.sh": `"${TF_BASH}" destroy\n`, "tmp/x/a.ps1": `& '${TF_WIN}' apply\n`, "tmp/x/d.bash": "terraform destroy\n" });
    assert.ok(ask("source tmp/x/d.sh", read));
    assert.ok(ask(". tmp/x/d.sh", read));
    assert.ok(ask(". ./tmp/x/a.ps1", read));
    assert.ok(ask("cat tmp/x/d.sh | bash", read));
    assert.ok(ask("./tmp/x/d.bash", read));
    assert.ok(ask('cmd /c "terraform apply"'));
    assert.ok(ask("iex 'terraform destroy'"));
    assert.ok(ask('Invoke-Expression "terraform apply"'));
  });
  test("R4：置き換えられない変数で呼ぶ変える操作は、確認を出す", () => {
    assert.ok(ask('TF=$(command -v terraform); "$TF" -chdir=infra/classic destroy -auto-approve'));
    assert.ok(ask(`export TF=${TF_BASH}; "$TF" apply`));
    assert.ok(ask(`$tf='${TF_WIN}'; & $tf apply`));
    assert.ok(ask("$env:TF apply"));
    assert.ok(ask(`\uFEFF$tf = '${TF_WIN}'\n& $tf apply`));
    // 変える操作の言葉がなければ出さない
    assert.ok(!ask('"$TF" plan'));
  });
  test("R5：行の続きの記号を、もう一方のシェルのものと取り違えない", () => {
    assert.ok(ask("echo started at `date`\nterraform apply plan.bin"));
    assert.ok(ask("Set-Location C:\\work\\\nterraform destroy"));
    // 続きの記号でつないだ apply は、今までどおり見る
    assert.ok(ask("terraform \\\n  -chdir=infra/classic \\\n  apply plan.bin"));
    assert.ok(ask("terraform `\n  -chdir=infra/classic `\n  destroy"));
  });
  test("R6：settings で禁じている操作は、置き場所つきでも止める", () => {
    const aws = "'/c/Program Files/Amazon/AWSCLIV2/aws.exe'";
    assert.equal(decideCli(`${aws} iam create-access-key --user-name x`, none).decision, "block");
    assert.equal(decideCli(`'${TF_BASH}' state rm aws_s3_bucket.a`, none).decision, "block");
    assert.equal(decideCli(`'${TF_BASH}' force-unlock 1`, none).decision, "block");
    assert.equal(decideCli("aws.exe organizations list-accounts", none).decision, "block");
  });
  test("R7：作る・動かす・開ける操作と、terraform の state を変える操作も確認を出す", () => {
    for (const command of [
      "aws rds restore-db-instance-from-db-snapshot --db-instance-identifier x",
      "aws ec2 authorize-security-group-ingress --port 22 --cidr 0.0.0.0/0",
      "aws ec2 start-instances --instance-ids i-1",
      "aws ssm send-command --document-name x",
      "aws lambda invoke --function-name f out.json",
      "terraform taint aws_instance.a",
      "terraform untaint aws_instance.a",
      "terraform state mv a b",
      "terraform state push s.tfstate",
      "terraform workspace delete w",
      "terraform refresh",
    ]) {
      assert.ok(ask(command), command);
    }
    for (const command of ["aws ec2 describe-security-groups", "aws ssm get-parameter --name /a", "terraform state show a", "terraform workspace list"]) {
      assert.ok(!ask(command), command);
    }
  });
  test("R8：= で書いた旗と、値をとらない旗で、サービス名を読み飛ばさない", () => {
    assert.ok(ask("aws --cli-read-timeout=0 ec2 terminate-instances --instance-ids i-1"));
    assert.ok(ask("aws --cli-auto-prompt ec2 terminate-instances --instance-ids i-1"));
    assert.ok(ask("aws --region=ap-northeast-1 ec2 terminate-instances --instance-ids i-1"));
    assert.ok(ask("aws --cli-read-timeout 0 ec2 terminate-instances --instance-ids i-1"));
  });
  test("R9：出力の行き先がくっついていても見る", () => {
    assert.ok(ask("terraform -chdir=infra/classic destroy>tmp/d.log"));
    assert.ok(ask("terraform apply 2>tmp/e.log"));
    assert.ok(ask("terraform apply &>tmp/e.log"));
  });
  // ---- /code-review 2回目の指摘の直し（S1〜S9） ----
  test("S1：値の分からない変数（$(…)・式）で呼ぶ変える操作は、確認を出す", () => {
    assert.ok(ask('TF="$(command -v terraform)"; "$TF" -chdir=x destroy -auto-approve'));
    assert.ok(ask('TF="$(which terraform)"\n"$TF" apply'));
    assert.ok(ask("$tf = (Get-Command terraform).Source; & $tf apply"));
    assert.ok(ask("$tf = Join-Path $env:LOCALAPPDATA 'x\\terraform.exe'; & $tf -chdir=x destroy"));
  });
  test("S2：PowerShell の引用符のない C:\\…\\terraform.exe も見る", () => {
    assert.ok(ask("C:\\tools\\terraform.exe -chdir=infra/classic apply plan.bin"));
    assert.ok(ask("& C:\\tools\\terraform.exe destroy"));
    assert.ok(ask("Set-Location infra\\classic\\; terraform apply"));
  });
  test("S3：PowerShell で結果を変数に入れるコマンドも見る", () => {
    assert.ok(ask("$out = terraform apply plan.bin"));
    assert.ok(ask("$r = aws ec2 terminate-instances --instance-ids i-1"));
  });
  test("S4：値をとる旗の包む命令・PowerShell のブロックの中も見る", () => {
    for (const command of [
      "sudo -u me terraform apply",
      "xargs -n 1 terraform apply",
      "timeout -s KILL 600 terraform destroy",
      "nice -n 10 terraform apply",
      "Start-Process terraform -ArgumentList 'apply' -Wait",
      "Invoke-Command -ScriptBlock { terraform apply }",
      "Measure-Command { terraform destroy -auto-approve }",
      "Get-ChildItem | ForEach-Object { terraform apply }",
    ]) {
      assert.ok(ask(command), command);
    }
  });
  test("S5：aws は読むだけの操作のほかは確認を出す（deploy・publish・batch・change・website など）", () => {
    for (const command of [
      "aws cloudformation deploy --template-file t.yml --stack-name s",
      "aws lambda publish-version --function-name f",
      "aws dynamodb batch-write-item --request-items file://x.json",
      "aws route53 change-resource-record-sets --hosted-zone-id z",
      "aws rds promote-read-replica --db-instance-identifier x",
      "aws s3 website s3://b --index-document index.html",
    ]) {
      assert.ok(ask(command), command);
    }
    for (const command of ["aws dynamodb batch-get-item --request-items x", "aws s3 presign s3://b/k", "aws logs filter-log-events --log-group-name g", "aws --version"]) {
      assert.ok(!ask(command), command);
    }
  });
  test("S6：同じコマンドの cd の行き先から、スクリプトのファイルを読む", () => {
    const read = files({ "tmp/x/d.sh": "terraform plan\n", "../tmp/x/d.sh": "terraform destroy -auto-approve\n" });
    assert.ok(ask("cd .. && bash tmp/x/d.sh", read));
    assert.ok(!ask("bash tmp/x/d.sh", read));
    // 行き先が分からない cd のあとは、確認を出す
    assert.ok(ask('cd "$HOME/x" && bash tmp/x/d.sh', read));
  });
  test("S7：拡張子のないスクリプトと、変数で呼ぶ refresh・state push も見る", () => {
    const read = files({ "tmp/x/destroy": "#!/usr/bin/env bash\nterraform destroy -auto-approve\n" });
    assert.ok(ask("./tmp/x/destroy", read));
    assert.ok(ask('"$TF" refresh'));
    assert.ok(ask('"$TF" state push s.tfstate'));
  });
  test("S9：旗だけのシェル（bash --version）では確認を出さない", () => {
    assert.ok(!ask("bash --version"));
    assert.ok(!ask("pwsh -NoProfile -Version"));
    assert.ok(ask("cat tmp/x/d.sh | bash -s"));
  });
  test("A10：止める判定と確認の判定が両方当たれば、止めるほうにする", () => {
    assert.equal(decideCli("aws ec2 create-nat-gateway --subnet-id x", none).decision, "block");
    assert.equal(decideCli("terraform apply", none).decision, "ask");
    assert.equal(decideCli("terraform plan", none).decision, null);
  });
});
