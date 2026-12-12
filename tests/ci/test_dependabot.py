"""Dependabot の設定（.github/dependabot.yml）を、Dependabot が読める書き方にする（SC3-23）。

Dependabot は YAML の別名（&名前 と *名前）を読めず、設定の全体を無効にする。
PR #137 の確かめで「YAML aliases are not supported」と出た。PyYAML は別名を読めるので、
読み込めるかだけでは見つからない。
"""

from pathlib import Path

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
