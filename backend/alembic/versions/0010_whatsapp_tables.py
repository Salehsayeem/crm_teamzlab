"""draft whatsapp (P2.14): channel_accounts, messages, lead_inbox

chained in wave-2 integration (0010). Tables mirror 05_Schema §2 "Phase 2 — Messaging";
lead_inbox is ruled in (R-G1) — 05_Schema has no inbox table, the FR-501
capture flow parks one entry per inbound message for triage (P3.13 UI).
wa_message_id carries a partial UNIQUE index (nulls excluded) as the webhook
idempotency key; the (provider, external_id) unique keeps Meta identifiers
from routing to two tenants (R-G2/R-G3).

Revision ID: draft_0009
Revises: 0008
Create Date: 2026-11-29
"""

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op
from app.db.rls import add_tenant_policy

revision: str = "0010"
down_revision: str | None = "0009"
branch_labels: str | None = None
depends_on: str | None | Sequence[str] = None

TZ = sa.DateTime(timezone=True)


def upgrade() -> None:
    op.create_table(
        "channel_accounts",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("provider", sa.String(10), nullable=False),
        sa.Column("external_id", sa.String(80), nullable=False),
        sa.Column("display_name", sa.String(200), nullable=True),
        sa.Column("credentials_encrypted", sa.LargeBinary(), nullable=True),
        sa.Column("status", sa.String(10), nullable=False, server_default="connected"),
        sa.Column("connected_by", sa.Uuid(), nullable=False),
        sa.Column("created_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.Column("updated_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_channel_accounts")),
        sa.ForeignKeyConstraint(
            ["tenant_id"], ["workspaces.id"], name=op.f("fk_channel_accounts_tenant_id_workspaces")
        ),
        sa.ForeignKeyConstraint(
            ["connected_by"], ["users.id"], name=op.f("fk_channel_accounts_connected_by_users")
        ),
        sa.CheckConstraint(
            "provider IN ('whatsapp', 'messenger', 'sms')",
            name=op.f("ck_channel_accounts_provider_check"),
        ),
        sa.CheckConstraint(
            "status IN ('connected', 'disconnected', 'suspended')",
            name=op.f("ck_channel_accounts_status_check"),
        ),
        sa.UniqueConstraint(
            "provider", "external_id", name="uq_channel_accounts_provider_external_id"
        ),
    )

    op.create_table(
        "messages",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("channel_account_id", sa.Uuid(), nullable=False),
        sa.Column("contact_id", sa.Uuid(), nullable=False),
        sa.Column("direction", sa.String(3), nullable=False),
        sa.Column("wa_message_id", sa.String(80), nullable=True),
        sa.Column("template_name", sa.String(80), nullable=True),
        sa.Column("body", sa.Text(), nullable=True),
        sa.Column("media_file_id", sa.Uuid(), nullable=True),
        sa.Column("status", sa.String(10), nullable=False, server_default="received"),
        sa.Column("error_code", sa.String(40), nullable=True),
        sa.Column("sent_at", TZ, nullable=True),
        sa.Column("created_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_messages")),
        sa.ForeignKeyConstraint(
            ["tenant_id"], ["workspaces.id"], name=op.f("fk_messages_tenant_id_workspaces")
        ),
        sa.ForeignKeyConstraint(
            ["channel_account_id"],
            ["channel_accounts.id"],
            name=op.f("fk_messages_channel_account_id_channel_accounts"),
        ),
        sa.ForeignKeyConstraint(
            ["contact_id"], ["contacts.id"], name=op.f("fk_messages_contact_id_contacts")
        ),
        sa.CheckConstraint("direction IN ('in', 'out')", name=op.f("ck_messages_direction_check")),
        sa.CheckConstraint(
            "status IN ('received', 'queued', 'sent', 'delivered', 'read', 'failed')",
            name=op.f("ck_messages_status_check"),
        ),
    )
    # webhook idempotency: UNIQUE where not null (05_Schema §2)
    op.create_index(
        "uq_messages_wa_message_id",
        "messages",
        ["wa_message_id"],
        unique=True,
        postgresql_where=sa.text("wa_message_id IS NOT NULL"),
    )
    op.create_index(
        "ix_messages_tenant_contact_sent",
        "messages",
        ["tenant_id", "contact_id", sa.text("sent_at DESC")],
    )

    op.create_table(
        "lead_inbox",
        sa.Column("id", sa.Uuid(), server_default=sa.text("gen_random_uuid()"), nullable=False),
        sa.Column("tenant_id", sa.Uuid(), nullable=False),
        sa.Column("channel_account_id", sa.Uuid(), nullable=False),
        sa.Column("contact_id", sa.Uuid(), nullable=False),
        sa.Column("message_id", sa.Uuid(), nullable=True),
        sa.Column("status", sa.String(10), nullable=False, server_default="new"),
        sa.Column("suggested_name", sa.String(200), nullable=True),
        sa.Column("snippet", sa.Text(), nullable=True),
        sa.Column("created_at", TZ, server_default=sa.text("now()"), nullable=False),
        sa.PrimaryKeyConstraint("id", name=op.f("pk_lead_inbox")),
        sa.ForeignKeyConstraint(
            ["tenant_id"], ["workspaces.id"], name=op.f("fk_lead_inbox_tenant_id_workspaces")
        ),
        sa.ForeignKeyConstraint(
            ["channel_account_id"],
            ["channel_accounts.id"],
            name=op.f("fk_lead_inbox_channel_account_id_channel_accounts"),
        ),
        sa.ForeignKeyConstraint(
            ["contact_id"], ["contacts.id"], name=op.f("fk_lead_inbox_contact_id_contacts")
        ),
        sa.ForeignKeyConstraint(
            ["message_id"], ["messages.id"], name=op.f("fk_lead_inbox_message_id_messages")
        ),
        sa.CheckConstraint(
            "status IN ('new', 'done', 'dismissed')", name=op.f("ck_lead_inbox_status_check")
        ),
    )
    op.create_index(
        "uq_lead_inbox_message_id",
        "lead_inbox",
        ["message_id"],
        unique=True,
        postgresql_where=sa.text("message_id IS NOT NULL"),
    )
    op.create_index("ix_lead_inbox_tenant_status", "lead_inbox", ["tenant_id", "status"])

    # files table ships with P2.13 — FK added only when it exists
    op.execute(
        "DO $$ BEGIN"
        " IF to_regclass('files') IS NOT NULL THEN"
        "  ALTER TABLE messages ADD CONSTRAINT fk_messages_media_file_id_files"
        "  FOREIGN KEY (media_file_id) REFERENCES files(id); END IF;"
        " END $$;"
    )

    for table in ("channel_accounts", "messages", "lead_inbox"):
        op.execute(add_tenant_policy(table))


def downgrade() -> None:
    op.drop_index("ix_lead_inbox_tenant_status", table_name="lead_inbox")
    op.drop_index("uq_lead_inbox_message_id", table_name="lead_inbox")
    op.drop_table("lead_inbox")
    op.drop_index("ix_messages_tenant_contact_sent", table_name="messages")
    op.drop_index("uq_messages_wa_message_id", table_name="messages")
    op.drop_table("messages")
    op.drop_table("channel_accounts")
