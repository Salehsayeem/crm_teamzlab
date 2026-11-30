"""Contact 360 timeline (FR-207) — 05_Schema §3 contract verbatim:

"Service-level UNION (no materialized view): activities ∪ messages ∪
payments ∪ deals for contact, ordered by event time, paginated by cursor."

One UNION ALL statement (no N+1; P2.10 query-count test pins it at 2).
Keyset cursor is (event_at, id) — the same urlsafe token contacts use.
Payments arrive through their dues account (payments carry no contact_id);
money leaves as text, never float (hard rule 2)."""

import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import (
    String,
    and_,
    cast,
    func,
    literal,
    or_,
    select,
    union_all,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.responses import ApiError
from app.db.repository import TenantRepository
from app.models.activities import Activity
from app.models.contacts import Contact
from app.models.dues import DuesAccount, Payment
from app.models.pipelines import Deal
from app.models.whatsapp import Message
from app.services.contacts_service import clamp_limit, decode_cursor, encode_cursor

DEFAULT_LIMIT = 25
MAX_LIMIT = 100


def _obj(**fields: Any) -> Any:
    """jsonb payload for one branch; ids/money are pre-cast to text."""
    args: list[Any] = []
    for key, value in fields.items():
        args.extend([key, value])
    return cast(func.jsonb_build_object(*args), JSONB)


def _branches(repo: TenantRepository, contact_id: uuid.UUID) -> list[Any]:
    tid = repo.tenant_id
    activity = select(
        literal("activity").label("item_type"),
        Activity.created_at.label("event_at"),
        Activity.id.label("id"),
        _obj(
            activity_type=Activity.type,
            subject=Activity.subject,
            status=Activity.status,
            due_at=Activity.due_at,
            assignee_id=cast(Activity.assignee_id, String),
        ).label("payload"),
    ).where(
        Activity.tenant_id == tid,
        Activity.contact_id == contact_id,
        Activity.deleted_at.is_(None),
    )
    message = select(
        literal("message").label("item_type"),
        func.coalesce(Message.sent_at, Message.created_at).label("event_at"),
        Message.id.label("id"),
        _obj(
            direction=Message.direction,
            body=Message.body,
            status=Message.status,
            template_name=Message.template_name,
        ).label("payload"),
    ).where(Message.tenant_id == tid, Message.contact_id == contact_id)
    # payments have no contact_id — they ride their dues account
    payment = select(
        literal("payment").label("item_type"),
        Payment.created_at.label("event_at"),
        Payment.id.label("id"),
        _obj(
            amount=cast(Payment.amount, String),
            method=Payment.method,
            paid_at=Payment.paid_at,
            note=Payment.note,
            dues_account_id=cast(DuesAccount.id, String),
        ).label("payload"),
    ).select_from(Payment).join(
        DuesAccount, DuesAccount.id == Payment.dues_account_id
    ).where(
        Payment.tenant_id == tid,
        DuesAccount.tenant_id == tid,
        DuesAccount.contact_id == contact_id,
        DuesAccount.deleted_at.is_(None),
    )
    deal = select(
        literal("deal").label("item_type"),
        Deal.created_at.label("event_at"),
        Deal.id.label("id"),
        _obj(
            title=Deal.title,
            value=cast(Deal.value, String),
            status=Deal.status,
            stage_id=cast(Deal.stage_id, String),
            pipeline_id=cast(Deal.pipeline_id, String),
        ).label("payload"),
    ).where(Deal.tenant_id == tid, Deal.contact_id == contact_id, Deal.deleted_at.is_(None))
    return [activity, message, payment, deal]


def _iso(dt: datetime | None) -> str | None:
    return dt.astimezone(timezone.utc).isoformat() if dt else None


async def contact_timeline(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    contact_id: uuid.UUID,
    *,
    limit: int = DEFAULT_LIMIT,
    cursor: str | None = None,
) -> dict[str, Any]:
    repo = TenantRepository(session, tenant_id)
    exists = await session.execute(
        repo.tenant_filter(
            Contact,
            select(Contact.id).where(Contact.id == contact_id, Contact.deleted_at.is_(None)),
        )
    )
    if exists.first() is None:
        # other tenant's contact (or deleted) — indistinguishable 404 (RLS gate)
        raise ApiError("ERR_NOT_FOUND", "contact not found", 404)
    effective = clamp_limit(limit, MAX_LIMIT)
    union_sq = union_all(*_branches(repo, contact_id)).subquery()
    stmt = select(union_sq.c.item_type, union_sq.c.event_at, union_sq.c.id, union_sq.c.payload)
    if cursor:
        ts, rid = decode_cursor(cursor)
        stmt = stmt.where(
            or_(union_sq.c.event_at < ts, and_(union_sq.c.event_at == ts, union_sq.c.id < rid))
        )
    rows = (
        await session.execute(
            stmt.order_by(union_sq.c.event_at.desc(), union_sq.c.id.desc()).limit(effective)
        )
    ).all()
    items = [
        {"id": str(row.id), "type": row.item_type, "event_at": _iso(row.event_at), **row.payload}
        for row in rows
    ]
    next_cursor = (
        encode_cursor(rows[-1].event_at, rows[-1].id) if len(rows) == effective else None
    )
    return {"items": items, "next_cursor": next_cursor}
