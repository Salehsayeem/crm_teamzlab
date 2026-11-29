"""dues_accounts.status widened to varchar(16) ('written_off' storable)

Fix-forward (review P2.11 finding): the CHECK admitted 'written_off'
(11 chars) but the column truncated at 10 — the status was unstorable.
Expand-only; no contract needed.

Revision ID: 0009
Revises: 0008
Create Date: 2026-11-29

"""
from collections.abc import Sequence

from alembic import op

revision: str = "0009"
down_revision: str | None = "0008"
branch_labels: str | None = None
depends_on: str | None | Sequence[str] = None


def upgrade() -> None:
    op.execute("ALTER TABLE dues_accounts ALTER COLUMN status TYPE varchar(16)")


def downgrade() -> None:
    op.execute("UPDATE dues_accounts SET status = 'open' WHERE status = 'written_off'")
    op.execute("ALTER TABLE dues_accounts ALTER COLUMN status TYPE varchar(10)")
