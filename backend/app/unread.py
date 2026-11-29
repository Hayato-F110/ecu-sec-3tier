"""未読の件数（docs/test-plans/SC3-15.md の項目7）。

未読＝最新の承認済みの版の、自分以外が書いたコメントのうち、自分の既読の記録がないもの。
会社の絞り込みはしない（呼ぶ側が、見せてよい ECU の番号だけを渡す）。
"""

from collections.abc import Collection

from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session

from app.models import Assessment, Comment, CommentRead, User


def unread_counts(db: Session, user: User, ecu_ids: Collection[int]) -> dict[int, int]:
    """ECU の番号ごとの未読の件数（0件の ECU は入らない）"""
    newest = (
        select(Assessment.ecu_id, func.max(Assessment.version).label("version"))
        .where(Assessment.status == "approved", Assessment.ecu_id.in_(ecu_ids))
        .group_by(Assessment.ecu_id)
        .subquery()
    )
    rows = db.execute(
        select(Assessment.ecu_id, func.count(Comment.id))
        .join(
            newest,
            and_(Assessment.ecu_id == newest.c.ecu_id, Assessment.version == newest.c.version),
        )
        .join(Comment, Comment.assessment_id == Assessment.id)
        .outerjoin(
            CommentRead,
            and_(CommentRead.comment_id == Comment.id, CommentRead.user_id == user.id),
        )
        .where(Comment.author_id != user.id, CommentRead.comment_id.is_(None))
        .group_by(Assessment.ecu_id)
    ).tuples()
    return dict(rows.all())
