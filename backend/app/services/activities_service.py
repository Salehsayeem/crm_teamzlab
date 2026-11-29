"""Activities (FR-401/402/404): tasks CRUD + done/undo, calls, notes, and the
single-query Today list (04_TRD §5 no-N+1 — asserted in tests)."""

import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Literal, cast

from pydantic import BaseModel, Field
from sqlalchemy import Select, case, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.responses import ApiError
from app.db.repository import TenantRepository
from app.models.activities import Activity

# shortcut: Bangladesh is fixed UTC+6 (no DST since 2009) and the v1 workspace
# timezone is locked to Asia/Dhaka; a per-workspace tz would need a second
# query (breaking the single-query Today budget) or a JWT claim — revisit M4.
DHAKA = timezone(timedelta(hours=6))


class ActivityIn(BaseModel):
    type: Literal["task", "call", "note", "meeting"]
    subject: str = Field(min_length=1, max_length=200)
    body: str | None = None
    due_at: datetime | None = None
    duration_sec: int | None = Field(default=None, ge=0)
    outcome: str | None = Field(default=None, max_length=40)
    assignee_id: uuid.UUID | None = None
    contact_id: uuid.UUID | None = None
    deal_id: uuid.UUID | None = None


class ActivityUpdate(BaseModel):
    subject: str | None = Field(default=None, min_length=1, max_length=200)
    body: str | None = None
    due_at: datetime | None = None
    duration_sec: int | None = Field(default=None, ge=0)
    outcome: str | None = Field(default=None, max_length=40)
    assignee_id: uuid.UUID | None = None
    contact_id: uuid.UUID | None = None
    deal_id: uuid.UUID | None = None


def _now() -> datetime:
    return datetime.now(timezone.utc)


def day_end_utc(now: datetime) -> datetime:
    """FR-402 'today' boundary: next midnight in Dhaka, as a UTC instant."""
    local = now.astimezone(DHAKA)
    end_local = (local + timedelta(days=1)).replace(
        hour=0, minute=0, second=0, microsecond=0
    )
    return end_local.astimezone(timezone.utc)


def validate_fields(
    type_: str,
    *,
    due_at: datetime | None,
    duration_sec: int | None,
    outcome: str | None,
) -> None:
    """05_Schema: due_at is tasks-only; duration_sec/outcome calls-only."""
    if type_ != "task" and due_at is not None:
        raise ApiError("ERR_TASK_FIELDS", "due_at applies to tasks only", 422)
    if type_ != "call" and (duration_sec is not None or outcome is not None):
        raise ApiError(
            "ERR_CALL_FIELDS", "duration_sec/outcome apply to calls only", 422
        )


def validate_link(contact_id: uuid.UUID | None, deal_id: uuid.UUID | None) -> None:
    if contact_id is None and deal_id is None:
        raise ApiError(
            "ERR_LINK_REQUIRED", "an activity needs a contact or a deal", 422
        )


def decide_done(
    type_: str, status: str | None, now: datetime
) -> tuple[str, datetime | None]:
    """('set', done_at) on open→done; ('noop', None) when already done —
    one-tap Done is idempotent for optimistic-UI double-taps (FR-402)."""
    if type_ != "task":
        raise ApiError("ERR_NOT_TASK", "only tasks can be done or undone", 409)
    if status == "done":
        return "noop", None
    return "set", now


def decide_undo(type_: str, status: str | None) -> tuple[str, None]:
    if type_ != "task":
        raise ApiError("ERR_NOT_TASK", "only tasks can be done or undone", 409)
    return ("set", None) if status == "done" else ("noop", None)


def _aware(due_at: datetime | None) -> None:
    if due_at is not None and due_at.tzinfo is None:
        raise ApiError("ERR_VALIDATION", "due_at must be timezone-aware", 422)


def _serialize(a: Activity) -> dict[str, Any]:
    def _iso(dt: datetime | None) -> str | None:
        return dt.isoformat() if dt is not None else None

    return {
        "id": str(a.id),
        "tenant_id": str(a.tenant_id),
        "type": a.type,
        "subject": a.subject,
        "body": a.body,
        "status": a.status,
        "due_at": _iso(a.due_at),
        "done_at": _iso(a.done_at),
        "duration_sec": a.duration_sec,
        "outcome": a.outcome,
        "assignee_id": str(a.assignee_id),
        "contact_id": str(a.contact_id) if a.contact_id is not None else None,
        "deal_id": str(a.deal_id) if a.deal_id is not None else None,
        "created_by": str(a.created_by),
        "created_at": _iso(a.created_at),
        "updated_at": _iso(a.updated_at),
    }


async def _get(
    session: AsyncSession, tenant_id: uuid.UUID, activity_id: uuid.UUID
) -> Activity:
    repo = TenantRepository(session, tenant_id)
    stmt = repo.tenant_filter(
        Activity,
        select(Activity).where(
            Activity.id == activity_id,
            Activity.deleted_at.is_(None),
        ),
    )
    row = (await session.execute(stmt)).scalar_one_or_none()
    if row is None:
        raise ApiError("ERR_NOT_FOUND", "activity not found", 404)
    return cast(Activity, row)


async def create(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    user_id: uuid.UUID,
    payload: ActivityIn,
) -> dict[str, Any]:
    validate_link(payload.contact_id, payload.deal_id)
    validate_fields(
        payload.type,
        due_at=payload.due_at,
        duration_sec=payload.duration_sec,
        outcome=payload.outcome,
    )
    _aware(payload.due_at)
    activity = Activity(
        tenant_id=tenant_id,
        type=payload.type,
        subject=payload.subject,
        body=payload.body,
        status="open" if payload.type == "task" else None,
        due_at=payload.due_at,
        duration_sec=payload.duration_sec,
        outcome=payload.outcome,
        assignee_id=payload.assignee_id or user_id,
        contact_id=payload.contact_id,
        deal_id=payload.deal_id,
        created_by=user_id,
    )
    session.add(activity)
    await session.flush()
    return _serialize(activity)


async def get(
    session: AsyncSession, tenant_id: uuid.UUID, activity_id: uuid.UUID
) -> dict[str, Any]:
    return _serialize(await _get(session, tenant_id, activity_id))


async def update(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    activity_id: uuid.UUID,
    patch: ActivityUpdate,
) -> dict[str, Any]:
    activity = await _get(session, tenant_id, activity_id)
    nullable = {"body", "due_at", "duration_sec", "outcome", "contact_id", "deal_id"}
    changes = {
        key: value
        for key, value in patch.model_dump(exclude_unset=True).items()
        if value is not None or key in nullable
    }
    if "due_at" in changes:
        _aware(changes["due_at"])
    validate_fields(
        activity.type,
        due_at=changes.get("due_at", activity.due_at),
        duration_sec=changes.get("duration_sec", activity.duration_sec),
        outcome=changes.get("outcome", activity.outcome),
    )
    validate_link(
        changes.get("contact_id", activity.contact_id),
        changes.get("deal_id", activity.deal_id),
    )
    for key, value in changes.items():
        setattr(activity, key, value)
    await session.flush()
    return _serialize(activity)


async def delete(
    session: AsyncSession, tenant_id: uuid.UUID, activity_id: uuid.UUID
) -> dict[str, Any]:
    activity = await _get(session, tenant_id, activity_id)
    activity.deleted_at = _now()  # soft delete only (05_Schema §1)
    return {"id": str(activity.id), "deleted": True}


async def done(
    session: AsyncSession, tenant_id: uuid.UUID, activity_id: uuid.UUID
) -> dict[str, Any]:
    activity = await _get(session, tenant_id, activity_id)
    action, done_at = decide_done(activity.type, activity.status, _now())
    if action == "set":
        activity.status = "done"
        activity.done_at = done_at
    return _serialize(activity)


async def undo(
    session: AsyncSession, tenant_id: uuid.UUID, activity_id: uuid.UUID
) -> dict[str, Any]:
    activity = await _get(session, tenant_id, activity_id)
    action, _cleared = decide_undo(activity.type, activity.status)
    if action == "set":
        activity.status = "open"
        activity.done_at = None
    return _serialize(activity)


def today_stmt(
    repo: TenantRepository, user_id: uuid.UUID, now: datetime
) -> Select[Any]:
    """FR-401/402: my open tasks, overdue first then due-today, each section by
    due_at — ONE statement; query-count test pins it (04_TRD §5)."""
    overdue = case((Activity.due_at < now, 0), else_=1)
    return (
        repo.tenant_filter(Activity, select(Activity))
        .where(
            Activity.deleted_at.is_(None),
            Activity.type == "task",
            Activity.status == "open",
            Activity.assignee_id == user_id,
            Activity.due_at < day_end_utc(now),
        )
        .order_by(overdue, Activity.due_at)
    )


def _overdue(a: Activity, now: datetime) -> bool:
    return a.due_at is not None and a.due_at < now


async def today(
    session: AsyncSession, tenant_id: uuid.UUID, user_id: uuid.UUID, now: datetime
) -> list[dict[str, Any]]:
    repo = TenantRepository(session, tenant_id)
    rows = (await session.execute(today_stmt(repo, user_id, now))).scalars().all()
    return [{**_serialize(a), "overdue": _overdue(a, now)} for a in rows]
