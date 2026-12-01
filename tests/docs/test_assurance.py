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

LINK = re.compile(r"\]\(([^)\s]+)\)")
TEST_NAME = re.compile(r"`(?:(test_\w+)\.py::)?(test_\w+)`")
# 64文字（ファイルの SHA-256）は別物なので、40文字まで
HASH = re.compile(r"`([0-9a-f]{7,40})`")
PINNED = re.compile(
    r"\| コミット \| `([0-9a-f]{40})`.*\n\| `backend` のハッシュ \| `([0-9a-f]{40})`"
)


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
    """外の URL（http）と同じ文書の中（#）は見ない"""
    return [
        target
        for target in LINK.findall(text)
        if not target.startswith(("http://", "https://", "#"))
        and not (doc.parent / target.split("#")[0]).is_file()
    ]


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
    everywhere = set().union(*known.values())
    return [
        f"{module}::{name}" if module else name
        for module, name in TEST_NAME.findall(text)
        if name not in (known.get(module, set()) if module else everywhere)
    ]


def missing_objects(text: str) -> list[str]:
    """Git にない番号（コミット・フォルダのハッシュ）"""
    return [h for h in HASH.findall(text) if not git("cat-file", "-t", h)]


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
def test_folder_hash_belongs_to_commit(doc: Path) -> None:
    """「実施」のコミットとフォルダのハッシュが、組になっている"""
    pairs = PINNED.findall(doc.read_text(encoding="utf-8"))
    assert pairs
    for commit, tree in pairs:
        assert git("rev-parse", f"{commit}:backend") == tree


# ---- 見つけられることの確かめ（この検査自身のテスト） ----


def test_detects_broken_link() -> None:
    doc = DOCS[0]
    text = "[a](no-such.md) [b](https://example.com/x) [c](#x) [d](README.md#枠)"
    assert broken_links(doc, text) == ["no-such.md"]


def test_detects_missing_test() -> None:
    known = {"test_a": {"test_one"}, "test_b": {"test_two"}}
    text = "`test_a.py::test_one` `test_b.py::test_one` `test_two` `test_three`"
    assert missing_tests(text, known) == ["test_b::test_one", "test_three"]


def test_detects_missing_commit() -> None:
    head = git("rev-parse", "HEAD")
    assert missing_objects(f"`{head}` `{head[:8]}` `{'0' * 40}`") == ["0" * 40]


def test_ignores_file_digest() -> None:
    assert missing_objects(f"`{'a' * 64}`") == []
