"""GitHub Actions の設定（.github/workflows）の決まりを確かめる（SC3-17 の A3）。

流し方（リポジトリの直下で）：uv run --project backend pytest tests/ci
決まりの出典：https://docs.github.com/en/actions/reference/security/secure-use
"""

import copy
import json
import os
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
# 流れるきっかけ（ワークフローの名前 → on の中身）。新しいワークフローは、ここに書くまで落ちる
TRIGGERS = {
    "ci": {"pull_request": None, "push": {"branches": ["main"]}},
    # 脆弱性の検査。main への push では流さない（PR で同じ中身を見ている）
    "audit": {
        "pull_request": None,
        "schedule": [{"cron": "0 17 * * 6", "timezone": "Asia/Tokyo"}],
        "workflow_dispatch": None,
    },
}
# 集計の job（GATE）を置かないもの：マージの条件にしない
WITHOUT_GATE = {"audit"}
PINNED = re.compile(r"^[\w.-]+/[\w./-]+@[0-9a-f]{40}$")
# 時間の上限を 30 分より長くしてよい仕事（名前 → 分）。DynamoDB Local で全部の API のテストを
# 流すと手元で 26 分かかるため、別の仕事にして 45 分までとした
# （スプリント6のふりかえり O3、2026-12-09 オーナー承認）
LONG_JOBS = {"api-dynamodb": 45}
USES_WITH_VERSION = re.compile(r"uses:\s*\S+@[0-9a-f]{40}\s+# v\d+\.\d+\.\d+\s*$")


# 設定の全体の見本（action の SHA だけは除く）。設定を変えたら、決まり（problems）を確かめたうえで
#   UPDATE_CI_EXPECTED=1 uv run pytest ../tests/ci
# で作り直し、見本の差分もレビューする
EXPECTED = Path(__file__).with_name("ci.expected.json")
EXPECTED_OF = {"ci.yml": EXPECTED, "audit.yml": EXPECTED.with_name("audit.expected.json")}
SCANNED = "always() && steps.report.outputs.scanned == 'true'"


def normalized(flow: dict) -> dict:
    """順番も含めて比べられる形にする。action は名前だけ（SHA の更新は別の決まりで見る）"""
    copied = json.loads(json.dumps({str(k): v for k, v in flow.items()}))
    for step in steps_of(copied):
        if "uses" in step:
            step["uses"] = step["uses"].split("@")[0]
    return copied


def strings(value: object) -> list[str]:
    """YAML の中の全部の文字（見出しも）"""
    if isinstance(value, dict):
        return [s for k, v in value.items() for s in [str(k), *strings(v)]]
    if isinstance(value, list):
        return [s for v in value for s in strings(v)]
    return [str(value)]


def steps_of(flow: dict) -> list[dict]:
    return [s for job in flow["jobs"].values() for s in job.get("steps", [])]


def problems(flow: dict, text: str) -> list[str]:
    """決まりに反するところの一覧（空なら問題なし）"""
    found = problems_of_whole(flow, text)
    for name, job in flow["jobs"].items():
        found += problems_of_job(name, job)
    if flow.get("name") not in WITHOUT_GATE:
        found += problems_of_gate(flow["jobs"])
    for step in steps_of(flow):
        found += problems_of_step(step)
        if "uses" in step:
            found += problems_of_action(step)
    return found


def problems_of_whole(flow: dict, text: str) -> list[str]:
    """ワークフロー全体：きっかけ・権限・古い実行の止め方・秘密情報・action の固定"""
    found: list[str] = []
    # YAML 1.1 では on が真偽値の True になる
    on = flow.get("on", flow.get(True))
    title = flow.get("name")
    if title not in TRIGGERS or on != TRIGGERS[title]:
        found.append("きっかけは、ワークフローごとに決めたもの（TRIGGERS）だけ")
    if flow.get("permissions") != {"contents": "read"}:
        found.append("全体の権限は contents: read だけ")
    pr = "github.event_name == 'pull_request'"
    if flow.get("concurrency") != {
        # main は1回ごとに別の組にする（同じ組だと、待っている実行が次の実行に取り消される）
        "group": f"{title}-${{{{ {pr} && github.ref || github.run_id }}}}",
        "cancel-in-progress": f"${{{{ {pr} }}}}",
    }:
        found.append("PR の古い実行だけを止める（main は止めない）")
    if flow.get("defaults") != {"run": {"shell": "bash"}}:
        found.append("パイプの途中の失敗も失敗にする（shell: bash）")
    token = r"\bsecrets\b|github\.token|github\s*\[|GITHUB_TOKEN|toJSON\(\s*github\s*\)"
    if any(re.search(token, s, re.IGNORECASE) for s in strings(flow)):
        found.append("秘密情報の設定を使わない")
    for line in text.splitlines():
        if re.match(r"\s*(- )?uses:", line) and not USES_WITH_VERSION.search(line):
            found.append(f"action はコミットの SHA と版の注記で固定する：{line.strip()}")
    return found


def problems_of_job(name: str, job: dict) -> list[str]:
    """job 1つ：権限・OS・時間の上限・失敗の扱い"""
    found: list[str] = []
    if "permissions" in job:
        found.append(f"{name}：job ごとの権限を足さない")
    if job.get("runs-on") != "ubuntu-24.04":
        found.append(f"{name}：OS を ubuntu-24.04 に固定する")
    limit = LONG_JOBS.get(name, 30)
    if not 1 <= job.get("timeout-minutes", 0) <= limit:
        found.append(f"{name}：時間の上限を {limit} 分までで置く")
    if job.get("continue-on-error"):
        found.append(f"{name}：失敗を見のがさない")
    if "defaults" in job:
        found.append(f"{name}：シェルの決まりを job で変えない")
    if name != GATE and "if" in job:
        found.append(f"{name}：job を条件で飛ばさない")
    return found


def problems_of_gate(jobs: dict) -> list[str]:
    """集計の job：ほかの job が1つでも落ちたら、マージできないようにする"""
    found: list[str] = []
    gate = jobs.get(GATE, {})
    if sorted(gate.get("needs", [])) != sorted(n for n in jobs if n != GATE):
        found.append("集計の job は、ほかの全部の job を待つ")
    if gate.get("if") != "always()":
        found.append("集計の job は、ほかが落ちても必ず動く")
    return found


def problems_of_step(step: dict) -> list[str]:
    """手順1つ：失敗を見のがす書き方と、式の埋め込み"""
    found: list[str] = []
    label = step.get("name") or step.get("uses")
    if "run" in step and "${{" in step["run"]:
        found.append(f"{label}：式を run に埋めず、環境変数で渡す")
    if "shell" in step or re.search(r"\|\||set \+", step.get("run", "")):
        found.append(f"{label}：失敗を成功に変えない")
    if "report.py" in step.get("run", "") and step.get("if") != "always()":
        found.append(f"{label}：検査が落ちても、漏れの確かめをする")
    if step.get("continue-on-error"):
        found.append(f"{label}：失敗を見のがさない")
    if step.get("if") not in (None, "always()", "${{ !cancelled() }}", SCANNED):
        found.append(f"{label}：手順を条件で飛ばさない")
    return found


def problems_of_action(step: dict) -> list[str]:
    """外の action を呼ぶ手順：版の固定・認証の情報・結果のファイルの残し方"""
    found: list[str] = []
    uses, args = step["uses"], step.get("with", {})
    if not PINNED.match(uses):
        found.append(f"{step.get('name') or uses}：action は SHA で固定する")
    if uses.startswith("actions/checkout@") and args.get("persist-credentials") is not False:
        found.append("checkout は認証の情報を残さない")
    if uses.startswith("actions/upload-artifact@"):
        if step.get("if") != SCANNED:
            found.append("結果のファイルは、漏れの確かめが終わったときだけ、失敗しても上げる")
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
    "ほかの仕事の上限を 30 分より長くする": lambda f: put(first_job(f), "timeout-minutes", 31),
    "長い仕事の上限を例外より長くする": lambda f: put(
        f["jobs"]["api-dynamodb"], "timeout-minutes", 46
    ),
    "集計から1つ外す": lambda f: f["jobs"][GATE]["needs"].pop(),
    "集計が飛ばされる": lambda f: f["jobs"][GATE].pop("if"),
    "集計の job を消す": lambda f: f["jobs"].pop(GATE),
    "成功のときだけ上げる": lambda f: upload(f).pop("if"),
    "確かめの前でも上げる": lambda f: put(upload(f), "if", "always()"),
    "なくても失敗にしない": lambda f: upload(f)["with"].pop("if-no-files-found"),
    "main の実行を1つの組にする": lambda f: put(f["concurrency"], "group", "ci"),
    "手順のシェルを変える": lambda f: put(run_step(f), "shell", "sh"),
    "job のシェルを変える": lambda f: put(first_job(f), "defaults", {"run": {"shell": "sh"}}),
    "失敗を成功に変える": lambda f: put(run_step(f), "run", run_step(f)["run"] + " || true"),
    "パイプの失敗を見ない": lambda f: put(
        run_step(f), "run", "set +o pipefail\n" + run_step(f)["run"]
    ),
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


@pytest.mark.parametrize("path", WORKFLOWS, ids=lambda p: p.name)
def test_whole_workflow_is_the_expected_one(path: Path) -> None:
    """検査を消す・弱める・足す変更は、見本の差分としても必ず現れる"""
    flow, expected = normalized(load(path)[0]), EXPECTED_OF[path.name]
    if os.environ.get("UPDATE_CI_EXPECTED") == "1" and os.environ.get("CI") != "true":
        expected.write_text(
            json.dumps(flow, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n"
        )
    assert flow == json.loads(expected.read_text(encoding="utf-8"))


REQUIRED_IN_COMPOSE = re.compile(r"\$\{(\w+):\?")


def test_jobs_starting_compose_set_every_required_variable() -> None:
    """docker compose は、使わないサービスの分も含めて、ファイル全体の変数を埋める。
    `${名前:?文}` の変数が1つでもないと、db だけを起動するときも止まる。
    仕事の env か、その仕事の run で作る変数（`echo "$name=..." >> "$GITHUB_ENV"` の for の一覧）に
    すべてあることを確かめる。
    """
    required = set(REQUIRED_IN_COMPOSE.findall((ROOT / "docker-compose.yml").read_text("utf-8")))
    assert required
    flow, _ = load(CI)
    checked = 0
    for name, job in flow["jobs"].items():
        runs = " ".join(s.get("run", "") for s in job.get("steps", []))
        # `docker compose version` は設定を読まない。設定を読むコマンド（up・exec など）だけを見る
        if not re.search(r"docker compose (?!version\b)", runs):
            continue
        checked += 1
        made = set(job.get("env", {}))
        for listed in re.findall(r"for name in ([\w ]+);", runs):
            made |= set(listed.split())
        assert required <= made, f"{name}：{sorted(required - made)} がない"
    assert checked


def named_step(flow: dict, word: str) -> dict:
    return next(s for s in steps_of(flow) if word in s.get("run", ""))


def move_upload_first(f: dict) -> None:
    steps = f["jobs"]["api"]["steps"]
    steps.insert(0, steps.pop())


def drop_api(f: dict) -> None:
    f["jobs"].pop("api")
    f["jobs"][GATE]["needs"].remove("api")


TAMPER: dict[str, Callable[[dict], object]] = {
    "job をまるごと消す": drop_api,
    "job を足す": lambda f: put(f["jobs"], "other", copy.deepcopy(first_job(f))),
    "上げる手順を先頭に移す": move_upload_first,
    "上げる手順を消す": lambda f: f["jobs"]["api"]["steps"].pop(),
    "上げる場所を広げる": lambda f: put(upload(f)["with"], "path", "."),
    "job の環境変数": lambda f: put(f["jobs"]["api"]["env"], "PYTEST_ADDOPTS", "--deselect x"),
    "全体の環境変数": lambda f: put(f["env"], "BASH_ENV", "x.sh"),
    "手順の環境変数": lambda f: put(named_step(f, "api.xml"), "env", {"PYTEST_ADDOPTS": "x"}),
    "流す場所": lambda f: put(named_step(f, "ruff"), "working-directory", "frontend"),
    "結果を書き換える手順": lambda f: f["jobs"]["api"]["steps"].insert(
        -2, {"run": "sed -i s/failure// test-results/api.xml"}
    ),
    "知らない action": lambda f: first_job(f)["steps"].append({"uses": f"someone/x@{'a' * 40}"}),
    "組み合わせ": lambda f: put(first_job(f), "strategy", {"matrix": {"x": [1]}}),
    "集計の見方": lambda f: put(f["jobs"][GATE]["steps"][0], "run", 'echo "$RESULTS"'),
    "集計が結果を受け取らない": lambda f: f["jobs"][GATE]["steps"][0].pop("env"),
    "件数を下げる": lambda f: put(named_step(f, "api.xml="), "run", "python3 tools/ci/report.py x"),
}


@pytest.mark.parametrize("name", TAMPER)
def test_tampering_differs_from_the_expected(name: str) -> None:
    flow = load(CI)[0]
    TAMPER[name](flow)
    assert normalized(flow) != json.loads(EXPECTED.read_text(encoding="utf-8"))


def test_removing_any_step_differs_from_the_expected() -> None:
    expected = json.loads(EXPECTED.read_text(encoding="utf-8"))
    for job, value in load(CI)[0]["jobs"].items():
        for index in range(len(value["steps"])):
            flow = load(CI)[0]
            del flow["jobs"][job]["steps"][index]
            assert normalized(flow) != expected, (job, index)


@pytest.mark.parametrize(
    "value",
    [
        "${{ secrets.ANY }}",
        "${{ toJSON(secrets) }}",
        "v # ${{ secrets.ANY }}",
        "${{ github.token }}",
        "${{ github['token'] }}",
        "${{ toJSON(github) }}",
    ],
)
def test_reading_secrets_is_found(value: str) -> None:
    flow, text = load(CI)
    put(run_step(flow), "env", {"X": value})
    assert problems(flow, text) != []


def test_inherited_secrets_are_found() -> None:
    flow, text = load(CI)
    put(first_job(flow), "secrets", "inherit")
    assert problems(flow, text) != []


@pytest.mark.parametrize(
    "line",
    [
        "      - uses: actions/checkout@v7.0.1",
        "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
    ],
)
def test_loosening_in_text_is_found(line: str) -> None:
    flow, text = load(CI)
    assert problems(flow, f"{text}\n{line}\n") != []


def test_count_options_are_name_equals_number() -> None:
    """--min-tests・--require の値が「名前=数」の形。

    空白が抜けて次の引数とつながると、CI のまとめが毎回落ちる。見本の json も同じ誤りなら、
    見本と比べるテストでは見つからない
    """
    flow, _ = load(CI)
    runs = [s["run"] for s in steps_of(flow) if "report.py" in s.get("run", "")]
    assert runs != []
    for run in runs:
        tokens = run.split()
        for flag, value in zip(tokens, tokens[1:], strict=False):
            if flag in ("--min-tests", "--require"):
                assert re.fullmatch(r"[\w.-]+=\d+", value), f"{flag} {value}"
