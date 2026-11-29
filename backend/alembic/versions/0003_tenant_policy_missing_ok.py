"""tenant policies: missing_ok GUC (no app.tenant_id -> 0 rows, P1.4 gate)

Fix-forward for applied 0002 (rule 9: never edit an applied migration):
drop + recreate policies with current_setting(..., true) so queries
without app.tenant_id return 0 rows instead of erroring.

Era-correct inline list (R-P18): at this revision only user_memberships
existed — do NOT iterate the mutable TENANT_TABLES registry inside a
migration (later migrations carry their own policies).

Revision ID: 0003
Revises: 0002
Create Date: 2026-11-29

"""
from collections.abc import Sequence

from alembic import op

revision: str = "0003"
down_revision: str | None = "0002"
branch_labels: str | None = None
depends_on: str | None | Sequence[str] = None

TENANT_TABLES: list[str] = ["user_memberships"]


def _policy(table: str) -> str:
    return (
        f"ALTER TABLE {table} ENABLE ROW LEVEL SECURITY; "
        f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY; "
        f"CREATE POLICY tenant_isolation ON {table} "
        f"USING (tenant_id = current_setting('app.tenant_id', true)::uuid) "
        f"WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid)"
    )


def upgrade() -> None:
    for table in TENANT_TABLES:
        op.execute(f"DROP POLICY IF EXISTS tenant_isolation ON {table}")
        op.execute(_policy(table))


def downgrade() -> None:
    for table in TENANT_TABLES:
        op.execute(f"DROP POLICY IF EXISTS tenant_isolation ON {table}")
