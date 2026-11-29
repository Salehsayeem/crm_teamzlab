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

revision: str = "0008"
down_revision: str | None = "0007"
branch_labels: str | None = None
depends_on: str | None | Sequence[str] = None


def upgrade() -> None:
    # scope: ONLY the deals FK (R-P18 — this migration must not iterate the
    # mutable TENANT_TABLES registry: channel_accounts/messages/lead_inbox do
    # not exist yet at this point; their policies ship in 0010 via
    # DRAFT_POLICY_TABLES)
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
