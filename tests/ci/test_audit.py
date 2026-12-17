"""脆弱性の検査（.github/workflows/audit.yml）を、消したり緩めたりすると落ちる（SC3-69）。

どのワークフローにも当てはまる決まり（権限・SHA の固定など）は test_workflow.py が見る。
テストの一覧：docs/test-plans/SC3-69.md
"""

import datetime
import re
import tomllib
from collections.abc import Callable
from pathlib import Path

import pytest
import yaml
from test_workflow import load, problems, put, steps_of

ROOT = Path(__file__).resolve().parents[2]
AUDIT = ROOT / ".github" / "workflows" / "audit.yml"
IGNORED = ROOT / "tools" / "ci" / "trivyignore.yaml"

# 検査のコマンド。1文字でも変えたら落ちる（重さの線・終了コード・外す一覧を緩めさせない）
IMAGE_SCAN = (
    "trivy image --scanners vuln --severity HIGH,CRITICAL --ignore-unfixed"
    " --ignorefile tools/ci/trivyignore.yaml --show-suppressed --exit-code 1 {}"
)
CHECKS = {
    "npm audit --audit-level=high": "frontend",
    "uv audit --locked": "backend",
    IMAGE_SCAN.format("audit-api"): None,
    IMAGE_SCAN.format("audit-web"): None,
}
BUILDS = ("docker build --tag audit-api backend", "docker build --tag audit-web frontend")
POSTGRES = (
    "trivy image --scanners vuln --severity HIGH,CRITICAL --ignore-unfixed"
    " --format json --output postgres.json {}"
)
CHECKSUM = re.compile(r'^echo "[0-9a-f]{64}  trivy\.tar\.gz" \| sha256sum --check --strict$')


def lines_of(flow: dict) -> list[str]:
    return [line.strip() for s in steps_of(flow) for line in s.get("run", "").splitlines()]


def postgres_in_compose() -> str:
    compose = yaml.safe_load((ROOT / "docker-compose.yml").read_text(encoding="utf-8"))
    return compose["services"]["db"]["image"]


def audit_problems(flow: dict) -> list[str]:
    """検査が足りないところの一覧（空なら問題なし）"""
    found = []
    for command, folder in CHECKS.items():
        steps = [s for s in steps_of(flow) if s.get("run", "").strip() == command]
        if len(steps) != 1:
            found.append(f"検査がないか、決めた形と違う：{command}")
        elif steps[0].get("working-directory") != folder:
            found.append(f"流す場所が違う：{command}")
        elif "env" in steps[0]:
            found.append(f"環境変数で検査を変えない：{command}")
    if "env" in flow or any("env" in job for job in flow["jobs"].values()):
        found.append("全体・job の環境変数で検査を変えない（TRIVY_・npm_config_ など）")
    lines = lines_of(flow)
    found += [f"イメージを作っていない：{b}" for b in BUILDS if b not in lines]
    if POSTGRES.format(postgres_in_compose()) not in lines:
        found.append("PostgreSQL は docker-compose.yml と同じイメージを調べる")
    # 取った Trivy は、展開する前に SHA-256 を確かめる
    checks = [i for i, line in enumerate(lines) if CHECKSUM.match(line)]
    unpacks = [i for i, line in enumerate(lines) if line.startswith("tar ")]
    if len(checks) != 1 or len(unpacks) != 1 or checks[0] > unpacks[0]:
        found.append("Trivy は、SHA-256 を確かめてから展開する")
    return found


def test_audit_has_every_check() -> None:
    assert audit_problems(load(AUDIT)[0]) == []


def step_with(flow: dict, word: str) -> dict:
    return next(s for s in steps_of(flow) if word in s.get("run", ""))


def swap(word: str, old: str, new: str) -> Callable[[dict], None]:
    def change(flow: dict) -> None:
        step = step_with(flow, word)
        assert old in step["run"]
        step["run"] = step["run"].replace(old, new)

    return change


def drop(word: str) -> Callable[[dict], None]:
    def change(flow: dict) -> None:
        step_with(flow, word)["run"] = "true"

    return change


def unpack_first(flow: dict) -> None:
    """展開の行だけを、SHA-256 の確かめより前に動かす（行の数は変えない）"""
    step = step_with(flow, "sha256sum")
    step["run"] = "\n".join(sorted(step["run"].splitlines(), key=lambda s: "tar -xzf" not in s))


WEAKEN: dict[str, Callable[[dict], object]] = {
    "画面の検査を消す": drop("npm audit"),
    "API の検査を消す": drop("uv audit"),
    "API のイメージの検査を消す": drop("--exit-code 1 audit-api"),
    "画面のイメージの検査を消す": drop("--exit-code 1 audit-web"),
    "PostgreSQL の検査を消す": drop("postgres.json"),
    "画面の線を緩める": swap("npm audit", "=high", "=critical"),
    "画面の開発用の依存を外す": swap("npm audit", "=high", "=high --omit=dev"),
    "API の開発用の依存を外す": swap("uv audit", "--locked", "--locked --no-dev"),
    "API の脆弱性を番号で外す": swap("uv audit", "--locked", "--locked --ignore X"),
    "イメージの線を緩める": swap("1 audit-api", "HIGH,CRITICAL", "CRITICAL"),
    "イメージの検査を必ず成功にする": swap("1 audit-web", "--exit-code 1", "--exit-code 0"),
    "流す場所を変える": lambda f: step_with(f, "npm audit").pop("working-directory"),
    "環境変数で線を変える": lambda f: put(f, "env", {"npm_config_omit": "dev"}),
    "手順の環境変数で線を変える": lambda f: put(
        step_with(f, "1 audit-api"), "env", {"TRIVY_SKIP_DIRS": "/app"}
    ),
    "ほかの PostgreSQL を調べる": swap("postgres.json", "postgres:18", "postgres:17"),
    "自分のイメージを作らない": drop("docker build --tag audit-api"),
    "SHA-256 を確かめない": swap("sha256sum", "sha256sum --check --strict", "cat"),
    "確かめる前に展開する": unpack_first,
}


@pytest.mark.parametrize("name", WEAKEN)
def test_weakening_is_found(name: str) -> None:
    flow = load(AUDIT)[0]
    WEAKEN[name](flow)
    assert audit_problems(flow) != []


# どのワークフローにも当てはまる決まりが、audit.yml にも効いている
LOOSEN: dict[str, Callable[[dict], object]] = {
    "週1回をやめる": lambda f: f[True].pop("schedule"),
    "PR で流さない": lambda f: f[True].pop("pull_request"),
    "手で起動できない": lambda f: f[True].pop("workflow_dispatch"),
    "権限を広げる": lambda f: put(f, "permissions", {"contents": "write"}),
    "失敗を無視する": lambda f: put(step_with(f, "npm audit"), "continue-on-error", True),
    "job の失敗を無視する": lambda f: put(f["jobs"]["images"], "continue-on-error", True),
    "時間の上限を外す": lambda f: f["jobs"]["images"].pop("timeout-minutes"),
    "ci の名前を使う": lambda f: put(f, "name", "ci"),
    "知らない名前にする": lambda f: put(f, "name", "other"),
}


@pytest.mark.parametrize("name", LOOSEN)
def test_common_rules_apply_to_audit(name: str) -> None:
    flow, text = load(AUDIT)
    LOOSEN[name](flow)
    assert problems(flow, text) != []


def ignore_problems(listed: object, today: datetime.date) -> list[str]:
    """外す一覧の誤り。番号・理由・見直す期限がそろい、期限が過ぎていないこと"""
    if not isinstance(listed, dict) or set(listed) != {"vulnerabilities"}:
        return ["vulnerabilities だけを書く"]
    found = []
    for entry in listed["vulnerabilities"] or []:
        name = entry.get("id")
        if not re.fullmatch(r"(CVE|GHSA)-[\w-]+", str(name)):
            found.append(f"{name}：番号がない")
        if not str(entry.get("statement") or "").strip():
            found.append(f"{name}：理由がない")
        until = entry.get("expired_at")
        # 時刻つき（datetime）も date の仲間なので、型そのものを見る
        if type(until) is not datetime.date:
            found.append(f"{name}：期限がない（年-月-日 で書く）")
        elif until <= today:  # Trivy は期限の日の 0 時（UTC）から外さなくなる
            found.append(f"{name}：期限が過ぎた")
        if set(entry) - {"id", "statement", "expired_at", "paths", "purls"}:
            found.append(f"{name}：知らない欄がある")
    return found


def test_ignored_vulnerabilities_have_reason_and_deadline() -> None:
    listed = yaml.safe_load(IGNORED.read_text(encoding="utf-8"))
    assert ignore_problems(listed, datetime.datetime.now(datetime.UTC).date()) == []


TODAY = datetime.date(2026, 12, 14)
GOOD = "{id: CVE-2026-1, statement: 使っていない, expired_at: 2026-12-15}"


def ignored(entry: str) -> list[str]:
    return ignore_problems(yaml.safe_load(f"vulnerabilities: [{entry}]"), TODAY)


def test_good_ignore_entry_passes() -> None:
    assert ignored(GOOD) == []


@pytest.mark.parametrize(
    ("old", "new", "reason"),
    [
        ("id: CVE-2026-1, ", "", "番号がない"),
        ("statement: 使っていない, ", "", "理由がない"),
        ("使っていない", "''", "理由がない"),
        (", expired_at: 2026-12-15", "", "期限がない"),
        ("2026-12-15", "いつか", "期限がない"),
        ("2026-12-15", "2026-12-15T00:00:00Z", "期限がない"),
        ("2026-12-15", "2026-12-14", "期限が過ぎた"),
        ("statement:", "note: x, statement:", "知らない欄がある"),
    ],
)
def test_bad_ignore_entry_is_found(old: str, new: str, reason: str) -> None:
    [problem] = ignored(GOOD.replace(old, new))
    assert reason in problem


def test_no_other_place_changes_the_checks() -> None:
    """道具が自動で読む別の設定で、検査を緩めない"""
    for name in (".trivyignore", "trivy.yaml", "uv.toml", "backend/uv.toml"):
        assert not (ROOT / name).exists(), name
    npmrc = (ROOT / "frontend" / ".npmrc").read_text(encoding="utf-8")
    assert not re.search(r"^\s*(audit|omit|production|only)", npmrc, re.MULTILINE)
    backend = tomllib.loads((ROOT / "backend" / "pyproject.toml").read_text(encoding="utf-8"))
    assert "audit" not in backend["tool"]["uv"]


def test_os_update_in_the_api_image_cannot_fail_silently() -> None:
    """OS の部品の更新が、取れないまま成功しない（SC3-95）。
    EC2 は外へ 443 番でしか出られず、apt-get update は取れなくても既定では成功で終わるため"""
    docker = (ROOT / "backend" / "Dockerfile").read_text(encoding="utf-8")
    docker = re.sub(r"^\s*#.*\n", "", docker, flags=re.MULTILINE).replace("\\\n", " ")
    updates = [line for line in docker.splitlines() if "apt-get update" in line]
    assert updates or "apt-get install" not in docker
    for line in updates:
        before, after = line.split("apt-get update", 1)
        assert "s|http://deb.debian.org|https://deb.debian.org|" in before
        assert after.split("&&")[0].split() == ["--error-on=any"]
