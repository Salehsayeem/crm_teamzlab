"""Dues/Khata tables — 05_Schema §2 Phase 2 (dues_accounts, payments).

Money is NUMERIC(14,2) (Decimal only, never float). Balance is never stored:
it is derived as total − Σ payments; the payments_no_overpay trigger guards
overpayment at the DB level. Cross-domain FKs (contacts/deals/files) are
string references — those tables belong to sibling migrations."""

import uuid
from datetime import date, datetime
from decimal import Decimal

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Numeric,
    String,
    Text,
    Uuid,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TimestampMixin, uuid_pk


class DuesAccount(TimestampMixin, Base):
    __tablename__ = "dues_accounts"
    __table_args__ = (
        CheckConstraint("total > 0", name="total_positive"),
        CheckConstraint(
            "status IN ('open', 'settled', 'written_off')",
            name="status_check",
        ),
        Index(
            "ix_dues_accounts_tenant_status_due_date",
            "tenant_id",
            "status",
            "due_date",
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("workspaces.id"), nullable=False
    )
    contact_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("contacts.id"), nullable=False
    )
    deal_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("deals.id"), nullable=True
    )
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    total: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    status: Mapped[str] = mapped_column(String(10), nullable=False, default="open")
    due_date: Mapped[date | None] = mapped_column(Date, nullable=True)
    created_by: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("users.id"), nullable=False
    )
    deleted_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )


class Payment(Base):
    __tablename__ = "payments"
    __table_args__ = (
        CheckConstraint("amount > 0", name="amount_positive"),
        CheckConstraint(
            "method IN ('cash', 'bkash', 'nagad', 'bank', 'other')",
            name="method_check",
        ),
        Index("ix_payments_tenant_dues_account", "tenant_id", "dues_account_id"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("workspaces.id"), nullable=False
    )
    dues_account_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("dues_accounts.id"), nullable=False
    )
    amount: Mapped[Decimal] = mapped_column(Numeric(14, 2), nullable=False)
    method: Mapped[str] = mapped_column(String(10), nullable=False)
    paid_at: Mapped[date | None] = mapped_column(Date, nullable=True)
    # files table lands P2.13 — FK restored then (metadata can't resolve it yet)
    receipt_file_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, nullable=True)
    note: Mapped[str | None] = mapped_column(Text, nullable=True)
    entered_by: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("users.id"), nullable=False
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
