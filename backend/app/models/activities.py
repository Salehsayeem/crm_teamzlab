import uuid
from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    Uuid,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TimestampMixin, uuid_pk


class Activity(TimestampMixin, Base):
    __tablename__ = "activities"
    __table_args__ = (
        CheckConstraint(
            "type IN ('task', 'call', 'note', 'meeting')",
            name="activities_type_check",
        ),
        CheckConstraint("status IN ('open', 'done')", name="activities_status_check"),
        # "tasks only" / "calls only" columns (05_Schema §2), DB-enforced
        CheckConstraint(
            "status IS NULL OR type = 'task'", name="activities_status_task_only"
        ),
        CheckConstraint(
            "due_at IS NULL OR type = 'task'", name="activities_due_task_only"
        ),
        CheckConstraint(
            "duration_sec IS NULL OR type = 'call'",
            name="activities_duration_call_only",
        ),
        CheckConstraint(
            "outcome IS NULL OR type = 'call'", name="activities_outcome_call_only"
        ),
        CheckConstraint(
            "contact_id IS NOT NULL OR deal_id IS NOT NULL",
            name="activities_link_check",
        ),
        # Today query (FR-402): overdue → due-today for one assignee
        Index(
            "ix_activities_today",
            "tenant_id",
            "assignee_id",
            "status",
            "due_at",
            postgresql_where=text("type = 'task' AND status = 'open'"),
        ),
        Index("ix_activities_tenant_contact", "tenant_id", "contact_id"),
        Index("ix_activities_tenant_deal", "tenant_id", "deal_id"),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("workspaces.id"), nullable=False
    )
    type: Mapped[str] = mapped_column(String(8), nullable=False)
    subject: Mapped[str] = mapped_column(String(200), nullable=False)
    body: Mapped[str | None] = mapped_column(Text, nullable=True)
    status: Mapped[str | None] = mapped_column(String(5), nullable=True)
    due_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    done_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    duration_sec: Mapped[int | None] = mapped_column(Integer, nullable=True)
    outcome: Mapped[str | None] = mapped_column(String(40), nullable=True)
    assignee_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("users.id"), nullable=False
    )
    # contacts/deals belong to sibling domains — string FKs only, never imported
    contact_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("contacts.id"), nullable=True
    )
    deal_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("deals.id"), nullable=True
    )
    created_by: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("users.id"), nullable=False
    )
    deleted_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
