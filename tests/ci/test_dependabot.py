"""Dependabot の設定（.github/dependabot.yml）を、Dependabot が読める書き方にする（SC3-23）。

Dependabot は YAML の別名（&名前 と *名前）を読めず、設定の全体を無効にする。
PR #137 の確かめで「YAML aliases are not supported」と出た。PyYAML は別名を読めるので、
読み込めるかだけでは見つからない。
"""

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
    ("ecosystem", "name"), [("docker", "Dockerfile"), ("docker-compose", "docker-compose.yml")]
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
    # Git に入っているファイルだけを見る（node_modules などの中のものを数えない）
    files = subprocess.run(  # noqa: S603
        ["git", "ls-files", "--", name, f"**/{name}"],  # noqa: S607
        cwd=ROOT,
        capture_output=True,
        encoding="utf-8",
        check=True,
    ).stdout.splitlines()
    folders = {"/" + Path(f).parent.as_posix().removeprefix(".") for f in files}
    assert folders
    assert sorted(watched) == sorted(folders)
