"""読み書きの層（SC3-22 の L1）。API はこの関数だけを呼び、DB の種類を知らない。

車載でいえば、アプリから直にレジスタを触っていた所を、ドライバの層に切り出す形。
今は PostgreSQL 用だけで、動きは変えない（docs/test-plans/SC3-22.md の「進める順番」1）。
DynamoDB 用は、あとで同じ関数を足す。会社ごとの絞り込み（守りの決まり1）は、
絞り込みの引数を必ず取る関数にして、呼ぶ側が書き忘れないようにする。
"""

from typing import Protocol

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.models import AuditLog, User


class Repository(Protocol):
    def user_by_email(self, email: str) -> User | None:
        """メールアドレスで利用者を探す。大文字・小文字を区別しない"""
        ...

    def add_audit_log(
        self, *, user_id: int | None, action: str, target: str, ip: str | None
    ) -> None:
        """監査ログを1件足す（確定は commit）"""
        ...

    def commit(self) -> None: ...


class SqlRepository:
    """PostgreSQL 用（SQLAlchemy の接続の上に乗せる）"""

    def __init__(self, session: Session) -> None:
        self.session = session

    def user_by_email(self, email: str) -> User | None:
        # users の一意の索引も lower(email)
        return self.session.scalars(
            select(User).where(func.lower(User.email) == func.lower(email))
        ).one_or_none()

    def add_audit_log(
        self, *, user_id: int | None, action: str, target: str, ip: str | None
    ) -> None:
        self.session.add(AuditLog(user_id=user_id, action=action, target=target, ip=ip))

    def commit(self) -> None:
        self.session.commit()
