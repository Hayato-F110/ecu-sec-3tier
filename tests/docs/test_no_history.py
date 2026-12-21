"""コードと設定の説明に、作業の経緯（課題番号・日程の日・別のプロジェクトの名前）が戻っていないかを確かめる。

経緯は Git の履歴と docs/test-plans/ で追える。コードに残すと、ほかのプロジェクトへ写したときに
指す先がなく、読む人が迷う（docs/refactoring-2026-12-17.md の観点2）。
Git が持つファイルを全部見て、文書・テスト・DB の変更履歴・データだけを外す。
テストは、題名の番号を前の CI の記録と比べるため。DB の変更履歴は、適用した順の記録のため。
残してよいものは ALLOWED に、ファイルと「その行の書き方」ごとに理由を付けて書く
（文字だけで許すと、同じファイルに同じ番号の経緯を新しく書いても通ってしまうため）。
"""

import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

SKIP = re.compile(
    r"^docs/|^[^/]+\.md$"  # 文書（経緯を書く場所）
    r"|(^|/)(tests?|fixtures)/|\.test\.|(^|/)test_[^/]*\.py$"  # テスト
    r"|(^|/)alembic/versions/"  # DB の変更履歴
    r"|^backend/app/data/"  # よく使われるパスワードの一覧（外から取った言葉の並び）
    r"|\.lock$|\.lock\.hcl$|-lock\.json$"  # lock file
    r"|\.(png|jpe?g|gif|webp|ico|pptx|pdf|docx)$"  # 文字でないファイル
)

# 経緯の形：課題番号（SC3-12・SC3-17b）、日程の日（Day 13）、前に使った別のプロジェクトの名前
# （名前は、英単語の中の同じ並び（ignoring など）で止めないよう、前後に英字がないときだけ）
HISTORY = re.compile(r"SC3-[0-9]+[a-z]?|Day ?[0-9]+|(?<![A-Za-z])nori(?![A-Za-z])")

# 残してよいもの：ファイル → [(その行の書き方, 理由)]。見つけた文字が、書き方の中にあるときだけ許す
ALLOWED: dict[str, list[tuple[str, str]]] = {
    ".claude/hooks/answer-first.mjs": [
        (r"docs/test-plans/SC3-83\.md", "設計案へのリンク（見分ける言葉の一覧の理由）")
    ],
    ".claude/hooks/guard-aws-cost.mjs": [
        (r"docs/test-plans/SC3-79\.md", "設計案と残るリスクへのリンク")
    ],
    ".claude/hooks/guard-done-evidence.mjs": [
        (r"「SC3-12」の形", "課題キーの形の例"),
        (r"/browse/SC3-12", "課題の URL の形の例"),
    ],
    ".claude/hooks/no-idle-stop.mjs": [
        (r"「SC3-15：答え待ち、SC3-16 のあと」", "課題キーの並びの例"),
        (r"の SC3-16 のように", "課題キーの並びの例"),
    ],
    ".claude/hooks/protect-secrets.mjs": [(r"\.\./SC3-19", "作業場所のフォルダ名の例")],
    ".claude/hooks/review-before-pr.mjs": [(r"（SC3-17 と SC3-17b）", "似た名前のフォルダの例")],
    ".claude/skills/story/SKILL.md": [
        (r"例: SC3-7", "課題キーの書き方の例"),
        (r"例：`SC3-19`", "作業場所のフォルダ名の例"),
    ],
    ".claude/skills/aws-session/SKILL.md": [
        (r"Day 12〜17", "AWS を使う日の日程（docs/schedule.md）")
    ],
    ".claude/skills/start-day/SKILL.md": [
        (r"Day 12〜17", "AWS を使う日の日程（docs/schedule.md）")
    ],
    ".claude/skills/end-day/SKILL.md": [
        (r"Day 3・6・9・12・15・18", "スプリントの最終日の日程（docs/schedule.md）")
    ],
    ".claude/skills/retro/SKILL.md": [
        (r"Day 3・6・9・12・15・18", "スプリントの最終日の日程（docs/schedule.md）")
    ],
    ".github/dependabot.yml": [
        (r'prefix: "SC3-89"', "PR の題名の先頭に付ける課題キー（設定の値）")
    ],
    "backend/app/api/users.py": [
        (r"docs/test-plans/SC3-36\.md", "受け入れた残るリスクの記録へのリンク")
    ],
    "backend/app/login_limit.py": [
        (r"docs/test-plans/SC3-36\.md", "受け入れた残るリスクの記録へのリンク")
    ],
    "infra/classic/security.tf": [
        (
            r'description = "API on EC2 \(Day 13\)"',
            "セキュリティグループの description（変えると AWS 上で作り直しになる）",
        )
    ],
}


def tracked_files() -> list[str]:
    done = subprocess.run(
        ["git", "ls-files", "-z"],  # noqa: S607
        cwd=ROOT,
        capture_output=True,
        check=True,
    )
    names = done.stdout.decode("utf-8").split("\0")
    return [n for n in names if n and not SKIP.search(n)]


def allowing_rule(name: str, line: str, start: int, end: int) -> str | None:
    """見つけた文字（line[start:end]）を許す書き方。なければ None"""
    for pattern, _reason in ALLOWED.get(name, []):
        for m in re.finditer(pattern, line):
            if m.start() <= start and end <= m.end():
                return pattern
    return None


def scan() -> tuple[list[str], set[tuple[str, str]]]:
    """（許されない経緯の一覧, 使われた許可の組）"""
    bad: list[str] = []
    used: set[tuple[str, str]] = set()
    for name in tracked_files():
        path = ROOT / name
        if not path.is_file():
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue  # 文字でないファイル
        for number, line in enumerate(text.splitlines(), start=1):
            for m in HISTORY.finditer(line):
                rule = allowing_rule(name, line, m.start(), m.end())
                if rule is None:
                    bad.append(f"{name}:{number}: {m.group()}")
                else:
                    used.add((name, rule))
    return bad, used


def test_no_history_outside_allowed() -> None:
    bad, _used = scan()
    assert bad == [], (
        "コードと設定の説明に、経緯（課題番号・日程の日・別のプロジェクトの名前）がある。"
        "理由だけの文に直すか、残す理由を ALLOWED に書く"
    )


def test_allowed_entries_are_still_used() -> None:
    """使われなくなった許可を残さない（あとで同じ書き方をしたとき、黙って通さないため）"""
    _bad, used = scan()
    unused = [
        f"{name}: {pattern}"
        for name, rules in ALLOWED.items()
        for pattern, _reason in rules
        if (name, pattern) not in used
    ]
    assert unused == []


def test_history_pattern_catches_each_form() -> None:
    """経緯の形を1つずつ見分ける（形の正規表現を緩めたら落ちる）"""
    samples = {
        "SC3-36 のレビューで決めた": "SC3-36",
        "SC3-17b の作業場所": "SC3-17b",
        "Day 13 から": "Day 13",
        "Day5 以降": "Day5",
        "参考：nori-adventure の手順": "nori",
    }
    for text, expected in samples.items():
        assert HISTORY.findall(text) == [expected], text
    assert HISTORY.findall("SC3 の課題・Day の数・day 1・ignoring case・minority・honoring") == []


def test_allowed_only_inside_the_written_form() -> None:
    """許した書き方の外にある同じ番号は、同じファイル・同じ行でも許さない"""
    name = "backend/app/api/users.py"
    link = "受け入れた残るリスク。docs/test-plans/SC3-36.md"
    at = link.index("SC3-36")
    assert allowing_rule(name, link, at, at + len("SC3-36")) is not None
    history = "# SC3-36 のレビューで決めた"
    at = history.index("SC3-36")
    assert allowing_rule(name, history, at, at + len("SC3-36")) is None
    both = "SC3-36 で決めた（docs/test-plans/SC3-36.md）"
    assert allowing_rule(name, both, 0, len("SC3-36")) is None
    # ほかのファイルには、同じ書き方でも許さない
    at = link.index("SC3-36")
    assert allowing_rule("backend/app/main.py", link, at, at + len("SC3-36")) is None


def test_skip_keeps_code_and_config() -> None:
    """外すのは文書・テスト・DB の変更履歴・データ・lock file だけ（コードと設定を外していない）"""
    for name in [
        "docs/handoff.md",
        "README.md",
        "backend/tests/test_api_users.py",
        "frontend/src/App.test.tsx",
        "frontend/src/fixtures/ecus.json",
        "infra/classic/tests/network.tftest.hcl",
        "infra/classic/.terraform.lock.hcl",
        "backend/uv.lock",
        "frontend/package-lock.json",
        "backend/alembic/versions/0001_initial.py",
        "backend/app/data/common-passwords.txt",
    ]:
        assert SKIP.search(name), name
    for name in [
        "backend/app/api/users.py",
        "backend/app/unlock_login.py",
        "backend/alembic/env.py",
        "backend/tools/make_common_passwords.py",
        "frontend/src/App.tsx",
        "frontend/vite.config.ts",
        "frontend/package.json",
        "env.example",
        "infra/classic/security.tf",
        ".claude/hooks/guard-commit.mjs",
        ".claude/settings.json",
        ".claude/skills/story/SKILL.md",
        ".github/workflows/ci.yml",
        "tools/ci/report.py",
    ]:
        assert not SKIP.search(name), name
