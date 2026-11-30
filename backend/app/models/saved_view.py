"""saved_views — personal list views (02_AppFlow §2 pipeline/contacts rows,
P3.8/P3.9 "filters + saved views"). Ruled server-side per user (controller,
2026-11-30): views follow the user across devices, so they live in the DB
scoped to (tenant, user) — never localStorage. query is the JSON payload the
saved-views UI stores (filters/sort/columns, 03_UI_Spec P3.8)."""

import uuid
from typing import Any

from sqlalchemy import CheckConstraint, ForeignKey, String, Uuid
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TimestampMixin, uuid_pk


class SavedView(TimestampMixin, Base):
    __tablename__ = "saved_views"
    __table_args__ = (
        CheckConstraint(
            "entity_type IN ('contacts', 'deals')", name="ck_saved_views_entity_type_check"
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    tenant_id: Mapped[uuid.UUID] = mapped_column(
        Uuid, ForeignKey("workspaces.id", ondelete="CASCADE"), nullable=False
    )
    # audit_logs actor pattern: user deletion never blocks; the orphaned row is
    # invisible to every list (owner-scoped reads) and swept with the tenant
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        Uuid, ForeignKey("users.id", ondelete="SET NULL"), nullable=True
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    entity_type: Mapped[str] = mapped_column(String(20), nullable=False)
    query: Mapped[dict[str, Any]] = mapped_column(JSONB, nullable=False)
