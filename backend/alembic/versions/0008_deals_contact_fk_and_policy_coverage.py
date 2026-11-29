"""deals.contact_id FK + full tenant-policy coverage (review Critical 1 + Important 2)

- validate + add fk_deals_contact_id_contacts (05_Schema §2, mirror-exact)
- drop/recreate tenant_isolation policies for EVERY tenant table so
  databases upgraded from pre-textcmp wave-1 states get the
  text-comparison policies everywhere (R-P16 fix-forward completion)

Revision ID: 0008
Revises: 0007
Create Date: 2026-11-29

"""
from collections.abc import Sequence

from alembic import op
from app.db.rls import TENANT_TABLES, add_tenant_policy

revision: str = "0008"
down_revision: str | None = "0007"
branch_labels: str | None = None
depends_on: str | None | Sequence[str] = None


def upgrade() -> None:
    # policy coverage first: bikri_app must read deals to validate the FK below
    for table in TENANT_TABLES:
        op.execute(f"DROP POLICY IF EXISTS tenant_isolation ON {table}")
        op.execute(add_tenant_policy(table))

    op.execute(
        "UPDATE deals SET contact_id = NULL "
        "WHERE contact_id IS NOT NULL AND contact_id NOT IN (SELECT id FROM contacts)"
    )
    op.execute(
        "ALTER TABLE deals ADD CONSTRAINT fk_deals_contact_id_contacts "
        "FOREIGN KEY (contact_id) REFERENCES contacts(id)"
    )


def downgrade() -> None:
    op.execute("ALTER TABLE deals DROP CONSTRAINT IF EXISTS fk_deals_contact_id_contacts")
    for table in TENANT_TABLES:
        op.execute(f"DROP POLICY IF EXISTS tenant_isolation ON {table}")
        op.execute(
            f"CREATE POLICY tenant_isolation ON {table} "
            f"USING (tenant_id = current_setting('app.tenant_id', true)::uuid) "
            f"WITH CHECK (tenant_id = current_setting('app.tenant_id', true)::uuid)"
        )
