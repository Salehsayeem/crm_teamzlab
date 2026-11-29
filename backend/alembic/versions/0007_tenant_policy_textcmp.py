"""tenant policies: text-comparison GUC (empty-string placeholder safe)

Fix-forward for applied 0002/0003 (rule 9): after SET LOCAL + COMMIT the
custom-GUC placeholder reads '' and uuid-cast policies raise on pooled
connections; text comparison treats NULL and '' identically as no rows.

Revision ID: 0007
Revises: 0006
Create Date: 2026-11-29

"""
from collections.abc import Sequence

from alembic import op
from app.db.rls import TENANT_TABLES, add_tenant_policy

revision: str = "0007"
down_revision: str | None = "0006"
branch_labels: str | None = None
depends_on: str | None | Sequence[str] = None


def upgrade() -> None:
    for table in TENANT_TABLES:
        op.execute(f"DROP POLICY IF EXISTS tenant_isolation ON {table}")
        op.execute(add_tenant_policy(table))


def downgrade() -> None:
    for table in TENANT_TABLES:
        op.execute(f"DROP POLICY IF EXISTS tenant_isolation ON {table}")
        op.execute(
            f"CREATE POLICY tenant_isolation ON {table} "
            f"USING (tenant_id = current_setting('app.tenant_id', true)::uuid) "
            f"WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid)"
        )
