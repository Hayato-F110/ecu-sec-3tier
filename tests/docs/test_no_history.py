"""コードと設定の説明に、作業の経緯（課題番号・日程の日・別のプロジェクトの名前）が戻っていないかを確かめる。

経緯は Git の履歴と docs/test-plans/ で追える。コードに残すと、ほかのプロジェクトへ写したときに
指す先がなく、読む人が迷う（docs/refactoring-2026-12-17.md の観点2）。
残してよいものは ALLOWED に、ファイルと文字ごとに理由を付けて書く。
テスト（題名の番号を前の CI の記録と比べるため）と、DB の変更履歴（適用した順の記録）は見ない。
"""

import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]

# 見る場所（テストのフォルダとテストのファイルは、下の SKIP で外す）
PLACES = [
    "backend/app",
    "backend/Dockerfile",
    "backend/pyproject.toml",
    "frontend/src",
    "frontend/Dockerfile",
    "frontend/nginx.conf",
    "infra",
    "tools",
    ".claude/hooks",
    ".claude/skills",
    ".claude/agents",
    ".github",
    "docker-compose.yml",
]
SKIP = re.compile(
    r"(^|/)(tests?|fixtures)/|\.test\.|(^|/)test_[^/]*\.py$|\.lock(\.hcl)?$|lock\.json$"
)

# 経緯の形：課題番号（SC3-12・SC3-17b）、日程の日（Day 13）、前に使った別のプロジェクトの名前
HISTORY = re.compile(r"SC3-[0-9]+[a-z]?|Day ?[0-9]+|nori")

# 残してよいもの：ファイル → 文字 → 理由
ALLOWED = {
    ".claude/hooks/answer-first.mjs": {"SC3-83": "設計案へのリンク（見分ける言葉の一覧の理由）"},
    ".claude/hooks/guard-aws-cost.mjs": {"SC3-79": "設計案と残るリスクへのリンク"},
    ".claude/hooks/guard-done-evidence.mjs": {"SC3-12": "課題キーの形の例"},
    ".claude/hooks/no-idle-stop.mjs": {
        "SC3-15": "課題キーの並びの例",
        "SC3-16": "課題キーの並びの例",
    },
    ".claude/hooks/protect-secrets.mjs": {"SC3-19": "作業場所のフォルダ名の例"},
    ".claude/hooks/review-before-pr.mjs": {
        "SC3-17": "似た名前のフォルダの例",
        "SC3-17b": "似た名前のフォルダの例",
    },
    ".claude/skills/story/SKILL.md": {
        "SC3-7": "課題キーの書き方の例",
        "SC3-19": "作業場所のフォルダ名の例",
    },
    ".claude/skills/aws-session/SKILL.md": {"Day 12": "AWS を使う日の日程（docs/schedule.md）"},
    ".claude/skills/start-day/SKILL.md": {"Day 12": "AWS を使う日の日程（docs/schedule.md）"},
    ".claude/skills/end-day/SKILL.md": {"Day 3": "スプリントの最終日の日程（docs/schedule.md）"},
    ".claude/skills/retro/SKILL.md": {"Day 3": "スプリントの最終日の日程（docs/schedule.md）"},
    ".github/dependabot.yml": {"SC3-89": "PR の題名の先頭に付ける課題キー（設定の値）"},
    "backend/app/api/users.py": {"SC3-36": "受け入れた残るリスクの記録へのリンク"},
    "backend/app/login_limit.py": {"SC3-36": "受け入れた残るリスクの記録へのリンク"},
    "infra/classic/security.tf": {
        "Day 13": "セキュリティグループの description（変えると AWS 上で作り直しになる）"
    },
}


def tracked_files() -> list[str]:
    done = subprocess.run(  # noqa: S603
        ["git", "ls-files", "-z", "--", *PLACES],  # noqa: S607
        cwd=ROOT,
        capture_output=True,
        check=True,
    )
    names = done.stdout.decode("utf-8").split("\0")
    return [n for n in names if n and not SKIP.search(n)]


def found() -> dict[str, set[str]]:
    """ファイル → 見つけた経緯の文字"""
    out: dict[str, set[str]] = {}
    for name in tracked_files():
        path = ROOT / name
        if not path.is_file():
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue  # 画像などの、文字でないファイル
        hits = set(HISTORY.findall(text))
        if hits:
            out[name] = hits
    return out


def test_no_history_outside_allowed() -> None:
    extra = {
        name: sorted(hits - set(ALLOWED.get(name, {})))
        for name, hits in found().items()
        if hits - set(ALLOWED.get(name, {}))
    }
    assert extra == {}, (
        "コードと設定の説明に、経緯（課題番号・日程の日・別のプロジェクトの名前）がある。"
        "理由だけの文に直すか、残す理由を ALLOWED に書く"
    )


def test_allowed_entries_are_still_used() -> None:
    """使われなくなった許可を残さない（あとで同じ文字を書いたとき、黙って通さないため）"""
    hits = found()
    unused = [
        f"{name}: {text}"
        for name, texts in ALLOWED.items()
        for text in texts
        if text not in hits.get(name, set())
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
    assert HISTORY.findall("SC3 の課題・Day の数・day 1") == []


def test_skip_keeps_app_code() -> None:
    """外すのはテストと lock file だけ（アプリのコードを外していない）"""
    assert SKIP.search("backend/tests/test_api_users.py")
    assert SKIP.search("frontend/src/App.test.tsx")
    assert SKIP.search("frontend/src/fixtures/ecus.json")
    assert SKIP.search("infra/classic/tests/network.tftest.hcl")
    assert SKIP.search("infra/classic/.terraform.lock.hcl")
    for name in [
        "backend/app/api/users.py",
        "frontend/src/App.tsx",
        "infra/classic/security.tf",
        ".claude/hooks/guard-commit.mjs",
        ".github/workflows/ci.yml",
        "tools/ci/report.py",
    ]:
        assert not SKIP.search(name), name
