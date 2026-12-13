"""CI の決めた件数を書く道具（tools/ci/counts.py）を確かめる（SC3-70）。

本物の ci.yml と ci.expected.json には書かない（写しを作って流す）。
テストの一覧：docs/test-plans/SC3-70.md
"""

import importlib.util
import io
import json
import re
import sys
from collections import Counter
from collections.abc import Callable
from pathlib import Path
from types import ModuleType

import pytest
import yaml

ROOT = Path(__file__).resolve().parents[2]
CI = ROOT / ".github" / "workflows" / "ci.yml"
EXPECTED = Path(__file__).with_name("ci.expected.json")


def load_tool() -> ModuleType:
    spec = importlib.util.spec_from_file_location("counts", ROOT / "tools" / "ci" / "counts.py")
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules["counts"] = module  # dataclass が、自分のモジュールを名前で引くため
    spec.loader.exec_module(module)
    return module


counts = load_tool()

YML = """\
jobs:
  api:
    steps:
      - run: uv run pytest --timeout 1626 # 件数と同じ数字でも、ここは変えない
      - run: >-
          python3 tools/ci/report.py test-results --min-tests ci.xml=2 --min-tests api.xml=5
          --min-tests docs.xml=1
          --require test_a=3
          --secret-env X
  api-dynamodb:
    steps:
      - run: >-
          python3 tools/ci/report.py test-results --min-tests api-dynamodb.xml=4
          --require test_a=2
  web:
    steps:
      - run: python3 tools/ci/report.py test-results --min-tests web.xml=7
  hooks:
    steps:
      - run: python3 tools/ci/report.py test-results --min-tests hooks.xml=9
"""
# 上と同じ件数
NOW = {
    "ci.xml": Counter({"test_c": 2}),
    "docs.xml": Counter({"test_d": 1}),
    "api.xml": Counter({"test_a": 3, "test_b": 2}),
    "api-dynamodb.xml": Counter({"test_a": 2, "test_b": 2}),
    "web.xml": Counter({"画面": 7}),
}


def as_json(text: str) -> str:
    return json.dumps(yaml.safe_load(text), ensure_ascii=False, indent=2) + "\n"


@pytest.fixture
def files(tmp_path: Path) -> list[Path]:
    """ci.yml と見本の写し（改行は LF）"""
    made = [tmp_path / "ci.yml", tmp_path / "ci.expected.json"]
    for path, text in zip(made, [YML, as_json(YML)], strict=True):
        path.write_bytes(text.encode())
    return made


def now(**more: Counter) -> dict[str, Counter]:
    """NOW の一部を差し替える（api_dynamodb → api-dynamodb.xml）"""
    return {**NOW, **{f"{k.replace('_', '-')}.xml": v for k, v in more.items()}}


def texts(files: list[Path]) -> list[str]:
    return [p.read_bytes().decode() for p in files]


def test_raised_count_is_written_to_both_files(files: list[Path]) -> None:
    changes, _ = counts.update(files, now(web=Counter({"画面": 8})))
    assert texts(files) == [t.replace("web.xml=7", "web.xml=8") for t in (YML, as_json(YML))]
    assert [(c.label, c.before, c.after) for c in changes] == [("web.xml", 7, 8)] * 2


def test_each_job_gets_its_own_count(files: list[Path]) -> None:
    """api だけが増えたとき、同じ名前が2か所にある --require も、api の方だけが変わる"""
    counts.update(files, now(api=Counter({"test_a": 4, "test_b": 2})))
    yml, expected = texts(files)
    assert yml == YML.replace("--min-tests api.xml=5", "--min-tests api.xml=6").replace(
        "test_a=3", "test_a=4"
    )
    assert expected == as_json(yml)


def test_files_that_disagree_are_both_fixed(files: list[Path]) -> None:
    files[1].write_bytes(as_json(YML).replace("web.xml=7", "web.xml=6").encode())
    counts.update(files, now(web=Counter({"画面": 8})))
    assert all("web.xml=8" in t for t in texts(files))


def test_same_counts_change_nothing(files: list[Path]) -> None:
    before = [p.stat().st_mtime_ns for p in files]
    changes, _ = counts.update(files, NOW)
    assert changes == []
    assert [p.stat().st_mtime_ns for p in files] == before


@pytest.mark.parametrize(
    "less",
    [
        {"web": Counter({"画面": 6})},
        # 全体の数は同じで、決めたテストだけが減る
        {"api": Counter({"test_a": 2, "test_b": 3})},
    ],
    ids=["min-tests", "require"],
)
def test_lower_count_stops_without_writing(files: list[Path], less: dict[str, Counter]) -> None:
    before = texts(files)
    # ほかの件数は増えていても、1つでも減れば書かない
    with pytest.raises(counts.Stop, match="減る"):
        counts.update(files, now(docs=Counter({"test_d": 5}), **less))
    assert texts(files) == before


def test_lower_in_only_one_file_stops_without_writing(files: list[Path]) -> None:
    """数えた数が、片方のファイルより多く、もう片方より少ない"""
    files[1].write_bytes(as_json(YML).replace("web.xml=7", "web.xml=9").encode())
    before = texts(files)
    with pytest.raises(counts.Stop, match="減る"):
        counts.update(files, now(web=Counter({"画面": 8})))
    assert texts(files) == before


def test_allow_lower_writes_the_lower_count(files: list[Path]) -> None:
    counts.update(files, now(web=Counter({"画面": 6})), allow_lower={"web.xml"})
    assert all("web.xml=6" in t for t in texts(files))


def test_allow_lower_is_only_for_the_named_count(files: list[Path]) -> None:
    """画面のテストをわざと減らすときに、ほかの決めたテストの減りまで通さない"""
    before = texts(files)
    less = now(web=Counter({"画面": 6}), api=Counter({"test_a": 2, "test_b": 3}))
    with pytest.raises(counts.Stop, match="test_a：3 → 2") as why:
        counts.update(files, less, allow_lower={"web.xml"})
    assert "web.xml" not in str(why.value)
    assert texts(files) == before


def test_allow_lower_of_a_required_test_is_for_one_job(files: list[Path]) -> None:
    """同じ名前の --require が2つの仕事にある。片方を下げてよくても、もう片方の減りは止める"""
    less = now(
        api=Counter({"test_a": 2, "test_b": 3}), api_dynamodb=Counter({"test_a": 1, "test_b": 3})
    )
    with pytest.raises(counts.Stop, match="api.xml:test_a：3 → 2") as why:
        counts.update(files, less, allow_lower={"api-dynamodb.xml:test_a"})
    assert "api-dynamodb" not in str(why.value)
    counts.update(files, less, allow_lower={"api-dynamodb.xml:test_a", "api.xml:test_a"})
    assert "--require test_a=1" in texts(files)[0]


def test_comment_may_name_the_options(files: list[Path]) -> None:
    """コメントだけの行に書き方を書いても止まらない。ほかの所にあれば、その行を出して止まる"""
    files[0].write_bytes(("# --min-tests は道具で書く\n" + YML).encode())
    assert counts.update(files, NOW)[0] == []
    files[0].write_bytes((YML + "      - run: echo --require x\n").encode())
    with pytest.raises(counts.Stop, match="echo --require x"):
        counts.update(files, NOW)


def test_other_differences_are_not_hidden(files: list[Path]) -> None:
    """ci.yml の検査を弱める変更は、道具を流しても見本との差として残る"""
    files[0].write_bytes(YML.replace("          --secret-env X\n", "").encode())
    counts.update(files, now(web=Counter({"画面": 8})))
    yml, expected = texts(files)
    assert as_json(yml) != expected


@pytest.mark.parametrize(
    "broken",
    [
        lambda t: t.replace("--min-tests web.xml=7", ""),
        lambda t: t.replace("--min-tests web.xml=7", "--min-tests web.xml=7 --min-tests web.xml=7"),
        lambda t: t.replace("hooks.xml=9", "hooks.xml=9 --min-tests web.xml=7"),
        lambda t: t.replace("--require test_a=2", "--require test_a=2 --require test_a=2"),
        # 読めない書き方の --require は、古い件数のまま残さずに止まる
        lambda t: t.replace("--require test_a=2", "--require  test_a=2"),
        lambda t: t.replace("--require test_a=2", "--require\n          test_a=2"),
    ],
    ids=[
        "ない",
        "同じコマンドに2つ",
        "別のコマンドにもある",
        "require が2つ",
        "空白が2つ",
        "途中で改行",
    ],
)
@pytest.mark.parametrize("which", [0, 1], ids=["ci.yml", "見本"])
def test_missing_or_repeated_place_stops(
    files: list[Path], which: int, broken: Callable[[str], str]
) -> None:
    files[which].write_bytes(broken(texts(files)[which]).encode())
    before = texts(files)
    with pytest.raises(counts.Stop):
        counts.update(files, now(docs=Counter({"test_d": 5})))
    assert texts(files) == before


@pytest.mark.parametrize(
    "zero",
    [{"web": Counter()}, {"api": Counter({"test_b": 5})}],
    ids=["min-tests", "require"],
)
def test_zero_tests_stops(files: list[Path], zero: dict[str, Counter]) -> None:
    """数え方を誤って 0 件になったときは、--allow-lower を付けても書かない"""
    before = texts(files)
    with pytest.raises(counts.Stop, match="0 件"):
        counts.update(files, now(**zero), allow_lower={"web.xml", "test_a"})
    assert texts(files) == before


PYTEST_LIST = """\
tests/test_x.py::test_a[x::y]
tests/test_x.py::test_a[z w]
tests/test_x.py::test_a_longer
tests/test_x.py::TestGroup::test_b

============================== warnings summary ===============================
tests/test_x.py::test_a
  somewhere.py:1: Warning: x

"""


@pytest.mark.parametrize(
    "last", ["4 tests collected in 5.18s", "4/6 tests collected (2 deselected) in 1.00s"]
)
def test_pytest_list_is_counted(last: str) -> None:
    got = counts.read_pytest(PYTEST_LIST + last + "\n")
    assert got == {"test_a": 2, "test_a_longer": 1, "test_b": 1}


@pytest.mark.parametrize("last", ["5 tests collected in 5.18s", ""])
def test_pytest_list_that_disagrees_with_its_summary_stops(last: str) -> None:
    """読み取った行の数が、pytest の言う数と違うか、言う数が読めない"""
    with pytest.raises(counts.Stop):
        counts.read_pytest(PYTEST_LIST + last + "\n")


def test_vitest_list_is_counted() -> None:
    listed = [
        {"name": "画面 > 1 件目", "file": "a.tsx"},
        {"name": "画面 > 2 件目", "file": "a.tsx"},
    ]
    assert counts.read_vitest(json.dumps(listed)).total() == 2
    # 付けないと、繰り返しのテスト（it.each）を1件と数える（298 件が 238 件になった）
    assert "--no-static-parse" in counts.SOURCES["web.xml"].listing
    # --no：入っていないときに、lockfile で固定していない版を取ってきて動かさない
    assert counts.SOURCES["web.xml"].listing[:3] == ("npx", "--no", "vitest")


def test_commands_match_the_workflow() -> None:
    """数えるコマンドが CI のコマンドと同じ。CI に絞り込み（-k など）やフォルダを足すと落ちる"""
    flow = yaml.safe_load(CI.read_text(encoding="utf-8"))
    steps = [s for job in flow["jobs"].values() for s in job["steps"] if "run" in s]
    output = re.compile(r"(--junit-xml|--outputFile\.junit|--reporter)=\S+|-v|2>&1|>|\S+\.txt")
    for name, source in counts.SOURCES.items():
        [step] = [
            s
            for s in steps
            if re.search(rf"[=/]{re.escape(name)}(\s|$)", s["run"]) and "report.py" not in s["run"]
        ]
        words = [w for w in step["run"].split() if not output.fullmatch(w)]
        assert words == list(source.runs), name
        assert step["working-directory"] == source.folder, name
        if source.runs[0] == "uv":
            assert source.listing[: len(words)] == source.runs, name
    package = json.loads((ROOT / "frontend" / "package.json").read_text(encoding="utf-8"))
    assert package["scripts"]["test"] == "vitest run"


def test_required_names_are_counted_like_the_report(files: list[Path]) -> None:
    """report.py は、その仕事の結果のファイル全部から数える。同じ名前が tests/ci にあれば足す"""
    counts.update(files, now(ci=Counter({"test_c": 1, "test_a": 1})))
    assert "--require test_a=4" in texts(files)[0]
    assert "--require test_a=2" in texts(files)[0]


def test_real_files_stay_in_the_expected_form(tmp_path: Path) -> None:
    """本物の写しに、今より1件ずつ多い数を書く。「名前=数」の形と、見本との一致が保たれる"""
    copies = [tmp_path / CI.name, tmp_path / EXPECTED.name]
    for source, copy in zip([CI, EXPECTED], copies, strict=True):
        copy.write_bytes(source.read_bytes())
    yml = texts(copies)[0]
    more = {}
    written = 0  # 変わるはずの件数の数（1つのファイルの分）
    for name in counts.SOURCES:
        [command] = [c for c in counts.COMMAND.findall(yml) if f"--min-tests {name}=" in c]
        found = re.search(rf"--min-tests {re.escape(name)}=(\d+)", command)
        assert found, name
        made = Counter()
        if name.startswith("api"):  # --require の数は、仕事ごとに違ってよい
            required = re.findall(r"--require (\w+)=(\d+)", command)
            assert required, name
            made.update({k: int(v) + 1 for k, v in required})
            written += len(required)
        made["test_rest"] = int(found[1]) + 1 - made.total()
        written += 1
        more[name] = made
    changes, left = counts.update(copies, more)
    assert len(changes) == 2 * written
    assert left == {
        "hooks.xml", "compose.xml", "infra.xml",
        "terraform.xml", "terraform-web-front.xml", "terraform-serverless.xml",
    }  # fmt: skip

    def shape(text: str) -> str:
        return re.sub(r"(--(?:min-tests|require) [\w.-]+)=\d+(?=[\s\"])", r"\1=N", text)

    after = texts(copies)
    assert [shape(t) for t in after] == [shape(p.read_bytes().decode()) for p in (CI, EXPECTED)]
    assert "=N" in shape(after[0])
    runs = re.compile(r"--(?:min-tests|require) [\w.-]+=\d+")
    assert runs.findall(after[0]) == runs.findall(after[1])


def test_names_not_counted_are_shown(files: list[Path]) -> None:
    files[0].write_bytes(YML.replace("hooks.xml=9", "hooks.xml=9 --min-tests new.xml=1").encode())
    _, left = counts.update(files, NOW)
    assert left == {"hooks.xml", "new.xml"}


def listing_of(tmp_path: Path, code: str) -> object:
    (tmp_path / "test_small.py").write_text(code, encoding="utf-8")
    words = (sys.executable, "-m", "pytest", "-p", "no:cacheprovider")
    return counts.Source(str(tmp_path), words, (*words, "--collect-only", "-q"), counts.read_pytest)


def test_real_pytest_is_listed(tmp_path: Path) -> None:
    code = (
        "import pytest\n"
        "@pytest.mark.parametrize('x', [1, 2])\n"
        "def test_a(x): raise SystemExit('流してはいけない')\n"
        "def test_b(): pass\n"
    )
    assert counts.collect(listing_of(tmp_path, code)) == {"test_a": 2, "test_b": 1}


@pytest.mark.parametrize("code", ["import no_such_module\n", "x = 1\n"], ids=["読めない", "0 件"])
def test_collection_error_stops(tmp_path: Path, code: str) -> None:
    with pytest.raises(counts.Stop, match="終了コード"):
        counts.collect(listing_of(tmp_path, code))


@pytest.mark.parametrize("out", ["", "{}", "[1]"], ids=["空", "一覧でない", "名前がない"])
def test_unreadable_list_stops_with_the_reason(tmp_path: Path, out: str) -> None:
    """Vitest は、集める途中の誤りがあっても終了コード 0 で、一覧を空にすることがある"""
    code = f"import sys; print({out!r}); print('本当の原因', file=sys.stderr)"
    words = (sys.executable, "-c", code)
    source = counts.Source(str(tmp_path), words, words, counts.read_vitest)
    with pytest.raises(counts.Stop, match="本当の原因"):
        counts.collect(source)


def test_main_tells_what_to_do_when_it_stops(
    files: list[Path], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture
) -> None:
    """止まったときは終了コード 1 で、減る名前と前後の数、--allow-lower を出す"""
    monkeypatch.setattr(counts, "FILES", files)
    monkeypatch.setattr(counts, "collect_all", lambda: now(web=Counter({"画面": 6})))
    assert counts.main([]) == 1
    shown = capsys.readouterr().out
    assert "web.xml：7 → 6" in shown
    assert "--allow-lower" in shown
    assert counts.main(["--allow-lower", "web.xml"]) == 0
    shown = capsys.readouterr().out
    assert "web.xml：7 → 6" in shown
    assert "hooks.xml" in shown


def test_reason_is_shown_on_a_japanese_console(
    files: list[Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    """日本語版 Windows の文字コード（cp932）で表せない文字がエラーにあっても、理由を出して止まる"""

    def fail() -> None:
        raise counts.Stop("理由 \u256d")

    raw = io.BytesIO()
    monkeypatch.setattr(sys, "stdout", io.TextIOWrapper(raw, encoding="cp932"))
    monkeypatch.setattr(counts, "collect_all", fail)
    assert counts.main([]) == 1
    sys.stdout.flush()
    assert "止めた：理由" in raw.getvalue().decode("cp932")
