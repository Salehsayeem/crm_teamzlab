"""Phase-2 messaging models — mirrors 05_Schema §2 "Phase 2 — Messaging"
(channel_accounts, messages) plus lead_inbox, ruled in for the FR-501 capture
flow (R-G1: 05_Schema has no inbox table — one entry parked per inbound
message for triage; cost-if-wrong documented in the P2.14 report)."""

import uuid
from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    LargeBinary,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TimestampMixin, uuid_pk


class ChannelAccount(TimestampMixin, Base):
    __tablename__ = "channel_accounts"
    __table_args__ = (
        CheckConstraint(
            "provider IN ('whatsapp', 'messenger', 'sms')",
            name="ck_channel_accounts_provider_check",
        ),
        CheckConstraint(
            "status IN ('connected', 'disconnected', 'suspended')",
            name="ck_channel_accounts_status_check",
        ),
        # one workspace per Meta identifier — webhook routing key (R-G2/R-G3)
        UniqueConstraint(
            "provider", "external_id", name="uq_channel_accounts_provider_external_id"
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    tenant_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("workspaces.id"), nullable=False)
    provider: Mapped[str] = mapped_column(String(10), nullable=False)
    external_id: Mapped[str] = mapped_column(String(80), nullable=False)
    display_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    # AES-GCM per-tenant envelope when real credentials land; NULL for the
    # embedded-signup stub (P2.14 CONCERN — no live Meta credentials)
    credentials_encrypted: Mapped[bytes | None] = mapped_column(LargeBinary, nullable=True)
    status: Mapped[str] = mapped_column(
        String(10), nullable=False, default="connected", server_default="connected"
    )
    connected_by: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("users.id"), nullable=False)


class Message(Base):
    __tablename__ = "messages"
    __table_args__ = (
        CheckConstraint("direction IN ('in', 'out')", name="ck_messages_direction_check"),
        CheckConstraint(
            "status IN ('received', 'queued', 'sent', 'delivered', 'read', 'failed')",
            name="ck_messages_status_check",
        ),
        # webhook idempotency key (05_Schema §2: UNIQUE where not null)
        Index(
            "uq_messages_wa_message_id",
            "wa_message_id",
            unique=True,
            postgresql_where=text("wa_message_id IS NOT NULL"),
        ),
        Index(
            "ix_messages_tenant_contact_sent",
            "tenant_id",
            "contact_id",
            text("sent_at DESC"),
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    tenant_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("workspaces.id"), nullable=False)
    channel_account_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("channel_accounts.id"), nullable=False
    )
    contact_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("contacts.id"), nullable=False)
    direction: Mapped[str] = mapped_column(String(3), nullable=False)
    wa_message_id: Mapped[str | None] = mapped_column(String(80), nullable=True)
    template_name: Mapped[str | None] = mapped_column(String(80), nullable=True)
    body: Mapped[str | None] = mapped_column(Text, nullable=True)
    # files table ships with P2.13 — FK added conditionally in the migration
    media_file_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    status: Mapped[str] = mapped_column(
        String(10), nullable=False, default="received", server_default="received"
    )
    error_code: Mapped[str | None] = mapped_column(String(40), nullable=True)
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=text("now()"), nullable=False
    )


class LeadInbox(Base):
    __tablename__ = "lead_inbox"
    __table_args__ = (
        CheckConstraint(
            "status IN ('new', 'done', 'dismissed')", name="ck_lead_inbox_status_check"
        ),
        Index(
            "uq_lead_inbox_message_id",
            "message_id",
            unique=True,
            postgresql_where=text("message_id IS NOT NULL"),
        ),
        Index("ix_lead_inbox_tenant_status", "tenant_id", "status"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    tenant_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("workspaces.id"), nullable=False)
    channel_account_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("channel_accounts.id"), nullable=False
    )
    contact_id: Mapped[uuid.UUID] = mapped_column(Uuid, ForeignKey("contacts.id"), nullable=False)
    message_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("messages.id"), nullable=True
    )
    status: Mapped[str] = mapped_column(
        String(10), nullable=False, default="new", server_default="new"
    )
    # capture-to-deal suggestion (FR-503): message-text heuristic, phone fallback
    suggested_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    snippet: Mapped[str | None] = mapped_column(Text, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=text("now()"), nullable=False
    )
