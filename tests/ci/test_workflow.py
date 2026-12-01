"""GitHub Actions の設定（.github/workflows）の決まりを確かめる（SC3-17 の A3）。

流し方（リポジトリの直下で）：uv run --project backend pytest tests/ci
決まりの出典：https://docs.github.com/en/actions/reference/security/secure-use
"""

import copy
import re
from collections.abc import Callable
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = sorted(
    p for p in (ROOT / ".github" / "workflows").glob("*") if p.suffix in (".yml", ".yaml")
)
CI = ROOT / ".github" / "workflows" / "ci.yml"
GATE = "ci-ok"
PINNED = re.compile(r"^[\w.-]+/[\w./-]+@[0-9a-f]{40}$")
USES_WITH_VERSION = re.compile(r"uses:\s*\S+@[0-9a-f]{40}\s+# v\d+\.\d+\.\d+\s*$")


# 検査のコマンド（CLAUDE.md）が、どの job でどう流れるか。空白をそろえて、全体が同じことを見る
NODE_TEST = "node --test --test-reporter=spec --test-reporter-destination=stdout"
JUNIT = "--test-reporter=junit --test-reporter-destination"
EXPECTED: dict[str, list[str]] = {
    "hooks": [
        f"{NODE_TEST} {JUNIT}=test-results/hooks.xml tests/hooks/ > test-results/hooks.txt 2>&1",
        f"{NODE_TEST} {JUNIT}=test-results/compose.xml tests/compose/"
        " > test-results/compose.txt 2>&1",
        "python3 tools/ci/report.py test-results --min-tests 155",
    ],
    "api": [
        "uv sync --locked",
        "uv run ruff check . ../tools ../tests/ci"
        " uv run ruff format --check . ../tools ../tests/ci",
        "uv run pytest ../tests/ci -v --junit-xml=../test-results/ci.xml"
        " > ../test-results/ci.txt 2>&1",
        "uv run pytest --junit-xml=../test-results/api.xml > ../test-results/api.txt 2>&1",
        "python3 tools/ci/report.py test-results --min-tests 830"
        " --require test_other_company_data_is_404_on_every_route_with_ids=9"
        " --require test_other_company_looks_the_same_as_missing=9"
        " --require test_permission_table=55"
        " --secret-env POSTGRES_PASSWORD --secret-env JWT_SECRET_KEY",
    ],
    "web": [
        "npm ci",
        "npm run lint npm run build",
        "npm test -- --reporter=default --reporter=junit"
        " --outputFile.junit=../test-results/web.xml > ../test-results/web.txt 2>&1",
        "python3 tools/ci/report.py test-results --min-tests 160",
    ],
    GATE: ["""echo "$RESULTS" | jq -e 'length == 3 and all(.[]; .result == "success")'"""],
}


def plain(run: str) -> str:
    return " ".join(run.split())


def steps_of(flow: dict) -> list[dict]:
    return [s for job in flow["jobs"].values() for s in job.get("steps", [])]


def problems(flow: dict, text: str) -> list[str]:
    """決まりに反するところの一覧（空なら問題なし）"""
    found: list[str] = []
    # YAML 1.1 では on が真偽値の True になる
    on = flow.get("on", flow.get(True))
    if on != {"pull_request": None, "push": {"branches": ["main"]}}:
        found.append("きっかけは、絞り込みなしの pull_request と main への push だけ")
    if flow.get("permissions") != {"contents": "read"}:
        found.append("全体の権限は contents: read だけ")
    pr = "github.event_name == 'pull_request'"
    if flow.get("concurrency") != {
        # main は1回ごとに別の組にする（同じ組だと、待っている実行が次の実行に取り消される）
        "group": f"ci-${{{{ {pr} && github.ref || github.run_id }}}}",
        "cancel-in-progress": f"${{{{ {pr} }}}}",
    }:
        found.append("PR の古い実行だけを止める（main は止めない）")
    if flow.get("defaults") != {"run": {"shell": "bash"}}:
        found.append("パイプの途中の失敗も失敗にする（shell: bash）")
    body = "\n".join(re.sub(r"(^|\s)#.*", "", line) for line in text.splitlines())
    if re.search(r"\bsecrets\b|github\.token|GITHUB_TOKEN", body):
        found.append("秘密情報の設定を使わない")
    for line in text.splitlines():
        if re.match(r"\s*(- )?uses:", line) and not USES_WITH_VERSION.search(line):
            found.append(f"action はコミットの SHA と版の注記で固定する：{line.strip()}")
    for name, job in flow["jobs"].items():
        if "permissions" in job:
            found.append(f"{name}：job ごとの権限を足さない")
        if job.get("runs-on") != "ubuntu-24.04":
            found.append(f"{name}：OS を ubuntu-24.04 に固定する")
        if not 1 <= job.get("timeout-minutes", 0) <= 30:
            found.append(f"{name}：時間の上限を 30 分までで置く")
        if job.get("continue-on-error"):
            found.append(f"{name}：失敗を見のがさない")
        if "defaults" in job:
            found.append(f"{name}：シェルの決まりを job で変えない")
        runs = [plain(s["run"]) for s in job.get("steps", []) if "run" in s]
        if name not in EXPECTED:
            found.append(f"{name}：決めていない job")
        for command in EXPECTED.get(name, []):
            if runs.count(command) != 1:
                found.append(f"{name}：決めた検査がない：{command}")
        if name != GATE and "if" in job:
            found.append(f"{name}：job を条件で飛ばさない")
    gate = flow["jobs"].get(GATE, {})
    if sorted(gate.get("needs", [])) != sorted(n for n in flow["jobs"] if n != GATE):
        found.append("集計の job は、ほかの全部の job を待つ")
    results = [s.get("env") for s in gate.get("steps", [])]
    if results != [{"RESULTS": "${{ toJSON(needs) }}"}]:
        found.append("集計の job は、ほかの job の結果だけを見る")
    if gate.get("if") != "always()":
        found.append("集計の job は、ほかが落ちても必ず動く")
    for step in steps_of(flow):
        uses, label = step.get("uses"), step.get("name") or step.get("uses")
        if "run" in step and "${{" in step["run"]:
            found.append(f"{label}：式を run に埋めず、環境変数で渡す")
        if "shell" in step or re.search(r"\|\||set \+", step.get("run", "")):
            found.append(f"{label}：失敗を成功に変えない")
        if "report.py" in step.get("run", "") and step.get("if") != "always()":
            found.append(f"{label}：検査が落ちても、漏れの確かめをする")
        if step.get("continue-on-error"):
            found.append(f"{label}：失敗を見のがさない")
        if step.get("if") not in (None, "always()"):
            found.append(f"{label}：手順を条件で飛ばさない")
        if uses is None:
            continue
        if not PINNED.match(uses):
            found.append(f"{label}：action は SHA で固定する")
        args = step.get("with", {})
        if uses.startswith("actions/checkout@") and args.get("persist-credentials") is not False:
            found.append("checkout は認証の情報を残さない")
        if uses.startswith("actions/upload-artifact@"):
            if step.get("if") != "always()":
                found.append("結果のファイルは、失敗しても上げる")
            if args.get("if-no-files-found") != "error":
                found.append("結果のファイルがなければ失敗にする")
            if args.get("retention-days") != 90:
                found.append("結果のファイルは 90 日残す")
    return found


def load(path: Path) -> tuple[dict, str]:
    text = path.read_text(encoding="utf-8")
    return yaml.safe_load(text), text


def test_there_is_a_workflow() -> None:
    assert CI in WORKFLOWS


@pytest.mark.parametrize("path", WORKFLOWS, ids=lambda p: p.name)
def test_workflow_follows_the_rules(path: Path) -> None:
    assert problems(*load(path)) == []


def checkout(flow: dict) -> dict:
    return next(s for s in steps_of(flow) if s.get("uses", "").startswith("actions/checkout@"))


def upload(flow: dict) -> dict:
    return next(s for s in steps_of(flow) if s.get("uses", "").startswith("actions/upload"))


def first_job(flow: dict) -> dict:
    return next(iter(flow["jobs"].values()))


def run_step(flow: dict) -> dict:
    return next(s for s in steps_of(flow) if "run" in s)


def put(d: dict, key: object, value: object) -> None:
    d[key] = value


# 1つずつ緩めると、必ず見つかる（この検査そのものの確かめ）
LOOSEN: dict[str, Callable[[dict], None]] = {
    "全体の権限を広げる": lambda f: put(f, "permissions", {"contents": "write"}),
    "権限を書かない": lambda f: f.pop("permissions"),
    "job の権限を足す": lambda f: put(first_job(f), "permissions", "write-all"),
    "きっかけを増やす": lambda f: put(f[True], "pull_request_target", None),
    "PR を絞り込む": lambda f: put(f[True], "pull_request", {"paths": ["backend/**"]}),
    "main の push を外す": lambda f: f[True].pop("push"),
    "main の実行も止める": lambda f: put(f["concurrency"], "cancel-in-progress", True),
    "action を版の名前で呼ぶ": lambda f: put(checkout(f), "uses", "actions/checkout@v7"),
    "認証の情報を残す": lambda f: checkout(f)["with"].pop("persist-credentials"),
    "式を run に埋める": lambda f: put(run_step(f), "run", "echo ${{ github.head_ref }}"),
    "手順の失敗を見のがす": lambda f: put(run_step(f), "continue-on-error", True),
    "job の失敗を見のがす": lambda f: put(first_job(f), "continue-on-error", True),
    "パイプの途中の失敗を見のがす": lambda f: f.pop("defaults"),
    "手順を飛ばす": lambda f: put(run_step(f), "if", "false"),
    "job を飛ばす": lambda f: put(first_job(f), "if", "false"),
    "OS を固定しない": lambda f: put(first_job(f), "runs-on", "ubuntu-latest"),
    "時間の上限を外す": lambda f: first_job(f).pop("timeout-minutes"),
    "集計から1つ外す": lambda f: f["jobs"][GATE]["needs"].pop(),
    "集計が飛ばされる": lambda f: f["jobs"][GATE].pop("if"),
    "集計の job を消す": lambda f: f["jobs"].pop(GATE),
    "成功のときだけ上げる": lambda f: upload(f).pop("if"),
    "なくても失敗にしない": lambda f: upload(f)["with"].pop("if-no-files-found"),
    "main の実行を1つの組にする": lambda f: put(f["concurrency"], "group", "ci"),
    "手順のシェルを変える": lambda f: put(run_step(f), "shell", "sh"),
    "job のシェルを変える": lambda f: put(first_job(f), "defaults", {"run": {"shell": "sh"}}),
    "失敗を成功に変える": lambda f: put(run_step(f), "run", run_step(f)["run"] + " || true"),
    "パイプの失敗を見ない": lambda f: put(
        run_step(f), "run", "set +o pipefail\n" + run_step(f)["run"]
    ),
    "集計が結果を受け取らない": lambda f: f["jobs"][GATE]["steps"][0].pop("env"),
    "集計の見方を変える": lambda f: put(f["jobs"][GATE]["steps"][0], "run", 'echo "$RESULTS"'),
    "決めていない job を足す": lambda f: put(f["jobs"], "other", copy.deepcopy(first_job(f))),
    "まとめを成功のときだけにする": lambda f: next(
        s for s in steps_of(f) if "report.py" in s.get("run", "")
    ).pop("if"),
    "残す日数を減らす": lambda f: put(upload(f)["with"], "retention-days", 1),
}


@pytest.mark.parametrize("name", LOOSEN)
def test_loosening_is_found(name: str) -> None:
    flow, text = load(CI)
    loose = copy.deepcopy(flow)
    LOOSEN[name](loose)
    assert problems(loose, text) != []


@pytest.mark.parametrize(
    ("job", "index"), [(job, i) for job, commands in EXPECTED.items() for i in range(len(commands))]
)
def test_removing_or_changing_a_check_is_found(job: str, index: int) -> None:
    command = EXPECTED[job][index]
    for change in ("消す", "弱める"):
        flow, text = load(CI)
        steps = flow["jobs"][job]["steps"]
        step = next(s for s in steps if plain(s.get("run", "")) == command)
        if change == "消す":
            steps.remove(step)
        else:
            step["run"] = step["run"].rsplit(" ", 1)[0]
        assert problems(flow, text) != [], change


@pytest.mark.parametrize(
    "line",
    [
        "      - uses: actions/checkout@v7.0.1",
        "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
        "        env: { X: '${{ secrets.ANY }}' }",
        "        env: { X: '${{ toJSON(secrets) }}' }",
        "    secrets: inherit",
        "        env: { X: '${{ github.token }}' }",
    ],
)
def test_loosening_in_text_is_found(line: str) -> None:
    flow, text = load(CI)
    assert problems(flow, f"{text}\n{line}\n") != []
