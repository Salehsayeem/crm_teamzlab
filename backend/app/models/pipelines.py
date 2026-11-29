import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    Date,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Uuid,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TimestampMixin, uuid_pk


class Pipeline(TimestampMixin, Base):
    __tablename__ = "pipelines"

    id: Mapped[uuid.UUID] = uuid_pk()
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("workspaces.id"), nullable=False
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    archived_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )


class Stage(TimestampMixin, Base):
    __tablename__ = "stages"
    __table_args__ = (
        CheckConstraint(
            "position >= 1 AND position <= 15", name="stages_position_check"
        ),
        CheckConstraint(
            "probability >= 0 AND probability <= 100", name="stages_probability_check"
        ),
        Index("ix_stages_pipeline_position", "pipeline_id", "position"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("workspaces.id"), nullable=False
    )
    pipeline_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("pipelines.id"), nullable=False
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    probability: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class Deal(TimestampMixin, Base):
    __tablename__ = "deals"
    __table_args__ = (
        CheckConstraint(
            "status IN ('open', 'won', 'lost')", name="deals_status_check"
        ),
        CheckConstraint("value >= 0", name="deals_value_check"),
        CheckConstraint(
            "status <> 'lost' OR lost_reason IS NOT NULL",
            name="deals_lost_reason_check",
        ),
        Index(
            "ix_deals_tenant_pipeline_stage_open",
            "tenant_id",
            "pipeline_id",
            "stage_id",
            postgresql_where=text("status = 'open'"),
        ),
        Index("ix_deals_tenant_owner_status", "tenant_id", "owner_id", "status"),
        Index("ix_deals_tenant_expected_close", "tenant_id", "expected_close_at"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("workspaces.id"), nullable=False
    )
    title: Mapped[str] = mapped_column(String(200), nullable=False)
    # money: NUMERIC only — never float (hard rule 2); workspace currency (05_Schema §1)
    value: Mapped[Decimal] = mapped_column(
        Numeric(14, 2),
        nullable=False,
        default=Decimal("0.00"),
        server_default=text("0"),
    )
    pipeline_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("pipelines.id"), nullable=False
    )
    stage_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("stages.id"), nullable=False
    )
    status: Mapped[str] = mapped_column(String(6), nullable=False, default="open")
    owner_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("users.id"), nullable=False
    )
    # contact FK lands when the contacts table exists (P2.1 draft runs later;
    # controller re-chains) — plain column until then
    contact_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("contacts.id"), nullable=True
    )
    source: Mapped[str | None] = mapped_column(String(40), nullable=True)
    expected_close_at: Mapped[date | None] = mapped_column(Date, nullable=True)
    closed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    lost_reason: Mapped[str | None] = mapped_column(String(40), nullable=True)
    custom: Mapped[dict[str, Any]] = mapped_column(
        JSONB, nullable=False, default=dict, server_default=text("'{}'::jsonb")
    )
    created_by: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("users.id"), nullable=False
    )
    deleted_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
