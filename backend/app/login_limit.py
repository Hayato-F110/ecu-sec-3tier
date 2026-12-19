"""ログインの回数の制限の値と時計。

値の理由：10回は、NIST SP 800-63B-4 の上限（100回）より十分小さく、
数回の打ち間違いでは止まらない値。
10分は、OWASP の例の値。延ばすと、他人がわざと間違えてその人を締め出せる時間も延びる。
10分で自動で戻るので、1人に1日最大1,440回は試せる。NIST の「続けて100回で使えなくする」は満たさない
（受け入れた残るリスク。docs/test-plans/SC3-36.md）。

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
