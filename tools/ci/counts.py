"""CI の決めた件数を、テストを流さずに数えて書く。

先に frontend/ で npm ci を流しておく（画面のテストを数えるため）。
使い方（リポジトリの直下で）：
  uv run --project backend python tools/ci/counts.py [--allow-lower 名前]…
書く所：ci.yml と ci.expected.json（見本）の、--min-tests・--require の後ろの数字だけ。
止まって書かないとき：件数が減る（わざとなら --allow-lower にその名前を書く）、0 件、
数えられない、書き先がない。
出典：https://docs.pytest.org/en/stable/example/pythoncollection.html （--collect-only）
      https://vitest.dev/guide/cli （vitest list）
"""

import argparse
import io
import json
import os
import re
import shutil
import subprocess
import sys
from collections import Counter
from collections.abc import Callable, Collection, Iterator
from dataclasses import dataclass
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FILES = [ROOT / ".github" / "workflows" / "ci.yml", ROOT / "tests" / "ci" / "ci.expected.json"]


class Stop(Exception):
    """どのファイルにも書かずに止まる理由"""


def read_pytest(text: str) -> Counter[str]:
    """`--collect-only -q` の一覧から、テストの名前（[ の前）ごとの数を数える"""
    listed = text.split("\n\n")[0].splitlines()  # 最初の空の行より後ろは、警告とまとめ
    made = Counter(line.split("[")[0].rsplit("::")[-1] for line in listed if ".py::" in line)
    said = re.search(r"^(\d+)(?:/\d+)? tests? collected", text, re.MULTILINE)
    if not said or int(said[1]) != made.total():
        raise Stop(f"数えられない：一覧は {made.total()} 件で、pytest のまとめの行と合わない")
    return made


def read_vitest(text: str) -> Counter[str]:
    """`vitest list --json` の一覧から数える"""
    listed = json.loads(text)
    if not isinstance(listed, list):
        raise TypeError("一覧ではない")
    return Counter(test["name"] for test in listed)


@dataclass(frozen=True)
class Source:
    """結果のファイル1つ分の数え方"""

    folder: str  # 流す場所（リポジトリの直下から）
    runs: tuple[
        str, ...
    ]  # CI で流すコマンド（結果の出し方を除く。ci.yml と同じかをテストで比べる）
    listing: tuple[str, ...]  # 流さずに一覧を出すコマンド
    read: Callable[[str], Counter[str]]


def pytest_source(*args: str) -> Source:
    runs = ("uv", "run", "pytest", *args)
    return Source("backend", runs, (*runs, "--collect-only", "-q"), read_pytest)


SOURCES = {
    "ci.xml": pytest_source("../tests/ci"),
    "docs.xml": pytest_source("../tests/docs"),
    "api.xml": pytest_source(),
    "api-dynamodb.xml": pytest_source("--db-backend", "dynamodb"),
    # npx の --no：入っていないときに、ネットから取ってこない（npm ci で入れてから流す）
    # --no-static-parse：付けないと、ファイルを読むだけになり、繰り返しのテストを1件と数える
    "web.xml": Source(
        "frontend",
        ("npm", "test", "--"),
        ("npx", "--no", "vitest", "list", "--no-static-parse", "--json"),
        read_vitest,
    ),
}


def collect(source: Source) -> Counter[str]:
    """一覧を出すコマンドを流して数える。失敗したら止まる"""
    command = shutil.which(source.listing[0])  # Windows の npx.cmd も見つける
    if not command:
        raise Stop(f"数えられない：{source.listing[0]} が見つからない")
    folder = str(ROOT / source.folder)
    folder = folder[:1].upper() + folder[1:]  # 小文字の c: だと Vitest が誤って落ちる
    env = {k: v for k, v in os.environ.items() if k != "PYTEST_ADDOPTS"}  # 手元の絞り込みを使わない
    res = subprocess.run(  # noqa: S603  上の表に書いたコマンドだけ
        [command, *source.listing[1:]],
        cwd=folder,
        env={**env, "PYTHONUTF8": "1"},
        check=False,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if res.returncode:
        raise Stop(
            f"数えられない：{' '.join(source.listing)}（終了コード {res.returncode}）\n"
            + (res.stdout + res.stderr)[-2000:]
        )
    try:
        return source.read(res.stdout)
    except (ValueError, TypeError, KeyError) as why:
        # Vitest は、集める途中の誤りでも終了コード 0 で、一覧を空にすることがある
        raise Stop(
            f"数えられない：{' '.join(source.listing)} の一覧を読めない\n"
            + (res.stdout + res.stderr)[-2000:]
        ) from why


def collect_all() -> dict[str, Counter[str]]:
    return {name: collect(source) for name, source in SOURCES.items()}


@dataclass(frozen=True)
class Change:
    file: str
    label: str
    before: int
    after: int


# report.py を呼ぶコマンド1つ分。ci.yml では次の行の「--」も続き、見本の json では1行
COMMAND = re.compile(r"tools/ci/report\.py[^\n]*(?:\n[ ]+--[^\n]*)*")
NUMBER = re.compile(r"(--(min-tests|require) ([\w.-]+)=)(\d+)")
FLAG = re.compile(r"--(?:min-tests|require)\b")


def numbers(command: str, counts: dict[str, Counter[str]]) -> Iterator[tuple[re.Match, int | None]]:
    """コマンドの中の件数の場所と、数えた数（この道具で数えないものは None）"""
    found = list(NUMBER.finditer(command))
    here = [m[3] for m in found if m[2] == "min-tests" and m[3] in counts]
    for m in found:
        if m[2] == "min-tests":
            yield m, counts[m[3]].total() if m[3] in counts else None
        else:
            # report.py と同じく、その仕事の結果のファイル全部から数える
            yield m, sum(counts[name][m[3]] for name in here) if here else None


def label_of(found: re.Match, command: str, counts: dict[str, Counter[str]]) -> str:
    """件数の名前。同じ名前の --require が2つの仕事にあるので、どの仕事のものかを付ける"""
    if found[2] != "require":
        return found[3]
    here = [name for name in counts if f"--min-tests {name}=" in command]
    return f"{max(here, key=lambda name: counts[name][found[3]])}:{found[3]}"


def stop_if_unread(file: str, text: str) -> None:
    """読めた所を消しても --min-tests・--require が残る行は、古い件数のまま残ってしまうので止める"""
    unread = COMMAND.sub(lambda command: NUMBER.sub("", command[0]), text).splitlines()
    for row in unread:
        if FLAG.search(row) and not row.lstrip().startswith("#"):
            raise Stop(f"{file}：件数の書き方を読めない行がある（改行・空白）：{row.strip()[:200]}")


def rewrite(
    file: str, text: str, counts: dict[str, Counter[str]]
) -> tuple[str, list[Change], set[str]]:
    """数字だけを替えた文字、変わる件数、この道具で数えない名前"""
    changes: list[Change] = []
    left: set[str] = set()
    places: Counter[str] = Counter()

    def replace(command: re.Match) -> str:
        done, end, seen = [], 0, set()
        for m, count in numbers(command[0], counts):
            if m[3] in seen:
                raise Stop(f"{file}：1つのコマンドに {m[3]} が2つある")
            seen.add(m[3])
            if count is None:
                left.add(m[3])
                continue
            if count == 0:
                raise Stop(f"{file}：{m[3]} が 0 件になる。数え方か、テストの名前を確かめる")
            if m[2] == "min-tests":
                places[m[3]] += 1
            if count != int(m[4]):
                changes.append(Change(file, label_of(m, command[0], counts), int(m[4]), count))
            done.append(command[0][end : m.start()] + m[1] + str(count))
            end = m.end()
        return "".join(done) + command[0][end:]

    new = COMMAND.sub(replace, text)
    stop_if_unread(file, text)
    for name in counts:
        if places[name] != 1:
            raise Stop(f"{file}：{name} の件数を書く所が {places[name]} か所ある（1か所のはず）")
    return new, changes, left


def update(
    files: list[Path], counts: dict[str, Counter[str]], allow_lower: Collection[str] = ()
) -> tuple[list[Change], set[str]]:
    """全部のファイルを確かめてから書く。変えた件数と、この道具で数えない名前を返す"""
    changes: list[Change] = []
    left: set[str] = set()
    ready: list[tuple[Path, str]] = []
    for path in files:
        text = path.read_bytes().decode()  # 改行の形を変えない
        new, changed, others = rewrite(path.name, text, counts)
        changes += changed
        left |= others
        if new != text:
            ready.append((path, new))
    lower = [c for c in changes if c.after < c.before and c.label not in allow_lower]
    if lower:
        raise Stop(
            "件数が減るので、書かなかった。テストを誤って消していないか確かめる。\n"
            + "\n".join(map(line, lower))
            + "\nわざと減らしたなら、その名前を --allow-lower に書く"
        )
    for path, new in ready:
        path.write_bytes(new.encode())
    return changes, left


def line(c: Change) -> str:
    return f"{c.file} {c.label}：{c.before} → {c.after}"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="CI の決めた件数を、テストを数えて書く")
    parser.add_argument(
        "--allow-lower",
        action="append",
        default=[],
        metavar="名前",
        help="わざと減らした件数の名前（止まったときに出る名前。web.xml など）",
    )
    args = parser.parse_args(argv)
    if isinstance(sys.stdout, io.TextIOWrapper):
        sys.stdout.reconfigure(errors="replace")  # cp932 で表せない文字で落ちない
    try:
        changes, left = update(FILES, collect_all(), args.allow_lower)
    except Stop as why:
        print(f"止めた：{why}")
        return 1
    print("\n".join(map(line, changes)) or "件数は今のままで合っている")
    print(f"この道具では数えない（テストを足したら手で直す）：{'、'.join(sorted(left))}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
