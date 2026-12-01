"""CI の結果（JUnit の XML）をまとめ、品質の記録として使えるかを確かめる（SC3-17）。

使い方：python tools/ci/report.py <結果のフォルダ> --min-tests N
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
# 見本のドメイン（RFC 2606）だけを許す
ADDRESS = re.compile(r"[\w.+-]+@((?:[\w-]+\.)+[A-Za-z]{2,})")
DUMMY = re.compile(r"(^|\.)(example\.(com|org|net)|example|invalid|test)$", re.IGNORECASE)
LEAKS = {
    "トークン（JWT）": re.compile(r"eyJ[\w-]{8,}\.eyJ[\w-]{4,}\.[\w-]{16,}"),
    "bcrypt のハッシュ": re.compile(r"\$2[aby]\$\d\d\$[./A-Za-z0-9]{40,}"),
}


def leaks_in(text: str, values: list[str]) -> list[str]:
    found = [name for name, pattern in LEAKS.items() if pattern.search(text)]
    if any(v in text for v in values):
        found.append("この実行で作った秘密の値")
    if any(not DUMMY.search(m.group(1)) for m in ADDRESS.finditer(text)):
        found.append("見本でないメールアドレス")
    return found


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("folder", type=Path)
    parser.add_argument("--min-tests", type=int, required=True)
    parser.add_argument("--require", action="append", default=[])
    parser.add_argument("--secret-env", action="append", default=[])
    args = parser.parse_args()
    problems: list[str] = []

    # 漏れの確かめが先：このあとで落ちても、漏れたファイルは成果物に残らない
    values = [os.environ.get(name, "") for name in args.secret_env]
    if any(len(v) < MIN_SECRET for v in values):
        problems.append("見張る秘密の値が渡っていない")
    for path in sorted(p for p in args.folder.rglob("*") if p.is_file()):
        text = path.read_text(encoding="utf-8", errors="replace")
        found = leaks_in(text, [v for v in values if v])
        problems += [f"{path.name} に{name}がある（上げずに消した）" for name in found]
        if found:
            path.unlink()
        elif path.suffix == ".txt":
            # 検査の出力は、漏れがないと分かってから公開の記録（画面）に出す。
            # 中の「::命令::」を GitHub に実行させないよう、その間だけ命令を止める
            word = secrets.token_hex(16)
            print(
                f"::group::{path.name}\n::stop-commands::{word}\n{text}\n::{word}::\n::endgroup::"
            )

    cases = []
    for path in sorted(args.folder.rglob("*.xml")):
        cases += list(ET.parse(path).getroot().iter("testcase"))  # noqa: S314  自分で作ったファイル
    failed = [c for c in cases if c.find("failure") is not None or c.find("error") is not None]
    skipped = [c for c in cases if c.find("skipped") is not None]
    if len(cases) < args.min_tests:
        problems.append(f"件数が足りない（{len(cases)} 件、決めた数 {args.min_tests} 件）")
    if failed:
        problems.append(f"失敗が {len(failed)} 件ある")
    if skipped:
        problems.append(f"飛ばしたテストが {len(skipped)} 件ある")
    for item in args.require:
        name, _, number = item.rpartition("=")
        done = [c for c in cases if c.get("name", "").split("[")[0] == name]
        count = len([c for c in done if c not in skipped and c not in failed])
        if count < int(number):
            problems.append(f"{name} が {count} 件しか通っていない（決めた数 {number} 件）")

    print(f"{len(cases)} 件（失敗 {len(failed)}、飛ばした {len(skipped)}）")
    for p in problems:
        print(f"落とす理由：{p}")
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with Path(summary).open("a", encoding="utf-8") as f:
            f.write(f"- 件数 {len(cases)}、失敗 {len(failed)}、飛ばした {len(skipped)}\n")
            f.writelines(f"- 落とす理由：{p}\n" for p in problems)
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
