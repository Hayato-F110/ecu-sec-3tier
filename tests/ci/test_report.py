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
    res = run(tmp_path, PASSED, "--min-tests", "junit.xml=2")
    assert res.returncode == 0, res.stdout + res.stderr
    assert "2 件" in res.stdout


def test_counts_are_written_to_the_summary(tmp_path: Path) -> None:
    summary = tmp_path / "out" / "summary.md"
    summary.parent.mkdir()
    res = run(
        tmp_path, PASSED, "--min-tests", "junit.xml=1", env={"GITHUB_STEP_SUMMARY": str(summary)}
    )
    assert res.returncode == 0
    text = summary.read_text(encoding="utf-8")
    assert "件数 2" in text and "失敗 0" in text and "飛ばした 0" in text


@pytest.mark.parametrize("tag", ["skipped", "failure", "error"])
def test_skipped_or_failed_is_red(tmp_path: Path, tag: str) -> None:
    xml = PASSED.replace('[b]" time="0.1"/>', f'[b]" time="0.1"><{tag}/></testcase>')
    assert run(tmp_path, xml, "--min-tests", "junit.xml=2").returncode == 1


def test_too_few_tests_is_red(tmp_path: Path) -> None:
    assert run(tmp_path, PASSED, "--min-tests", "junit.xml=3").returncode == 1


def test_no_tests_is_red(tmp_path: Path) -> None:
    xml = "<testsuites><testsuite/></testsuites>"
    assert run(tmp_path, xml, "--min-tests", "junit.xml=1").returncode == 1


def test_missing_or_broken_file_is_red(tmp_path: Path) -> None:
    assert run(tmp_path, "<testsuites>", "--min-tests", "junit.xml=1").returncode != 0
    empty = tmp_path / "empty"
    empty.mkdir()
    res = subprocess.run(
        [sys.executable, str(REPORT), str(empty), "--min-tests", "junit.xml=1"],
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
        "junit.xml=1",
        "--require",
        f"test_other_company_is_404={need}",
    )
    assert res.returncode == code, res.stdout


def test_required_name_must_match_the_whole_name(tmp_path: Path) -> None:
    assert (
        run(tmp_path, PASSED, "--min-tests", "junit.xml=1", "--require", "test_other=1").returncode
        == 1
    )


@pytest.mark.parametrize("where", ["xml", "log"])
def test_secret_in_results_is_red_and_not_printed(tmp_path: Path, where: str) -> None:
    xml = PASSED.replace("[a]", f"[{SECRET}]") if where == "xml" else PASSED
    log = f"password={SECRET}" if where == "log" else ""
    res = run(
        tmp_path,
        xml,
        "--min-tests",
        "junit.xml=1",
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
    args = ("--min-tests", "junit.xml=1", "--secret-env", "MADE_SECRET")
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
    res = run(tmp_path, PASSED, "--min-tests", "junit.xml=1", log=f"x {leak} y")
    assert res.returncode == 1
    assert leak not in res.stdout + res.stderr


def test_dummy_addresses_are_allowed(tmp_path: Path) -> None:
    log = "a-editor@example.com new@sub.example.com x@example.invalid actions/checkout@3d3c42e5aac5"
    assert run(tmp_path, PASSED, "--min-tests", "junit.xml=1", log=log).returncode == 0


def test_only_the_leaked_value_is_removed(tmp_path: Path) -> None:
    """原因を調べる記録（NG の経過）は残し、漏れた値だけを消す"""
    leak = "someone@real-company.co.jp"
    res = run(tmp_path, PASSED, "--min-tests", "junit.xml=1", log=f"AssertionError {leak} end")
    assert res.returncode == 1
    text = (tmp_path / "log.txt").read_text(encoding="utf-8")
    assert leak not in text and "AssertionError" in text and "end" in text
    assert "AssertionError" in res.stdout


def test_leak_in_xml_keeps_the_counts(tmp_path: Path) -> None:
    xml = PASSED.replace("[a]", "[someone@real-company.co.jp]")
    res = run(tmp_path, xml, "--min-tests", "junit.xml=2")
    assert res.returncode == 1
    assert "someone" not in (tmp_path / "junit.xml").read_text(encoding="utf-8")
    assert "件数が足りない" not in res.stdout


def test_broken_xml_still_reports_every_reason(tmp_path: Path) -> None:
    log = "someone@real-company.co.jp"
    res = run(tmp_path, "<testsuites>", "--min-tests", "junit.xml=1", log=log)
    assert res.returncode == 1
    assert "見本でないメールアドレス" in res.stdout and "junit.xml を読めない" in res.stdout
    assert log not in (tmp_path / "log.txt").read_text(encoding="utf-8")


@pytest.mark.parametrize("xml", [PASSED, "<testsuites>"])
def test_scanned_is_told_only_after_the_scan(tmp_path: Path, xml: str) -> None:
    output = tmp_path / "out" / "output.txt"
    output.parent.mkdir()
    run(tmp_path, xml, "--min-tests", "junit.xml=1", env={"GITHUB_OUTPUT": str(output)})
    assert output.read_text(encoding="utf-8") == "scanned=true\n"


def test_scanned_is_not_told_when_the_scan_stops(tmp_path: Path) -> None:
    """漏れの確かめの途中で止まったら、上げてよいと知らせない"""
    output = tmp_path / "output.txt"
    folder = tmp_path / "in"
    folder.mkdir()
    code = (
        "import sys, pathlib, runpy\n"
        "def stop(*a, **k): raise OSError('stop')\n"
        "pathlib.Path.read_text = stop\n"
        f"sys.argv = ['report.py', {str(folder)!r}, '--min-tests', 'junit.xml=1']\n"
        f"runpy.run_path({str(REPORT)!r}, run_name='__main__')\n"
    )
    (folder / "junit.xml").write_text(PASSED, encoding="utf-8")
    res = subprocess.run(
        [sys.executable, "-c", code],
        check=False,
        capture_output=True,
        env={"PYTHONUTF8": "1", "GITHUB_OUTPUT": str(output)},
    )
    assert res.returncode != 0
    assert not output.exists()


def test_minimum_is_per_file(tmp_path: Path) -> None:
    """ほかのファイルの件数で埋め合わせない"""
    (tmp_path / "other.xml").write_text(PASSED, encoding="utf-8")
    args = ("--min-tests", "junit.xml=3", "--min-tests", "other.xml=1")
    assert run(tmp_path, PASSED, *args).returncode == 1


def test_missing_file_is_red_even_if_others_are_enough(tmp_path: Path) -> None:
    args = ("--min-tests", "junit.xml=1", "--min-tests", "none.xml=1")
    assert run(tmp_path, PASSED, *args).returncode == 1


def test_minimum_is_required(tmp_path: Path) -> None:
    assert run(tmp_path, PASSED).returncode != 0


def test_clean_log_is_printed_after_the_scan(tmp_path: Path) -> None:
    """検査の出力は、漏れを確かめてから公開の記録（画面）に出す"""
    res = run(tmp_path, PASSED, "--min-tests", "junit.xml=1", log="2 passed")
    assert "2 passed" in res.stdout


def test_log_cannot_give_commands_to_the_runner(tmp_path: Path) -> None:
    """記録の中の「::命令::」を、GitHub の命令として動かさせない"""
    out = run(
        tmp_path, PASSED, "--min-tests", "junit.xml=1", log="::add-path::/tmp/x"
    ).stdout.splitlines()
    stop = next(i for i, line in enumerate(out) if line.startswith("::stop-commands::"))
    word = out[stop].removeprefix("::stop-commands::")
    assert len(word) >= 32
    assert stop < out.index("::add-path::/tmp/x") < out.index(f"::{word}::")


@pytest.mark.parametrize(
    "shown",
    [f"'{SECRET[:12]}...{SECRET[-13:]}'", f"x{SECRET[5:15]}x", f"{SECRET[:20]}\n{SECRET[20:]}"],
    ids=["both-ends", "middle", "two-lines"],
)
def test_pieces_of_a_secret_are_removed(tmp_path: Path, shown: str) -> None:
    """pytest は長い値を「先頭...末尾」に縮めて出す（CI で実際に残った形）"""
    args = ("--min-tests", "junit.xml=1", "--secret-env", "MADE_SECRET")
    res = run(tmp_path, PASSED, *args, env={"MADE_SECRET": SECRET}, log=f"a {shown} b")
    assert res.returncode == 1
    left = (tmp_path / "log.txt").read_text(encoding="utf-8")
    assert not any(SECRET[i : i + 10] in left + res.stdout for i in range(len(SECRET) - 9))


def test_short_common_pieces_are_not_removed(tmp_path: Path) -> None:
    args = ("--min-tests", "junit.xml=1", "--secret-env", "MADE_SECRET")
    res = run(tmp_path, PASSED, *args, env={"MADE_SECRET": SECRET}, log=f"a {SECRET[:9]} b")
    assert res.returncode == 0
