"""パスワードのポリシー（2026-11-25 にオーナーが決めた。SC3-16）。

基準は NIST SP 800-63B-4 の 3.1.1.2（https://pages.nist.gov/800-63-4/sp800-63b.html）：
- 15文字以上。文字の種類の決まりや、定期的な変更は求めない
- よく使われる値・サービスの名前・メールアドレスなどと、全体で照合する（一部に含むだけなら通す）
- 断るときは理由を示す。切り詰めない。長さは NFC にしたあとの文字の数で数える
上限は bcrypt の 72バイト（日本語だけだと 24文字まで。64文字以上を許す推奨には届かない）。
"""

import hashlib
from functools import cache
from pathlib import Path

from app.schemas import has_visible
from app.security import MAX_PASSWORD_BYTES, normalize

# 設定で変えられるようにしない（画面の「15文字以上」の文とずれるため）
MIN_CHARS = 15
# よく使われるパスワードの、ハッシュの先頭だけの一覧（作り方と許諾は data/README.md）
COMMON_FILE = Path(__file__).parent / "data" / "common_passwords.sha256"
DIGEST_CHARS = 16
# NFC にする前の上限（ログインの欄と同じ）。NFC で 72バイトに収まる値が、これを超えることはない
MAX_INPUT_CHARS = 1024
SERVICE_NAMES = (
    "ECU セキュリティ対策状況の管理システム",
    "ECUセキュリティ対策状況の管理システム",
    "ECUセキュリティ対策管理システム",
    "ECU security status management",
)
GUESSABLE = "推測されやすいパスワードです（よく使われる値、サービスやあなたの名前と同じ）"


def folded(text: str) -> str:
    return normalize(normalize(text).casefold())


def digest_of(password: str) -> str:
    return hashlib.sha256(folded(password).encode("utf-8")).hexdigest()[:DIGEST_CHARS]


@cache
def common_digests() -> frozenset[str]:
    return frozenset(COMMON_FILE.read_text(encoding="ascii").split())


def problem_with(password: str, email: str, company_name: str) -> str | None:
    """断る理由（画面に出す文）。問題がなければ None。送られた値は文に入れない。"""
    too_long = f"パスワードは{MAX_PASSWORD_BYTES}バイトまでです（日本語は1文字3バイト）"
    if len(password) > MAX_INPUT_CHARS:  # 行をロックしている間に、大きな入力を処理しない
        return too_long
    if "\x00" in password or any(0xD800 <= ord(c) <= 0xDFFF for c in password):
        return "使えない文字が含まれています"
    value = normalize(password)
    if len(value) < MIN_CHARS:
        return f"パスワードは{MIN_CHARS}文字以上にしてください"
    if len(value.encode("utf-8")) > MAX_PASSWORD_BYTES:
        return too_long
    if not has_visible(value):
        return "空白や見えない文字だけにはできません"
    names = {folded(n) for n in (*SERVICE_NAMES, email, email.split("@")[0], company_name)}
    if folded(value) in names or digest_of(value) in common_digests():
        return GUESSABLE
    return None
