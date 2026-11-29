"""chained in wave-3 integration (0014) — push_subscriptions (P2.17)

pinned down_revision "0010" so this draft upgrades standalone on its branch;
concurrent drafts branch off 0010 too (0011_audit_logs, draft_0011_billing)
and the controller merges all heads. Table ruled in (R-J1 — 05_Schema §2 has
no push table, P2.17 report documents cost-if-wrong): WebPush endpoint +
client keys per user; endpoint globally UNIQUE; platform
('win','android','ios-install') carries the degrade signal (02_AppFlow §5).
The RLS policy ships here (like 0010) since no earlier migration may touch a
table that does not exist yet (R-P18); TENANT_TABLES carries the registry
entry for the coverage test.

Revision ID: draft_0012
Revises: 0010
Create Date: 2026-11-30
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op
from app.db.rls import add_tenant_policy

revision: str = "0014"
down_revision: str | None = "0013"
branch_labels: str | None = None
depends_on: str | None | Sequence[str] = None

TZ = sa.DateTime(timezone=True)


def upgrade() -> None:
    op.create_table(
        "push_subscriptions",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("endpoint", sa.Text(), nullable=False),
        sa.Column("keys_p256dh", sa.Text(), nullable=False),
        sa.Column("keys_auth", sa.Text(), nullable=False),
        sa.Column("platform", sa.String(11), nullable=False),
        sa.Column("user_agent", sa.Text(), nullable=True),
        sa.Column("created_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.Column("last_used_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_push_subscriptions")),
        sa.ForeignKeyConstraint(
            ["tenant_id"],
            ["workspaces.id"],
            name=op.f("fk_push_subscriptions_tenant_id_workspaces"),
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["users.id"],
            name=op.f("fk_push_subscriptions_user_id_users"),
        ),
        sa.CheckConstraint(
            "platform IN ('win', 'android', 'ios-install')",
            name=op.f("ck_push_subscriptions_platform_check"),
        ),
        sa.UniqueConstraint("endpoint", name="uq_push_subscriptions_endpoint"),
    )
    op.create_index(
        "ix_push_subscriptions_tenant_user",
        "push_subscriptions",
        ["tenant_id", "user_id"],
    )
    op.execute(add_tenant_policy("push_subscriptions"))


def downgrade() -> None:
    op.drop_index("ix_push_subscriptions_tenant_user", table_name="push_subscriptions")
    op.drop_table("push_subscriptions")
