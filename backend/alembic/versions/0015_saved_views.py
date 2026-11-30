"""saved_views (wave A3): personal list views + RLS policy

Server-side saved views ruled in by the controller (2026-11-30) — multi-device
CRM, views must follow the user (02_AppFlow §2 "filters + saved views",
P3.8/P3.9). Personal scope is (tenant_id, user_id): the API filters user_id =
JWT sub, RLS guards the tenant, and the same-tenant-other-user isolation test
proves user-B cannot touch user-A's views. user_id mirrors audit_logs' actor
FK (SET NULL — user deletion must never block; owner-scoped reads make the
orphan invisible). The tenant policy ships inline (R-P18 — never iterate the
mutable TENANT_TABLES registry from inside a migration); the registry entry
lands in app/db/rls.py for the coverage test.

Revision ID: 0015
Revises: 0014
Create Date: 2026-11-30
"""

from collections.abc import Sequence

import sqlalchemy as sa
from sqlalchemy.dialects import postgresql as pg

from alembic import op
from app.db.rls import add_tenant_policy

revision: str = "0015"
down_revision: str | None = "0014"
branch_labels: str | None = None
depends_on: str | None | Sequence[str] = None

TZ = sa.DateTime(timezone=True)


def upgrade() -> None:
    op.create_table(
        "saved_views",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=True),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("entity_type", sa.String(20), nullable=False),
        sa.Column("query", pg.JSONB(), nullable=False),
        sa.Column("created_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_saved_views")),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["workspaces.id"],
            name=op.f("fk_saved_views_tenant_id_workspaces"),
            # tenant teardown sweeps the tenant's views (R-H7, audit_logs pattern)
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_saved_views_user_id_users"),
            # user deletion never blocked; the row survives ownerless and
            # owner-scoped reads never surface it (R-H7)
            ondelete="SET NULL",
        ),
        sa.CheckConstraint(
            "entity_type IN ('contacts', 'deals')",
            name=op.f("ck_saved_views_entity_type_check"),
        ),
    )
    op.create_index(
        "ix_saved_views_tenant_user_entity",
        "saved_views",
        ["tenant_id", "user_id", "entity_type"],
    )
    op.execute(add_tenant_policy("saved_views"))


def downgrade() -> None:
    op.drop_index("ix_saved_views_tenant_user_entity", table_name="saved_views")
    op.drop_table("saved_views")
