"""audit_logs (P2.15, FR-905): insert-only audit trail + RLS policy

05_Schema §2: actor_id nullable (system events), actor_type CHECK, action
varchar(60), entity/entity_id nullable, diff jsonb, ip inet, index
(tenant_id, created_at desc). bikri_app loses UPDATE/DELETE on the table
(insert-only contract) — the revoke lands here, right after creation. The
policy uses the shared add_tenant_policy helper; audit_logs is created by
this revision, the last in the linear chain, so its registry entry in
TENANT_TABLES is chain-safe (no earlier migration iterates the registry).

Revision ID: 0011
Revises: 0010
Create Date: 2026-11-30
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql as pg

from alembic import op
from app.db.rls import add_tenant_policy

revision: str = "0011"
down_revision: str | None = "0010"
branch_labels: str | None = None
depends_on: str | None | Sequence[str] = None

TZ = sa.DateTime(timezone=True)


def upgrade() -> None:
    op.create_table(
        "audit_logs",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("actor_id", sa.Uuid(), nullable=True),
        sa.Column("actor_type", sa.String(10), nullable=False, server_default="user"),
        sa.Column("action", sa.String(60), nullable=False),
        sa.Column("entity", sa.String(40), nullable=True),
        sa.Column("entity_id", sa.Uuid(), nullable=True),
        sa.Column("diff", pg.JSONB(), nullable=True),
        sa.Column("ip", pg.INET(), nullable=True),
        sa.Column("created_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_audit_logs")),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["workspaces.id"],
            name=op.f("fk_audit_logs_tenant_id_workspaces"),
            # tenant teardown (and test fixtures sharing these tables) sweeps
            # the tenant's audit rows — teardown ordering never needs to know
            # about audit_logs (R-H7)
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["actor_id"],
            ["users.id"],
            name=op.f("fk_audit_logs_actor_id_users"),
            # user deletion must never be blocked by audit history; the row
            # survives with actor attribution degraded to NULL (R-H7)
            ondelete="SET NULL",
        ),
        sa.CheckConstraint(
            "actor_type IN ('user', 'staff', 'system')",
            name=op.f("ck_audit_logs_actor_type_check"),
        ),
    )
    op.create_index(
        "ix_audit_logs_tenant_created",
        "audit_logs",
        ["tenant_id", sa.text("created_at DESC")],
    )
    op.execute(add_tenant_policy("audit_logs"))
    # insert-only (05_Schema §2): the runtime role appends, never amends
    op.execute("REVOKE UPDATE, DELETE ON audit_logs FROM bikri_app")


def downgrade() -> None:
    op.drop_index("ix_audit_logs_tenant_created", table_name="audit_logs")
    op.drop_table("audit_logs")
