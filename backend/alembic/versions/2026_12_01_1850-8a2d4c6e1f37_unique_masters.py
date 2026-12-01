"""会社の名前・同じ会社の品番・対策項目の番号を一意にする（SC3-16 ②。大文字・小文字を区別しない）

Revision ID: 8a2d4c6e1f37
Revises: 5c1f0a7e2b64
Create Date: 2026-12-01 18:50:00+09:00

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "8a2d4c6e1f37"
down_revision: str | None = "5c1f0a7e2b64"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # 今あるデータに重複があれば、ここで止まる（データは変わらない）
    op.create_index(
        "uq_companies_name_lower", "companies", [sa.literal_column("lower(name)")], unique=True
    )
    op.create_index(
        "uq_ecus_supplier_id_part_no_lower",
        "ecus",
        ["supplier_id", sa.literal_column("lower(part_no)")],
        unique=True,
    )
    op.create_index(
        "uq_measure_items_code_lower",
        "measure_items",
        [sa.literal_column("lower(code)")],
        unique=True,
    )


def downgrade() -> None:
    op.drop_index("uq_measure_items_code_lower", table_name="measure_items")
    op.drop_index("uq_ecus_supplier_id_part_no_lower", table_name="ecus")
    op.drop_index("uq_companies_name_lower", table_name="companies")
