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
    if flow.get("concurrency", {}).get("cancel-in-progress") != (
        "${{ github.event_name == 'pull_request' }}"
    ):
        found.append("PR の古い実行だけを止める（main は止めない）")
    if flow.get("defaults") != {"run": {"shell": "bash"}}:
        found.append("パイプの途中の失敗も失敗にする（shell: bash）")
    if "secrets." in text or "secrets[" in text:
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
        if name != GATE and "if" in job:
            found.append(f"{name}：job を条件で飛ばさない")
    gate = flow["jobs"].get(GATE, {})
    if sorted(gate.get("needs", [])) != sorted(n for n in flow["jobs"] if n != GATE):
        found.append("集計の job は、ほかの全部の job を待つ")
    if gate.get("if") != "always()":
        found.append("集計の job は、ほかが落ちても必ず動く")
    for step in steps_of(flow):
        uses, label = step.get("uses"), step.get("name") or step.get("uses")
        if "run" in step and "${{" in step["run"]:
            found.append(f"{label}：式を run に埋めず、環境変数で渡す")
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


def test_every_check_is_in_ci() -> None:
    """検査のコマンド（CLAUDE.md）が、どれも CI で流れる"""
    runs = "\n".join(s.get("run", "") for s in steps_of(load(CI)[0]))
    for command in (
        "node --test",
        "tests/hooks/",
        "tests/compose/",
        "uv run pytest",
        "uv run ruff check .",
        "uv run ruff format --check .",
        "uv run pytest ../tests/ci",
        "npm ci",
        "npm run lint",
        "npm run build",
        "npm test",
    ):
        assert command in runs, command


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
    "残す日数を減らす": lambda f: put(upload(f)["with"], "retention-days", 1),
}


@pytest.mark.parametrize("name", LOOSEN)
def test_loosening_is_found(name: str) -> None:
    flow, text = load(CI)
    loose = copy.deepcopy(flow)
    LOOSEN[name](loose)
    assert problems(loose, text) != []


@pytest.mark.parametrize(
    "line",
    [
        "      - uses: actions/checkout@v7.0.1",
        "      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1",
        "        env: { X: '${{ secrets.GITHUB_TOKEN }}' }",
    ],
)
def test_loosening_in_text_is_found(line: str) -> None:
    flow, text = load(CI)
    assert problems(flow, f"{text}\n{line}\n") != []
