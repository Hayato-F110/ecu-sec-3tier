"""未読の件数（docs/test-plans/SC3-15.md の項目7）。

未読＝最新の承認済みの版の、自分以外が書いたコメントのうち、自分の既読の記録がないもの。
会社の絞り込みはしない（呼ぶ側が、見せてよい ECU の番号だけを渡す）。
"""

from collections.abc import Collection

from sqlalchemy.orm import Session

from app.models import User
from app.repository import SqlRepository


def unread_counts(db: Session, user: User, ecu_ids: Collection[int]) -> dict[int, int]:
    """ECU の番号ごとの未読の件数（0件の ECU は入らない）。中身は読み書きの層（SC3-22）"""
    return SqlRepository(db).unread_counts(user.id, ecu_ids)
