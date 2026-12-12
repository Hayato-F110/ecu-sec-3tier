"""Lambda に送るファイルのフォルダを作る（SC3-22 の L5）。Terraform が、このフォルダを zip にする。

流し方（リポジトリの直下で）：
    uv run --project backend python infra/serverless/build.py
できたフォルダの場所を最後に表示する。terraform plan に -var "lambda_build_dir=<その場所>" で渡す。

- 依存は uv.lock の版のまま、Lambda と同じ Linux（x86_64）・Python 3.14 用の形で入れる
  （Windows 用の形の部品は Lambda で動かない）
- フォルダはコミットごとに新しい名前で作る。前のフォルダは消さない（消すときはオーナーの確認が要る）
- コミットしていない変更があれば止める（どの版を送ったか分からなくなるため）
"""

import shutil
import subprocess
import sys
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
BACKEND = ROOT / "backend"
BUILD = ROOT / "infra" / "serverless" / "build"


def run(*args: str) -> str:
    # 呼ぶのは git と uv だけで、引数はこのファイルに書いた値（外から入る値はない）
    return subprocess.run(args, check=True, capture_output=True, text=True, cwd=ROOT).stdout  # noqa: S603


def main() -> int:
    if run("git", "status", "--porcelain", "--", "backend"):
        print("backend/ にコミットしていない変更があります。コミットしてから流してください")
        return 1
    commit = run("git", "rev-parse", "--short=12", "HEAD").strip()
    out = BUILD / commit
    if out.exists():
        print(f"{out} はもうあります（同じコミット）。そのまま使えます")
        return 0
    # 途中は別の名前のフォルダに作り、最後まで入ったときだけ本来の名前に変える
    # （途中で失敗したフォルダを、次に流したときに「使える」と言わないため。
    # 失敗したフォルダは消さずに残る。消すときはオーナーの確認が要る）
    work = BUILD / f"{commit}.building-{uuid.uuid4().hex[:8]}"
    work.mkdir(parents=True)

    # 依存の一覧（開発用の道具とこのプロジェクト自身は除く）
    requirements = BUILD / f"{commit}-requirements.txt"
    requirements.write_text(
        run(
            "uv", "export", "--project", "backend", "--frozen", "--no-dev",
            "--no-emit-project", "--no-hashes", "--format", "requirements-txt",
        ),
        encoding="utf-8",
    )  # fmt: skip
    # Lambda と同じ形で入れる（manylinux：多くの Linux で動く形。Lambda は Amazon Linux 2023）
    run(
        "uv", "pip", "install", "--target", str(work),
        "--python-platform", "x86_64-manylinux_2_28", "--python-version", "3.14",
        "--only-binary", ":all:", "-r", str(requirements),
    )  # fmt: skip
    shutil.copytree(BACKEND / "app", work / "app", ignore=shutil.ignore_patterns("__pycache__"))
    work.rename(out)
    print(out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
