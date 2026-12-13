"""Dependabot の設定（.github/dependabot.yml）を、Dependabot が読める書き方にする（SC3-23）。

Dependabot は YAML の別名（&名前 と *名前）を読めず、設定の全体を無効にする。
PR #137 の確かめで「YAML aliases are not supported」と出た。PyYAML は別名を読めるので、
読み込めるかだけでは見つからない。
"""

import re
import subprocess
from pathlib import Path

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
DEPENDABOT = ROOT / ".github" / "dependabot.yml"
WEEKLY = {"interval": "weekly", "day": "monday", "time": "09:00", "timezone": "Asia/Tokyo"}


def test_dependabot_の設定に_YAML_の別名を使わない() -> None:
    found = [
        f"{token.start_mark.line + 1}行目: {token.value}"
        for token in yaml.scan(DEPENDABOT.read_text(encoding="utf-8"))
        if isinstance(token, (yaml.AnchorToken, yaml.AliasToken))
    ]
    assert found == []


def test_dependabot_はどの依存も同じ予定で週1回見る() -> None:
    """別名をやめて写した予定が、1か所だけ食い違わないように"""
    updates = yaml.safe_load(DEPENDABOT.read_text(encoding="utf-8"))["updates"]
    assert {u["package-ecosystem"] for u in updates} == {
        "uv",
        "npm",
        "docker",
        "docker-compose",
        "terraform",
        "github-actions",
    }
    assert [u["package-ecosystem"] for u in updates if u["schedule"] != WEEKLY] == []


def test_dependabot_は_lock_file_のある全部の_Terraform_のフォルダを1つの_PR_で上げる() -> None:
    """1つでも漏れると、部品と構成でプロバイダの版がずれる（tests/infra の版の検査で赤になる）"""
    updates = yaml.safe_load(DEPENDABOT.read_text(encoding="utf-8"))["updates"]
    [terraform] = [u for u in updates if u["package-ecosystem"] == "terraform"]
    infra = ROOT / "infra"
    with_lock = {
        "/" + path.parent.relative_to(ROOT).as_posix()
        for pattern in ("*/.terraform.lock.hcl", "modules/*/.terraform.lock.hcl")
        for path in infra.glob(pattern)
    }
    assert set(terraform["directories"]) == with_lock


@pytest.mark.parametrize(
    ("ecosystem", "name"),
    [("docker", r"dockerfile|containerfile"), ("docker-compose", r"compose.*\.ya?ml$")],
)
def test_dependabot_は対象のファイルがある全部のフォルダだけを見張る(
    ecosystem: str, name: str
) -> None:
    """ファイルのないフォルダを書くと実行が失敗し（SC3-87）、フォルダが漏れると古い版のまま残る"""
    updates = yaml.safe_load(DEPENDABOT.read_text(encoding="utf-8"))["updates"]
    watched = [
        folder
        for u in updates
        if u["package-ecosystem"] == ecosystem
        for folder in u.get("directories", [u.get("directory")])
    ]
    # Git に入っているファイルだけを見る（node_modules などの中のものを数えない）。
    # Dockerfile.lambda・compose.yaml などの別名も数える（.dockerignore の類は除く）
    files = subprocess.run(
        ["git", "ls-files"],  # noqa: S607
        cwd=ROOT,
        capture_output=True,
        encoding="utf-8",
        check=True,
    ).stdout.splitlines()
    found = [Path(f) for f in files if re.search(name, Path(f).name, re.IGNORECASE)]
    folders = {
        "/" if f.parent == Path() else "/" + f.parent.as_posix()
        for f in found
        if f.suffix != ".dockerignore"
    }
    assert folders
    assert sorted(watched) == sorted(folders)


def test_dependabot_はほかの環境とそろえた版を先に上げない() -> None:
    """PostgreSQL は RDS と、Python は Lambda・CI と同じ版にそろえている。イメージだけ上がると、
    CI が試していない組み合わせで動く（PostgreSQL は、前の版のデータも読めなくなる）"""
    updates = yaml.safe_load(DEPENDABOT.read_text(encoding="utf-8"))["updates"]
    ignored = {
        (u["package-ecosystem"], rule["dependency-name"]): set(rule["update-types"])
        for u in updates
        for rule in u.get("ignore", [])
    }
    major, minor = "version-update:semver-major", "version-update:semver-minor"
    assert ignored == {
        ("docker-compose", "postgres"): {major},
        ("docker", "python"): {major, minor},
    }


def test_uv_の版は_Dockerfile_と_CI_で同じ() -> None:
    """Dependabot は FROM の行だけを読み、COPY --from の uv は見張らない。
    手で上げるときの食い違いを見る"""
    docker = (ROOT / "backend" / "Dockerfile").read_text(encoding="utf-8")
    [in_docker] = re.findall(r"^COPY --from=ghcr\.io/astral-sh/uv:(\S+) ", docker, re.MULTILINE)
    ci = yaml.safe_load((ROOT / ".github" / "workflows" / "ci.yml").read_text(encoding="utf-8"))
    in_ci = [
        step["with"]["version"]
        for job in ci["jobs"].values()
        for step in job["steps"]
        if step.get("uses", "").startswith("astral-sh/setup-uv@")
    ]
    assert in_ci
    assert set(in_ci) == {in_docker}
