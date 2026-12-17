# API（処理の層）のコンテナ。uv の公式の手順に合わせる：
# https://docs.astral.sh/uv/guides/integration/docker/
FROM python:3.14-slim

# 土台のイメージに古いまま入っている OS の部品（shadow-utils の CVE-2026-150246、DSA-6714-1）を、
# Debian の直った版へ上げる（SC3-95）。土台が直った版で作り直されたら、この行は消してよい。
# 1行目：取得先を https にする（EC2 の出口は 443 番だけ。infra/classic/security.tf）
# --error-on=any：取れなければビルドを止める（既定では、取れなくても古い版のまま成功する）
# --only-upgrade：今ある部品を上げるだけで、新しい部品は入れない
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|' /etc/apt/sources.list.d/debian.sources \
    && apt-get update --error-on=any \
    && apt-get install --yes --no-install-recommends --only-upgrade passwd login.defs \
    && rm -rf /var/lib/apt/lists/*

# uv は版を固定して入れる（公式：「pin to a specific uv version」）
COPY --from=ghcr.io/astral-sh/uv:0.13.9 /uv /uvx /bin/

# 依存は uv で入れるので、元のイメージの pip は使わない。残すと、pip の中の部品の一覧に
# 古い setuptools（CVE-2025-47273）があり、脆弱性の検査で見つかる（SC3-69）
RUN python -m pip uninstall --yes --root-user-action=ignore pip

# 起動を速くするため事前にコンパイル／キャッシュを使うときの警告を消す／開発用の依存は入れない／
# Python は image のものを使う（uv にダウンロードさせない）
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    UV_NO_DEV=1 \
    UV_PYTHON_DOWNLOADS=0

WORKDIR /app

# 依存だけを先に入れる（コードを変えても、この層は作り直さずに済む）
RUN --mount=type=cache,target=/root/.cache/uv \
    --mount=type=bind,source=uv.lock,target=uv.lock \
    --mount=type=bind,source=pyproject.toml,target=pyproject.toml \
    uv sync --frozen --no-install-project

# コードを写し、lock と pyproject.toml が食い違っていないことを確かめて入れる
COPY . /app
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --locked

# root ではない利用者で動かす（乗っ取られても、コンテナの中でできることを減らす）
RUN useradd --system --no-create-home app
USER app

ENV PATH="/app/.venv/bin:$PATH"
EXPOSE 8000
# アプリは関数で作る（app/main.py）ので --factory
CMD ["uvicorn", "app.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "8000"]
