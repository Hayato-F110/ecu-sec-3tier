"""Lambda に送るファイルのフォルダを作る道具（infra/serverless/build.py）。

途中で失敗したフォルダを、次に流したときに「使える」と言わないこと
（SC3-22 のレビュー2回目の指摘5）。
git・uv は呼ばず、呼ぶ所（run）を差し替える。
"""

import importlib.util
import subprocess
from pathlib import Path

import pytest

BUILD_PY = Path(__file__).resolve().parents[2] / "infra" / "serverless" / "build.py"


def load_build():
    spec = importlib.util.spec_from_file_location("lambda_build", BUILD_PY)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def fake_run(*, install_fails: bool):
    def run(*args: str) -> str:
        if args[:2] == ("git", "status"):
            return ""
        if args[:2] == ("git", "rev-parse"):
            return "abc123\n"
        if args[:2] == ("uv", "export"):
            return "mangum==0.22.0\n"
        if args[:3] == ("uv", "pip", "install"):
            if install_fails:
                raise subprocess.CalledProcessError(1, args)
            target = Path(args[args.index("--target") + 1])
            (target / "mangum").mkdir(parents=True)
            return ""
        raise AssertionError(f"思っていない呼び出し：{args}")

    return run


def test_依存を入れるのに失敗したら_そのコミットのフォルダは作らない(tmp_path, monkeypatch):
    build = load_build()
    monkeypatch.setattr(build, "BUILD", tmp_path)
    monkeypatch.setattr(build, "run", fake_run(install_fails=True))
    with pytest.raises(subprocess.CalledProcessError):
        build.main()
    assert not (tmp_path / "abc123").exists()


def test_失敗のあとに流し直すと_作り直して最後まで入る(tmp_path, monkeypatch, capsys):
    build = load_build()
    monkeypatch.setattr(build, "BUILD", tmp_path)
    monkeypatch.setattr(build, "run", fake_run(install_fails=True))
    with pytest.raises(subprocess.CalledProcessError):
        build.main()
    monkeypatch.setattr(build, "run", fake_run(install_fails=False))
    assert build.main() == 0
    out = tmp_path / "abc123"
    assert (out / "mangum").is_dir()
    assert (out / "app" / "main.py").is_file()
    assert "そのまま使えます" not in capsys.readouterr().out


def test_できあがったフォルダは_次に流したときそのまま使う(tmp_path, monkeypatch, capsys):
    build = load_build()
    monkeypatch.setattr(build, "BUILD", tmp_path)
    monkeypatch.setattr(build, "run", fake_run(install_fails=False))
    assert build.main() == 0
    capsys.readouterr()
    assert build.main() == 0
    assert "そのまま使えます" in capsys.readouterr().out
