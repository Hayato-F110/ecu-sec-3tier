"""CI の結果のまとめ（tools/ci/report.py）を確かめる（SC3-17 の A1・A2・A4・A5）"""

import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
REPORT = ROOT / "tools" / "ci" / "report.py"
SECRET = "0123456789abcdef-made-in-this-run"

PASSED = """<?xml version="1.0"?><testsuites><testsuite>
<testcase classname="tests.test_permissions" name="test_other_company_is_404[a]" time="0.1"/>
<testcase classname="tests.test_permissions" name="test_other_company_is_404[b]" time="0.1"/>
</testsuite></testsuites>"""


def run(
    tmp_path: Path,
    xml: str,
    *args: str,
    env: dict[str, str] | None = None,
    log: str = "",
):
    (tmp_path / "junit.xml").write_text(xml, encoding="utf-8")
    (tmp_path / "log.txt").write_text(log, encoding="utf-8")
    return subprocess.run(
        [sys.executable, str(REPORT), str(tmp_path), *args],
        check=False,
        capture_output=True,
        text=True,
        encoding="utf-8",
        env={"PYTHONIOENCODING": "utf-8", "PYTHONUTF8": "1", **(env or {})},
    )


def test_all_passed(tmp_path: Path) -> None:
    res = run(tmp_path, PASSED, "--min-tests", "2")
    assert res.returncode == 0, res.stdout + res.stderr
    assert "2 件" in res.stdout


def test_counts_are_written_to_the_summary(tmp_path: Path) -> None:
    summary = tmp_path / "out" / "summary.md"
    summary.parent.mkdir()
    res = run(tmp_path, PASSED, "--min-tests", "1", env={"GITHUB_STEP_SUMMARY": str(summary)})
    assert res.returncode == 0
    text = summary.read_text(encoding="utf-8")
    assert "件数 2" in text and "失敗 0" in text and "飛ばした 0" in text


@pytest.mark.parametrize("tag", ["skipped", "failure", "error"])
def test_skipped_or_failed_is_red(tmp_path: Path, tag: str) -> None:
    xml = PASSED.replace('[b]" time="0.1"/>', f'[b]" time="0.1"><{tag}/></testcase>')
    assert run(tmp_path, xml, "--min-tests", "2").returncode == 1


def test_too_few_tests_is_red(tmp_path: Path) -> None:
    assert run(tmp_path, PASSED, "--min-tests", "3").returncode == 1


def test_no_tests_is_red(tmp_path: Path) -> None:
    xml = "<testsuites><testsuite/></testsuites>"
    assert run(tmp_path, xml, "--min-tests", "1").returncode == 1


def test_missing_or_broken_file_is_red(tmp_path: Path) -> None:
    assert run(tmp_path, "<testsuites>", "--min-tests", "1").returncode != 0
    empty = tmp_path / "empty"
    empty.mkdir()
    res = subprocess.run(
        [sys.executable, str(REPORT), str(empty), "--min-tests", "1"],
        check=False,
        capture_output=True,
        # 本物のまとめ（GITHUB_STEP_SUMMARY）に書かない
        env={},
    )
    assert res.returncode != 0


@pytest.mark.parametrize(("need", "code"), [("2", 0), ("3", 1)])
def test_required_tests_are_counted(tmp_path: Path, need: str, code: int) -> None:
    """他社のデータは 404 のテスト（完了条件3）が、決めた数だけ流れたことを見る"""
    res = run(
        tmp_path,
        PASSED,
        "--min-tests",
        "1",
        "--require",
        f"test_other_company_is_404={need}",
    )
    assert res.returncode == code, res.stdout


def test_required_name_must_match_the_whole_name(tmp_path: Path) -> None:
    assert run(tmp_path, PASSED, "--min-tests", "1", "--require", "test_other=1").returncode == 1


@pytest.mark.parametrize("where", ["xml", "log"])
def test_secret_in_results_is_red_and_not_printed(tmp_path: Path, where: str) -> None:
    xml = PASSED.replace("[a]", f"[{SECRET}]") if where == "xml" else PASSED
    log = f"password={SECRET}" if where == "log" else ""
    res = run(
        tmp_path,
        xml,
        "--min-tests",
        "1",
        "--secret-env",
        "MADE_SECRET",
        env={"MADE_SECRET": SECRET},
        log=log,
    )
    assert res.returncode == 1
    assert SECRET not in res.stdout + res.stderr


@pytest.mark.parametrize("value", ["", "short"])
def test_empty_or_short_secret_is_red(tmp_path: Path, value: str) -> None:
    """値が渡っていないのに「見つからなかった」で通さない"""
    args = ("--min-tests", "1", "--secret-env", "MADE_SECRET")
    assert run(tmp_path, PASSED, *args, env={"MADE_SECRET": value}).returncode == 1


@pytest.mark.parametrize(
    "leak",
    [
        "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJlc2lnbmF0dXJl",
        "$2b$12$abcdefghijklmnopqrstuuJ9d8f7g6h5j4k3l2m1n0o9p8q7r6s5t",
        "someone@real-company.co.jp",
    ],
    # 値を名前にすると、この検査の結果のファイル自身が漏れと見なされる
    ids=["jwt", "bcrypt", "address"],
)
def test_token_hash_or_real_address_is_red(tmp_path: Path, leak: str) -> None:
    res = run(tmp_path, PASSED, "--min-tests", "1", log=f"x {leak} y")
    assert res.returncode == 1
    assert leak not in res.stdout + res.stderr


def test_dummy_addresses_are_allowed(tmp_path: Path) -> None:
    log = "a-editor@example.com new@sub.example.com x@example.invalid actions/checkout@3d3c42e5aac5"
    assert run(tmp_path, PASSED, "--min-tests", "1", log=log).returncode == 0


def test_leaked_file_is_removed_before_upload(tmp_path: Path) -> None:
    log = "someone@real-company.co.jp"
    assert run(tmp_path, PASSED, "--min-tests", "1", log=log).returncode == 1
    assert not (tmp_path / "log.txt").exists()
    assert (tmp_path / "junit.xml").exists()


def test_leak_is_checked_even_if_xml_is_broken(tmp_path: Path) -> None:
    log = "someone@real-company.co.jp"
    assert run(tmp_path, "<testsuites>", "--min-tests", "1", log=log).returncode != 0
    assert not (tmp_path / "log.txt").exists()


def test_clean_log_is_printed_after_the_scan(tmp_path: Path) -> None:
    """検査の出力は、漏れを確かめてから公開の記録（画面）に出す"""
    res = run(tmp_path, PASSED, "--min-tests", "1", log="2 passed")
    assert "2 passed" in res.stdout


def test_leaked_log_is_not_printed(tmp_path: Path) -> None:
    log = "2 passed\nsomeone@real-company.co.jp"
    assert "2 passed" not in run(tmp_path, PASSED, "--min-tests", "1", log=log).stdout


def test_log_cannot_give_commands_to_the_runner(tmp_path: Path) -> None:
    """記録の中の「::命令::」を、GitHub の命令として動かさせない"""
    out = run(tmp_path, PASSED, "--min-tests", "1", log="::add-path::/tmp/x").stdout.splitlines()
    stop = next(i for i, line in enumerate(out) if line.startswith("::stop-commands::"))
    word = out[stop].removeprefix("::stop-commands::")
    assert len(word) >= 32
    assert stop < out.index("::add-path::/tmp/x") < out.index(f"::{word}::")
