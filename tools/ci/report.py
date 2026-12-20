"""CI の結果（JUnit の XML）をまとめ、品質の記録として使えるかを確かめる。

使い方：python tools/ci/report.py <結果のフォルダ> --min-tests ファイル=件数…
  [--require テストの名前=件数]…  [--secret-env 環境変数の名前]…
落とす条件：失敗・飛ばしたテストが1つでもある、件数が足りない、決めたテストが足りない、
結果とログに、秘密の値・トークン・ハッシュ・見本でないメールアドレスがある。見つけた値は表示しない。
"""

import argparse
import os
import re
import secrets
import sys
import xml.etree.ElementTree as ET  # この実行の中で作ったファイルだけを読む
from pathlib import Path

MIN_SECRET = 16
PIECE = 10  # 秘密の値の断片と見なす長さ（短すぎると、関係のない文字に当たる）
# 見本のドメイン（RFC 2606）だけを許す
ADDRESS = re.compile(r"[\w.+-]+@((?:[\w-]+\.)+[A-Za-z]{2,})")
DUMMY = re.compile(r"(^|\.)(example\.(com|org|net)|example|invalid|test)$", re.IGNORECASE)
LEAKS = {
    "トークン（JWT）": re.compile(r"eyJ[\w-]{8,}\.eyJ[\w-]{4,}\.[\w-]{16,}"),
    "bcrypt のハッシュ": re.compile(r"\$2[aby]\$\d\d\$[./A-Za-z0-9]{40,}"),
}


def redact(text: str, values: list[str]) -> tuple[str, list[str]]:
    """漏れた値だけを消した文字と、見つけた種類"""
    found = []
    for name, pattern in LEAKS.items():
        text, count = pattern.subn(f"（{name}を消した）", text)
        if count:
            found.append(name)
    for value in values:
        # pytest は長い値を「先頭...末尾」に縮めて出すので、断片も長い順に消す
        sizes = range(len(value), PIECE - 1, -1)
        pieces = [value[i : i + n] for n in sizes for i in range(len(value) - n + 1)]
        text, count = re.subn("|".join(map(re.escape, pieces)), "（秘密の値を消した）", text)
        if count:
            found.append("この実行で作った秘密の値")
    real = [m.group(0) for m in ADDRESS.finditer(text) if not DUMMY.search(m.group(1))]
    for address in real:
        text = text.replace(address, "（メールアドレスを消した）")
    if real:
        found.append("見本でないメールアドレス")
    return text, sorted(set(found))


def tell(variable: str, text: str) -> None:
    """GitHub の決まったファイル（まとめ・手順の出力）に書く。手元では何もしない"""
    target = os.environ.get(variable)
    if target:
        with Path(target).open("a", encoding="utf-8") as f:
            f.write(text)


def scan(folder: Path, values: list[str]) -> list[str]:
    """漏れた値を消し、検査の出力を公開の記録（画面）に出す"""
    problems = []
    for path in sorted(p for p in folder.rglob("*") if p.is_file()):
        text, found = redact(path.read_text(encoding="utf-8", errors="replace"), values)
        if found:
            path.write_text(text, encoding="utf-8")
            problems += [f"{path.name} に{name}がある（消した）" for name in found]
        if path.suffix == ".txt":
            # 中の「::命令::」を GitHub に実行させないよう、その間だけ命令を止める
            word = secrets.token_hex(16)
            print(f"::group::{path.name}\n::stop-commands::{word}")
            print(f"{text}\n::{word}::\n::endgroup::")
    return problems


def read_cases(folder: Path) -> tuple[dict[str, list[ET.Element]], list[str]]:
    """結果のファイルごとのテストの一覧と、読めなかったファイルの知らせ"""
    cases: dict[str, list[ET.Element]] = {}
    problems: list[str] = []
    for path in sorted(folder.rglob("*.xml")):
        try:
            root = ET.parse(path).getroot()  # noqa: S314  この実行で作ったファイルだけ
            cases[path.name] = list(root.iter("testcase"))
        except ET.ParseError:
            problems.append(f"{path.name} を読めない")
    return cases, problems


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path)
    parser.add_argument("--min-tests", action="append", required=True, metavar="ファイル=件数")
    parser.add_argument("--require", action="append", default=[], metavar="テスト=件数")
    parser.add_argument("--secret-env", action="append", default=[])
    args = parser.parse_args()
    problems: list[str] = []

    values = [os.environ.get(name, "") for name in args.secret_env]
    if any(len(v) < MIN_SECRET for v in values):
        problems.append("見張る秘密の値が渡っていない")
    problems += scan(args.folder, [v for v in values if v])
    # ここまで来たら、全部のファイルを確かめ終わっている（途中で止まれば、成果物は上げない）
    tell("GITHUB_OUTPUT", "scanned=true\n")

    cases, unreadable = read_cases(args.folder)
    problems += unreadable
    for item in args.min_tests:
        name, _, number = item.rpartition("=")
        count = len(cases.get(name, []))
        if count < int(number):
            problems.append(f"{name} の件数が足りない（{count} 件、決めた数 {number} 件）")
    all_cases = [c for part in cases.values() for c in part]
    failed = [c for c in all_cases if c.find("failure") is not None or c.find("error") is not None]
    skipped = [c for c in all_cases if c.find("skipped") is not None]
    if failed:
        problems.append(f"失敗が {len(failed)} 件ある")
    if skipped:
        problems.append(f"飛ばしたテストが {len(skipped)} 件ある")
    for item in args.require:
        name, _, number = item.rpartition("=")
        done = [c for c in all_cases if c.get("name", "").split("[")[0] == name]
        count = len([c for c in done if c not in skipped and c not in failed])
        if count < int(number):
            problems.append(f"{name} が {count} 件しか通っていない（決めた数 {number} 件）")

    print(f"{len(all_cases)} 件（失敗 {len(failed)}、飛ばした {len(skipped)}）")
    for p in problems:
        print(f"落とす理由：{p}")
    lines = [f"件数 {len(all_cases)}、失敗 {len(failed)}、飛ばした {len(skipped)}"]
    lines += [f"{name} {len(part)} 件" for name, part in cases.items()]
    lines += [f"落とす理由：{p}" for p in problems]
    tell("GITHUB_STEP_SUMMARY", "".join(f"- {line}\n" for line in lines))
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
