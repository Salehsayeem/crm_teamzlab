"""activities table + RLS policy — DRAFT: CONTROLLER-RECHAIN after contacts+deals

Revision ID: 0005
Revises: 0002
Create Date: 2026-11-29

The activities FKs reference contacts/deals, created by sibling agents in
0003/0004 — the controller re-chains this revision after them.
"""
from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op
from app.db.rls import add_tenant_policy

revision: str = "0005"
down_revision: str | None = "0002"
branch_labels: str | None = None
depends_on: str | None | Sequence[str] = None

TZ = sa.DateTime(timezone=True)


def upgrade() -> None:
    op.create_table(
        "activities",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("type", sa.String(8), nullable=False),
        sa.Column("subject", sa.String(200), nullable=False),
        sa.Column("body", sa.Text(), nullable=True),
        sa.Column("status", sa.String(5), nullable=True),
        sa.Column("due_at", TZ, nullable=True),
        sa.Column("done_at", TZ, nullable=True),
        sa.Column("duration_sec", sa.Integer(), nullable=True),
        sa.Column("outcome", sa.String(40), nullable=True),
        sa.Column("assignee_id", sa.Uuid(), nullable=False),
        sa.Column("contact_id", sa.Uuid(), nullable=True),
        sa.Column("deal_id", sa.Uuid(), nullable=True),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column("created_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.Column("deleted_at", TZ, nullable=True),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_activities")),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["workspaces.id"],
            name=op.f("fk_activities_tenant_id_workspaces"),
        ),
        sa.ForeignKeyConstraint(
            ["assignee_id"],
            ["users.id"],
            name=op.f("fk_activities_assignee_id_users"),
        ),
        sa.ForeignKeyConstraint(
            ["created_by"],
            ["users.id"],
            name=op.f("fk_activities_created_by_users"),
        ),
        sa.ForeignKeyConstraint(
            ["contact_id"],
            ["contacts.id"],
            name=op.f("fk_activities_contact_id_contacts"),
        ),
        sa.ForeignKeyConstraint(
            ["deal_id"], ["deals.id"], name=op.f("fk_activities_deal_id_deals")
        ),
        sa.CheckConstraint(
            "type IN ('task', 'call', 'note', 'meeting')",
            name=op.f("ck_activities_activities_type_check"),
        ),
        sa.CheckConstraint(
            "status IN ('open', 'done')",
            name=op.f("ck_activities_activities_status_check"),
        ),
        sa.CheckConstraint(
            "status IS NULL OR type = 'task'",
            name=op.f("ck_activities_activities_status_task_only"),
        ),
        sa.CheckConstraint(
            "due_at IS NULL OR type = 'task'",
            name=op.f("ck_activities_activities_due_task_only"),
        ),
        sa.CheckConstraint(
            "duration_sec IS NULL OR type = 'call'",
            name=op.f("ck_activities_activities_duration_call_only"),
        ),
        sa.CheckConstraint(
            "outcome IS NULL OR type = 'call'",
            name=op.f("ck_activities_activities_outcome_call_only"),
        ),
        sa.CheckConstraint(
            "contact_id IS NOT NULL OR deal_id IS NOT NULL",
            name=op.f("ck_activities_activities_link_check"),
        ),
    )
    # Today index (FR-402) — partial, matches the single-query access path
    op.create_index(
        "ix_activities_today",
        "activities",
        ["tenant_id", "assignee_id", "status", "due_at"],
        unique=False,
        postgresql_where=sa.text("type = 'task' AND status = 'open'"),
    )
    op.create_index(
        "ix_activities_tenant_contact", "activities", ["tenant_id", "contact_id"]
    )
    op.create_index(
        "ix_activities_tenant_deal", "activities", ["tenant_id", "deal_id"]
    )
    op.execute(add_tenant_policy("activities"))


def downgrade() -> None:
    op.execute("DROP POLICY IF EXISTS tenant_isolation ON activities")
    op.drop_index("ix_activities_tenant_deal", table_name="activities")
    op.drop_index("ix_activities_tenant_contact", table_name="activities")
    op.drop_index("ix_activities_today", table_name="activities")
    op.drop_table("activities")
