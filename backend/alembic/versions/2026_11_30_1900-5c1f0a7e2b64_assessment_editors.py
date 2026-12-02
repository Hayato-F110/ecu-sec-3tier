"""版を保存した人の表（SC3-16。職務分離を、申請者だけでなく保存した人にも広げる）

Revision ID: 5c1f0a7e2b64
Revises: 3abdc64d9531
Create Date: 2026-11-30 19:00:00+09:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "5c1f0a7e2b64"
down_revision: str | None = "3abdc64d9531"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "assessment_editors",
        sa.Column("assessment_id", sa.BigInteger(), nullable=False),
        sa.Column("user_id", sa.BigInteger(), nullable=False),
        sa.ForeignKeyConstraint(
            ["assessment_id"],
            ["assessments.id"],
            name=op.f("fk_assessment_editors_assessment_id_assessments"),
            ondelete="RESTRICT",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_assessment_editors_user_id_users"),
            ondelete="RESTRICT",
        ),
        sa.PrimaryKeyConstraint("assessment_id", "user_id", name=op.f("pk_assessment_editors")),
    )
    op.create_index(
        op.f("ix_assessment_editors_user_id"), "assessment_editors", ["user_id"], unique=False
    )
    # 今ある版の分：監査ログの保存・申請の記録と、申請者から入れる。申請も見るのは、保存の記録のない版
    # （ダミーデータ）があるため（再申請で申請者が書き換わると、前の申請者は監査ログにしか残らない）。
    # target は文字の全体で比べるので、形の壊れた行は入らない
    op.execute(
        """
        INSERT INTO assessment_editors (assessment_id, user_id)
        SELECT a.id, l.user_id
          FROM audit_logs l JOIN assessments a ON l.target = 'assessment:' || a.id
         WHERE l.action IN ('create_draft_version', 'save_draft', 'reopen_rejected', 'submit')
           AND l.user_id IS NOT NULL
        UNION
        SELECT id, submitted_by FROM assessments WHERE submitted_by IS NOT NULL
        """
    )


def downgrade() -> None:
    op.drop_index(op.f("ix_assessment_editors_user_id"), table_name="assessment_editors")
    op.drop_table("assessment_editors")
