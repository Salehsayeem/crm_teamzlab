"""chained in wave-3 integration (0013) (billing, P2.16): subscriptions, invoices

down_revision is pinned to "0010" so this draft upgrades standalone on its
branch; the controller re-chains it against "0011_audit_logs" at merge.
Tables mirror 05_Schema §2 "Phase 2 — Audit & Billing". RLS policies ship
here (R-P18: migrations never iterate the mutable TENANT_TABLES registry).
invoices carries the webhook idempotency anchor — partial UNIQUE (provider,
external_id) where not null (R-I2) — and CHECK amount > 0 mirrors the dues
money rule. Amount = plan price × active memberships (BRS §6, R-B2).

Revision ID: draft_0011
Revises: 0010
Create Date: 2026-11-30
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op
from app.db.rls import add_tenant_policy

revision: str = "0013"
down_revision: str | None = "0012"
branch_labels: str | None = None
depends_on: str | None | Sequence[str] = None

TZ = sa.DateTime(timezone=True)


def upgrade() -> None:
    op.create_table(
        "subscriptions",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("plan", sa.String(20), nullable=False),
        sa.Column("provider", sa.String(10), nullable=False),
        sa.Column("status", sa.String(10), nullable=False, server_default="past_due"),
        sa.Column("period_start", TZ, nullable=True),
        sa.Column("period_end", TZ, nullable=True),
        sa.Column("external_id", sa.String(80), nullable=True),
        sa.Column("created_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_subscriptions")),
        sa.ForeignKeyConstraint(
            ["tenant_id"], ["workspaces.id"], name=op.f("fk_subscriptions_tenant_id_workspaces")
        ),
        sa.CheckConstraint(
            "provider IN ('bkash', 'nagad', 'stripe', 'manual')",
            name=op.f("ck_subscriptions_provider_check"),
        ),
        sa.CheckConstraint(
            "status IN ('trialing', 'active', 'past_due', 'canceled')",
            name=op.f("ck_subscriptions_status_check"),
        ),
    )
    op.create_index("ix_subscriptions_tenant", "subscriptions", ["tenant_id"])

    op.create_table(
        "invoices",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("subscription_id", sa.Uuid(), nullable=True),
        sa.Column("amount", sa.Numeric(14, 2), nullable=False),
        sa.Column("provider", sa.String(10), nullable=False),
        sa.Column("external_id", sa.String(80), nullable=True),
        sa.Column("status", sa.String(10), nullable=False, server_default="pending"),
        sa.Column("paid_at", TZ, nullable=True),
        sa.Column("created_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_invoices")),
        sa.ForeignKeyConstraint(
            ["tenant_id"], ["workspaces.id"], name=op.f("fk_invoices_tenant_id_workspaces")
        ),
        sa.ForeignKeyConstraint(
            ["subscription_id"],
            ["subscriptions.id"],
            name=op.f("fk_invoices_subscription_id_subscriptions"),
        ),
        sa.CheckConstraint(
            "provider IN ('bkash', 'nagad', 'stripe', 'manual')",
            name=op.f("ck_invoices_provider_check"),
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'paid', 'failed', 'refunded')",
            name=op.f("ck_invoices_status_check"),
        ),
        sa.CheckConstraint("amount > 0", name=op.f("ck_invoices_amount_positive")),
    )
    # webhook idempotency anchor (R-I2): UNIQUE where not null
    op.create_index(
        "uq_invoices_provider_external_id",
        "invoices",
        ["provider", "external_id"],
        unique=True,
        postgresql_where=sa.text("external_id IS NOT NULL"),
    )

    op.execute(add_tenant_policy("subscriptions"))
    op.execute(add_tenant_policy("invoices"))


def downgrade() -> None:
    op.drop_index("uq_invoices_provider_external_id", table_name="invoices")
    op.drop_table("invoices")
    op.drop_index("ix_subscriptions_tenant", table_name="subscriptions")
    op.drop_table("subscriptions")
