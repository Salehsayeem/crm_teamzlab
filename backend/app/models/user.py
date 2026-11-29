import uuid
from datetime import datetime

from sqlalchemy import Boolean, CheckConstraint, DateTime, String, Text
from sqlalchemy.dialects.postgresql import CITEXT
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base, TimestampMixin, uuid_pk


class User(TimestampMixin, Base):
    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint(
            "(phone IS NOT NULL) OR (email IS NOT NULL)",
            name="users_contact_or_phone",
        ),
        CheckConstraint("locale IN ('bn', 'en')", name="users_locale_check"),
        CheckConstraint(
            "numerals_pref IN ('latin', 'bengali')", name="users_numerals_check"
        ),
    )

    id: Mapped[uuid.UUID] = uuid_pk()
    phone: Mapped[str | None] = mapped_column(String(20), unique=True, nullable=True)
    email: Mapped[str | None] = mapped_column(CITEXT, unique=True, nullable=True)
    password_hash: Mapped[str | None] = mapped_column(Text, nullable=True)
    phone_verified: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    locale: Mapped[str] = mapped_column(String(2), nullable=False, default="bn")
    numerals_pref: Mapped[str] = mapped_column(
        String(7), nullable=False, default="latin"
    )
    is_staff: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    deleted_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
