"""品質保証の論証（docs/assurance/）の中の、リンク・テストの名前・コミットが本当にあることを確かめる。

文書は人が読む証拠なので、コードを直したあとに古い名前が残ると、たどれない証拠になる。
コミットを調べるので、CI では全部の履歴を取り出した job で流す（fetch-depth: 0）。
"""

import ast
import re
import subprocess
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
DOCS = sorted((ROOT / "docs" / "assurance").glob("*.md"))
TESTS = ROOT / "backend" / "tests"

LINK = re.compile(r"\]\(([^)]*)\)")
# 書いてよい形は「test_x.py::test_y」と「test_y」だけ。ほかの形（フォルダ・[場合] つきなど）は落とす
TEST_NAME = re.compile(r"(?:(test_\w+)\.py::)?(test_\w+)")
CODE = re.compile(r"`([^`\n]+)`")
# 64文字（ファイルの SHA-256）は別物なので、40文字まで
HASH = re.compile(r"`([0-9a-f]{7,40})`")
PINNED = re.compile(
    r"\| コミット \| `([0-9a-f]{40})`.*\n\| `backend` のハッシュ \| `([0-9a-f]{40})`"
)


# 数字だけの、コミットでない値：日付（8桁）と CI の実行の番号（11桁）
NOT_COMMIT = re.compile(r"[0-9]{8}|[0-9]{11}")


def git(*args: str) -> str:
    done = subprocess.run(  # noqa: S603
        ["git", *args],  # noqa: S607
        cwd=ROOT,
        capture_output=True,
        encoding="utf-8",
        check=False,
    )
    return done.stdout.strip() if done.returncode == 0 else ""


def broken_links(doc: Path, text: str) -> list[str]:
    """http の先は見ない。題名つき・<> の形は、その名前のファイルがないので落ちる"""
    return [
        target
        for target in LINK.findall(text)
        if not target.startswith(("http://", "https://")) and not link_works(doc, target)
    ]


def link_works(doc: Path, target: str) -> bool:
    """Git に入っている、リポジトリの中のファイル（# があれば、その見出しもある）"""
    if not target:
        return False
    name, _, anchor = target.partition("#")
    path = (doc.parent / name).resolve() if name else doc
    if not path.is_file():
        return False
    # リポジトリの外のファイルも、ここで落ちる
    if path != doc and not git("ls-files", "--", str(path)):
        return False
    return not anchor or anchor in anchors(path.read_text(encoding="utf-8"))


def anchors(text: str) -> set[str]:
    """GitHub の見出しの番地（小文字にし、記号を消し、空白を - にする）"""
    heads = re.findall(r"^#+ (.+)$", text, re.MULTILINE)
    return {re.sub(r"[^\w\- ]", "", h.strip().lower()).replace(" ", "-") for h in heads}


def functions() -> dict[str, set[str]]:
    """テストのファイルの名前 → その中のテストの関数の名前"""
    return {
        path.stem: {
            node.name
            for node in ast.walk(ast.parse(path.read_text(encoding="utf-8")))
            if isinstance(node, ast.FunctionDef)
        }
        for path in TESTS.glob("test_*.py")
    }


def missing_tests(text: str, known: dict[str, set[str]]) -> list[str]:
    """ないテストの名前と、読めない形で書いたテストの名前"""
    everywhere = set().union(*known.values())
    missing = []
    for code in CODE.findall(text):
        if "test_" not in code:
            continue
        found = TEST_NAME.fullmatch(code)
        if found is None:
            missing.append(code)
            continue
        module, name = found.groups()
        if name not in (known.get(module, set()) if module else everywhere):
            missing.append(code)
    return missing


def rows_without_test(text: str) -> list[str]:
    """「要求とテスト」の表の、テストの名前のない行"""
    section = text.split("\n## 要求とテスト\n")[1].split("\n## ")[0]
    rows = [line for line in section.splitlines() if line.startswith("| R")]
    if not rows:
        return ["表に行がない"]
    return [r for r in rows if not any(TEST_NAME.fullmatch(c) for c in CODE.findall(r))]


def requirements_without_test(text: str) -> list[str]:
    """「要求」の表にあって、「要求とテスト」のどの行にもない要求"""
    wanted = text.split("\n## 要求\n")[1].split("\n## ")[0]
    tested = text.split("\n## 要求とテスト\n")[1].split("\n## ")[0]
    covered = set()
    for line in tested.splitlines():
        if line.startswith("| R"):
            covered |= set(re.findall(r"R[0-9]+", line.split("|")[1]))
    return [r for r in re.findall(r"^\| (R[0-9]+) \|", wanted, re.MULTILINE) if r not in covered]


def missing_objects(text: str) -> list[str]:
    """この版の履歴にないコミット。履歴の外（マージしていないブランチ・作り直す前のコミット）も落とす。
    「実施」のフォルダのハッシュは、コミットとの組を別に確かめる"""
    trees = {tree for _, tree in PINNED.findall(text)}
    hashes = [h for h in HASH.findall(text) if not NOT_COMMIT.fullmatch(h)]
    return [h for h in hashes if h not in trees and not in_history(h)]


def in_history(commit: str) -> bool:
    done = subprocess.run(  # noqa: S603
        ["git", "merge-base", "--is-ancestor", commit, "HEAD"],  # noqa: S607
        cwd=ROOT,
        capture_output=True,
        check=False,
    )
    return done.returncode == 0


def test_there_are_documents() -> None:
    assert "README.md" in {d.name for d in DOCS}
    assert any(d.name.startswith("claim-") for d in DOCS)


def test_history_is_complete() -> None:
    """浅い取り出し（fetch-depth: 1）では、コミットの確かめが意味を持たない"""
    assert git("rev-parse", "--is-shallow-repository") == "false"


@pytest.mark.parametrize("doc", DOCS, ids=lambda d: d.name)
def test_links_exist(doc: Path) -> None:
    assert broken_links(doc, doc.read_text(encoding="utf-8")) == []


@pytest.mark.parametrize("doc", DOCS, ids=lambda d: d.name)
def test_named_tests_exist(doc: Path) -> None:
    assert missing_tests(doc.read_text(encoding="utf-8"), functions()) == []


@pytest.mark.parametrize("doc", DOCS, ids=lambda d: d.name)
def test_commits_exist(doc: Path) -> None:
    assert missing_objects(doc.read_text(encoding="utf-8")) == []


CLAIMS = [d for d in DOCS if d.name.startswith("claim-")]
SECTIONS = (
    "主張",
    "要求",
    "要求とテスト",
    "テスト自体の妥当性",
    "実施",
    "AI の見落としへの対策",
    "残るリスク",
)


@pytest.mark.parametrize("doc", CLAIMS, ids=lambda d: d.name)
def test_claim_has_every_section(doc: Path) -> None:
    text = doc.read_text(encoding="utf-8")
    assert [s for s in SECTIONS if f"\n## {s}\n" not in text] == []


@pytest.mark.parametrize("doc", CLAIMS, ids=lambda d: d.name)
def test_every_requirement_row_names_a_test(doc: Path) -> None:
    text = doc.read_text(encoding="utf-8")
    assert rows_without_test(text) == []
    assert requirements_without_test(text) == []


# 枠の説明（README.md）のほかは、どれも「実施」にコミットとハッシュの組を書く
@pytest.mark.parametrize("doc", [d for d in DOCS if d.name != "README.md"], ids=lambda d: d.name)
def test_folder_hash_belongs_to_commit(doc: Path) -> None:
    """「実施」のコミットとフォルダのハッシュが、組になっている"""
    pairs = PINNED.findall(doc.read_text(encoding="utf-8"))
    assert pairs
    for commit, tree in pairs:
        assert git("rev-parse", f"{commit}:backend") == tree


# 全部の主張の表（SC3-59）：計画書 第1章の完了条件 C1〜C6 と、守りの決まり G1〜G7
ALL_CLAIMS = ROOT / "docs" / "assurance" / "all-claims.md"
WANTED = [f"C{n}" for n in range(1, 7)] + [f"G{n}" for n in range(1, 8)]


# 消し忘れた書きかけの印
UNFINISHED = re.compile(r"を書く[）)]|TODO|未記入|あとで書く")


def claim_problems(text: str) -> list[str]:
    """ない主張・2回ある主張と、証拠がない（リンクもテストの名前もない）主張。
    証拠がなくてよいのは、証拠の欄が「なし」で、残るリスクの欄に理由があるときだけ。
    行き先のないリンクと、この文書の中へのリンク（# だけ）は証拠に数えない。
    残るリスクがないときも「なし」と書く（書き忘れと見分けるため）。
    リンク先の中身が本当に証拠かは見ない（レビューで人と別の AI が読む）"""
    rows = [
        [cell.strip() for cell in line.strip().strip("|").split("|")]
        for line in text.splitlines()
        if re.match(r"\| [CG][0-9]+ \|", line)
    ]
    names = [row[0] for row in rows]
    problems = [f"{name}：{names.count(name)} 行" for name in WANTED if names.count(name) != 1]
    problems += [f"{name}：知らない主張" for name in names if name not in WANTED]
    for row in rows:
        if len(row) != 4:
            problems.append(f"{row[0]}：欄が4つでない")
            continue
        name, _, evidence, risk = row
        if not risk:
            problems.append(f"{name}：残るリスクの欄が空")
            continue
        linked = any(target.partition("#")[0] for target in LINK.findall(evidence)) or any(
            TEST_NAME.fullmatch(c) for c in CODE.findall(evidence)
        )
        if not linked and not (evidence == "なし" and risk != "なし"):
            problems.append(f"{name}：証拠も残るリスクもない")
        if UNFINISHED.search(evidence + risk):
            problems.append(f"{name}：書きかけ")
    return problems


def test_every_claim_has_evidence_or_risk() -> None:
    assert claim_problems(ALL_CLAIMS.read_text(encoding="utf-8")) == []


# ---- 見つけられることの確かめ（この検査自身のテスト） ----


def test_detects_broken_link() -> None:
    doc = DOCS[0]
    text = "[a](no-such.md) [b](https://example.com/x) [c](#x) [d](README.md#主張の一覧)"
    assert broken_links(doc, text) == ["no-such.md", "#x"]
    assert broken_links(doc, "[a](README.md#枠) [b](../../../x.md)") == [
        "README.md#枠",
        "../../../x.md",
    ]
    text = '[a](no-such.md "題") [b](<no-such.md>)'
    assert broken_links(doc, text) == ['no-such.md "題"', "<no-such.md>"]
    assert broken_links(doc, "[a]()") == [""]


def test_detects_link_to_file_not_in_git(tmp_path: Path) -> None:
    """手元にだけあるファイル（Git に入っていない・リポジトリの外）は、GitHub では開けない"""
    untracked = ROOT / "backend" / ".venv" / "pyvenv.cfg"
    assert untracked.is_file()  # uv が作る、Git の対象外のファイル
    (tmp_path / "x.md").write_text("", encoding="utf-8")
    doc = DOCS[0]
    assert not link_works(doc, "../../backend/.venv/pyvenv.cfg")
    assert not link_works(doc, (tmp_path / "x.md").as_posix())


def test_anchor_of_github() -> None:
    assert anchors("# A b（c）\n\n## `x`・y-z\n") == {"a-bc", "xy-z"}


def test_detects_missing_test() -> None:
    known = {"test_a": {"test_one"}, "test_b": {"test_two"}}
    text = "`test_a.py::test_one` `test_b.py::test_one` `test_two` `test_three`"
    assert missing_tests(text, known) == ["test_b.py::test_one", "test_three"]


@pytest.mark.parametrize(
    "code", ["backend/tests/test_a.py::test_one", "test_a.py", "test_one[x]", "test_one "]
)
def test_detects_unreadable_test_name(code: str) -> None:
    assert missing_tests(f"`{code}`", {"test_a": {"test_one"}}) == [code]


def test_detects_row_without_test() -> None:
    head = "\n## 要求とテスト\n\n| 要求 | テスト |\n| --- | --- |\n"
    assert rows_without_test(head + "| R1 | `test_a` |\n| R2 | なし |\n") == ["| R2 | なし |"]
    assert rows_without_test(head) == ["表に行がない"]


def test_detects_requirement_without_test() -> None:
    text = "\n## 要求\n\n| R1 | a |\n| R2 | b |\n| R3 | c |\n\n## 要求とテスト\n\n"
    assert requirements_without_test(text + "| R1・R2 | `test_a` | R3 は見ない |\n") == ["R3"]


def test_detects_missing_commit() -> None:
    head = git("rev-parse", "HEAD")
    assert missing_objects(f"`{head}` `{'0' * 40}`") == ["0" * 40]


def test_detects_object_outside_history(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Git の置き場にあっても、この版の履歴のコミットでなければ落とす"""
    # 作るコミットは使い捨ての置き場に書く（手元のリポジトリを増やさない）
    real = ROOT / git("rev-parse", "--git-path", "objects")
    monkeypatch.setenv("GIT_OBJECT_DIRECTORY", str(tmp_path))
    monkeypatch.setenv("GIT_ALTERNATE_OBJECT_DIRECTORIES", str(real))
    tree = git("rev-parse", "HEAD:backend")
    # どのブランチにもないコミット（名前は CI のサーバーにないので、ここで渡す）
    who = ["-c", "user.name=test", "-c", "user.email=test@example.com"]
    alone = git(*who, "commit-tree", tree, "-m", "x")
    assert git("cat-file", "-t", alone) == "commit"
    assert missing_objects(f"`{tree}` `{alone}`") == [tree, alone]


def test_ignores_run_number_and_date() -> None:
    assert missing_objects("`46608656086` `20261201`") == []
    assert missing_objects("`1234567`") == ["1234567"]


def test_ignores_file_digest() -> None:
    assert missing_objects(f"`{'a' * 64}`") == []


def test_detects_claim_without_evidence() -> None:
    good = [f"| {name} | 主張 | `test_a` | なし |" for name in WANTED]
    assert claim_problems("\n".join(good)) == []
    assert claim_problems("\n".join(good[1:])) == ["C1：0 行"]
    assert claim_problems("\n".join([*good, good[0]])) == ["C1：2 行"]
    assert claim_problems("\n".join([*good, "| G8 | 主張 | `test_a` | なし |"])) == [
        "G8：知らない主張"
    ]
    for row, problem in (
        ("| C1 | 主張 | 確かめた | なし |", "C1：証拠も残るリスクもない"),
        ("| C1 | 主張 | なし | なし |", "C1：証拠も残るリスクもない"),
        ("| C1 | 主張 | [記録]() | なし |", "C1：証拠も残るリスクもない"),
        ("| C1 | 主張 | [記録](#実施) | なし |", "C1：証拠も残るリスクもない"),
        ("| C1 | 主張 | なし |  |", "C1：残るリスクの欄が空"),
        ("| C1 | 主張 | `test_a` |  |", "C1：残るリスクの欄が空"),
        ("| C1 | 主張 | [a](b.md)（値を書く） | なし |", "C1：書きかけ"),
        ("| C1 | 主張 | [a](b.md)（値を書く) | なし |", "C1：書きかけ"),
        ("| C1 | 主張 | `test_a` | TODO |", "C1：書きかけ"),
        ("| C1 | 主張 | `test_a` | 未記入 |", "C1：書きかけ"),
        ("| C1 | 主張 | `test_a` | あとで書く |", "C1：書きかけ"),
        ("| C1 | 主張 | `test_a` |", "C1：欄が4つでない"),
    ):
        assert claim_problems("\n".join([row, *good[1:]])) == [problem]
    no_evidence = "| C1 | 主張 | なし | 確かめられない理由 |"
    assert claim_problems("\n".join([no_evidence, *good[1:]])) == []
