"""ログインの失敗の数の表（SC3-36。続けて失敗した利用者を一定時間止める）

Revision ID: b7e3d9a1c405
Revises: 8a2d4c6e1f37
Create Date: 2026-12-14 16:00:00+09:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b7e3d9a1c405"
down_revision: str | None = "8a2d4c6e1f37"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # 行は、その利用者が初めてログインを試したときに API が作る（今いる利用者の分は入れない）
    op.create_table(
        "login_attempts",
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.Column("failures", sa.Integer(), nullable=False),
        sa.Column("locked_until", sa.DateTime(timezone=True), nullable=True),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_login_attempts_user_id_users"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("user_id", name=op.f("pk_login_attempts")),
    )


def downgrade() -> None:
    op.drop_table("login_attempts")
