"""ログインの回数の制限の値と時計（SC3-36）。値の根拠は docs/test-plans/SC3-36.md。

続けて MAX_FAILURES 回失敗した利用者は、LOCK_TIME のあいだ、正しいパスワードでもログインできない。
車載でいえば、診断のセキュリティアクセスで、鍵を続けて間違えると一定時間受け付けない仕組みと同じ。
"""

from datetime import UTC, datetime, timedelta

MAX_FAILURES = 10
# 変えるときは、API と画面の文（「10分待ってから」）も変える
LOCK_TIME = timedelta(minutes=10)


def utcnow() -> datetime:
    """今の時刻。テストでここだけを差し替えて、時間を進める"""
    return datetime.now(UTC)
