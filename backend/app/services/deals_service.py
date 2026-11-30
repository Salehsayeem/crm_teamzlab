"""Pipelines + deals flows (FR-301..307) — P2.7/P2.8.

Won-hook seam: the dues domain (P2.12) registers a handler and the controller
wires it; this module never imports the dues domain."""

import uuid
from collections.abc import Awaitable, Callable
from datetime import date
from decimal import Decimal
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import permissions
from app.core.responses import ApiError
from app.db.base import utcnow
from app.db.repository import TenantRepository
from app.models.contacts import Contact
from app.models.pipelines import Deal, Pipeline, Stage
from app.services.contacts_service import clamp_limit, decode_cursor, encode_cursor
from app.services.limits_service import enforce_limit

MIN_STAGES = 3
MAX_STAGES = 15
DEALS_PAGE_MAX = 200
_TWO_PLACES = Decimal("0.01")

# dues domain (P2.12) registers; controller wires
on_deal_won: Callable[[dict[str, Any]], Awaitable[None]] | None = None


class DealCreateIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str = Field(min_length=1, max_length=200)
    value: Decimal = Field(
        default=Decimal("0.00"), ge=0, max_digits=14, decimal_places=2
    )
    pipeline_id: uuid.UUID
    stage_id: uuid.UUID
    owner_id: uuid.UUID | None = None
    contact_id: uuid.UUID | None = None
    source: str | None = Field(default=None, max_length=40)
    expected_close_at: date | None = None
    custom: dict[str, Any] | None = None


class DealPatch(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str | None = Field(default=None, min_length=1, max_length=200)
    value: Decimal | None = Field(
        default=None, ge=0, max_digits=14, decimal_places=2
    )
    stage_id: uuid.UUID | None = None
    status: Literal["open", "won", "lost"] | None = None
    lost_reason: str | None = Field(default=None, max_length=40)
    owner_id: uuid.UUID | None = None
    contact_id: uuid.UUID | None = None
    source: str | None = Field(default=None, max_length=40)
    expected_close_at: date | None = None
    custom: dict[str, Any] | None = None


# --- pure transition / reorder planning (table-driven tests) -------------------


def quantize_money(value: Decimal) -> Decimal:
    if isinstance(value, float):  # money rule: floats never cross this boundary
        raise TypeError("float is not money: use Decimal")
    return value.quantize(_TWO_PLACES)


def plan_transition(current: str, target: str, lost_reason: str | None) -> str:
    """'noop' | 'win' | 'lose'; closed deals are terminal (reopen rejected)."""
    if target not in ("open", "won", "lost") or current not in ("open", "won", "lost"):
        raise ApiError("ERR_VALIDATION", "unknown status", 400)
    if current == target:
        return "noop"
    if current == "open" and target == "won":
        return "win"
    if current == "open" and target == "lost":
        if lost_reason is None or not lost_reason.strip():
            raise ApiError("ERR_LOST_REASON_REQUIRED", "lost reason required", 400)
        return "lose"
    raise ApiError("ERR_INVALID_TRANSITION", "closed deals cannot change status", 409)


def plan_stage_change(status: str, current_stage: uuid.UUID, new_stage: uuid.UUID) -> str:
    """Duplicate move (same stage) is an idempotent no-op at any status."""
    if current_stage == new_stage:
        return "noop"
    if status != "open":
        raise ApiError("ERR_INVALID_TRANSITION", "closed deals cannot move stage", 409)
    return "move"


def plan_reorder(
    current_ids: set[uuid.UUID], requested: list[uuid.UUID]
) -> dict[uuid.UUID, int]:
    """1..n compact positions; reorder lists every stage exactly once."""
    if (
        len(requested) > MAX_STAGES
        or len(requested) != len(set(requested))
        or set(requested) != current_ids
    ):
        raise ApiError(
            "ERR_VALIDATION", "reorder must list each stage of the pipeline once", 400
        )
    return {sid: i + 1 for i, sid in enumerate(requested)}


def validate_stage_count(n: int) -> None:
    if not MIN_STAGES <= n <= MAX_STAGES:
        raise ApiError(
            "ERR_VALIDATION", f"pipelines carry {MIN_STAGES}..{MAX_STAGES} stages", 400
        )


def check_add_stage(existing: int) -> None:
    if existing >= MAX_STAGES:
        raise ApiError("ERR_STAGE_LIMIT", "pipeline is full at 15 stages", 409)


def check_remove_stage(existing: int) -> None:
    if existing <= MIN_STAGES:
        raise ApiError("ERR_MIN_STAGES", "pipelines keep at least 3 stages", 409)


def sample_pipeline_template() -> dict[str, Any]:
    """Onboarding default (FR-301); names are editable data, not UI copy."""
    return {
        "name": "Sales",
        "stages": [
            {"name": "New Lead", "probability": 10},
            {"name": "Contacted", "probability": 30},
            {"name": "Qualified", "probability": 50},
            {"name": "Proposal", "probability": 70},
            {"name": "Negotiation", "probability": 90},
        ],
    }


# --- serialization --------------------------------------------------------------


def _stage_dict(s: Stage) -> dict[str, Any]:
    return {
        "id": str(s.id),
        "name": s.name,
        "position": s.position,
        "probability": s.probability,
    }


def _pipeline_dict(p: Pipeline, stages: list[Stage]) -> dict[str, Any]:
    return {
        "id": str(p.id),
        "tenant_id": str(p.tenant_id),
        "name": p.name,
        "position": p.position,
        "archived_at": _iso(p.archived_at),
        "stages": [_stage_dict(s) for s in stages],
    }


def _iso(dt: Any) -> str | None:
    """UTC-normalized ISO string — DB round-trips may carry +06:00 (R-P17)."""
    from datetime import datetime, timezone

    if dt is None:
        return None
    normalized: datetime = dt.astimezone(timezone.utc)
    return normalized.isoformat()


def _deal_dict(d: Deal) -> dict[str, Any]:
    return {
        "id": str(d.id),
        "tenant_id": str(d.tenant_id),
        "title": d.title,
        "value": str(quantize_money(d.value)),  # money leaves as string, never float
        "pipeline_id": str(d.pipeline_id),
        "stage_id": str(d.stage_id),
        "status": d.status,
        "owner_id": str(d.owner_id),
        "contact_id": str(d.contact_id) if d.contact_id else None,
        "source": d.source,
        "expected_close_at": (
            d.expected_close_at.isoformat() if d.expected_close_at else None
        ),
        "closed_at": _iso(d.closed_at),
        "lost_reason": d.lost_reason,
        "custom": d.custom,
        # None until the server defaults round-trip (transient instance)
        "created_at": _iso(d.created_at),
        "updated_at": _iso(d.updated_at),
    }


def _won_payload(deal: Deal, tid: uuid.UUID) -> dict[str, Any]:
    return {
        "tenant_id": str(tid),
        "deal_id": str(deal.id),
        "title": deal.title,
        "value": str(quantize_money(deal.value)),
        "owner_id": str(deal.owner_id),
        "closed_at": _iso(deal.closed_at),
    }


# --- loaders --------------------------------------------------------------------


async def _get_pipeline(
    session: AsyncSession, tid: uuid.UUID, pipeline_id: uuid.UUID
) -> Pipeline:
    p = await session.get(Pipeline, pipeline_id)
    if p is None or p.tenant_id != tid:
        raise ApiError("ERR_NOT_FOUND", "pipeline not found", 404)
    return p


async def _pipeline_stages(
    session: AsyncSession, tid: uuid.UUID, pipeline_id: uuid.UUID
) -> list[Stage]:
    repo = TenantRepository(session, tid)
    stmt = (
        repo.tenant_filter(Stage, select(Stage))
        .where(Stage.pipeline_id == pipeline_id)
        .order_by(Stage.position)
    )
    return list((await session.execute(stmt)).scalars())


# --- pipelines (P2.7) ------------------------------------------------------------


async def create_pipeline(
    session: AsyncSession,
    tid: uuid.UUID,
    name: str,
    stages: list[dict[str, Any]],
) -> dict[str, Any]:
    await enforce_limit(session, tid, "pipelines")  # FR-902, BRS §6 (covers sample pipeline)
    validate_stage_count(len(stages))
    p = Pipeline(tenant_id=tid, name=name, position=0)
    session.add(p)
    await session.flush()
    out: list[Stage] = []
    for i, s in enumerate(stages):
        st = Stage(
            tenant_id=tid,
            pipeline_id=p.id,
            name=s["name"],
            position=i + 1,
            probability=int(s.get("probability", 0)),
        )
        session.add(st)
        out.append(st)
    await session.flush()
    return _pipeline_dict(p, out)


async def list_pipelines(session: AsyncSession, tid: uuid.UUID) -> list[dict[str, Any]]:
    repo = TenantRepository(session, tid)
    stmt = (
        repo.tenant_filter(Pipeline, select(Pipeline))
        .where(Pipeline.archived_at.is_(None))
        .order_by(Pipeline.position, Pipeline.created_at)
    )
    pipelines = list((await session.execute(stmt)).scalars())
    return [await _with_stages(session, tid, p) for p in pipelines]


async def _with_stages(
    session: AsyncSession, tid: uuid.UUID, p: Pipeline
) -> dict[str, Any]:
    return _pipeline_dict(p, await _pipeline_stages(session, tid, p.id))


async def rename_pipeline(
    session: AsyncSession, tid: uuid.UUID, pipeline_id: uuid.UUID, name: str
) -> dict[str, Any]:
    p = await _get_pipeline(session, tid, pipeline_id)
    p.name = name
    await session.flush()
    return _pipeline_dict(p, await _pipeline_stages(session, tid, p.id))


async def add_stage(
    session: AsyncSession,
    tid: uuid.UUID,
    pipeline_id: uuid.UUID,
    name: str,
    probability: int,
) -> dict[str, Any]:
    p = await _get_pipeline(session, tid, pipeline_id)
    stages = await _pipeline_stages(session, tid, p.id)
    check_add_stage(len(stages))
    s = Stage(
        tenant_id=tid,
        pipeline_id=p.id,
        name=name,
        position=len(stages) + 1,
        probability=probability,
    )
    session.add(s)
    await session.flush()
    stages.append(s)
    return _pipeline_dict(p, stages)


async def remove_stage(
    session: AsyncSession,
    tid: uuid.UUID,
    pipeline_id: uuid.UUID,
    stage_id: uuid.UUID,
) -> dict[str, Any]:
    p = await _get_pipeline(session, tid, pipeline_id)
    stages = await _pipeline_stages(session, tid, p.id)
    stage = next((s for s in stages if s.id == stage_id), None)
    if stage is None:
        raise ApiError("ERR_NOT_FOUND", "stage not found", 404)
    check_remove_stage(len(stages))
    # any deal (open or closed) keeps the FK — block removal while referenced
    res = await session.execute(
        select(func.count())
        .select_from(Deal)
        .where(Deal.stage_id == stage_id, Deal.deleted_at.is_(None))
    )
    if int(res.scalar_one()):
        raise ApiError("ERR_STAGE_IN_USE", "stage still has deals", 409)
    await session.delete(stage)
    await session.flush()
    stages.remove(stage)
    return _pipeline_dict(p, stages)


async def reorder_stages(
    session: AsyncSession,
    tid: uuid.UUID,
    pipeline_id: uuid.UUID,
    stage_ids: list[uuid.UUID],
) -> dict[str, Any]:
    """One transaction (the request's tenant_session txn); gaps allowed by design."""
    p = await _get_pipeline(session, tid, pipeline_id)
    stages = await _pipeline_stages(session, tid, p.id)
    positions = plan_reorder({s.id for s in stages}, list(stage_ids))
    for s in stages:
        s.position = positions[s.id]
    await session.flush()
    stages.sort(key=lambda s: s.position)
    return _pipeline_dict(p, stages)


async def create_sample_pipeline(
    session: AsyncSession, tid: uuid.UUID
) -> dict[str, Any]:
    tpl = sample_pipeline_template()
    return await create_pipeline(session, tid, tpl["name"], tpl["stages"])


# --- deals (P2.8) -----------------------------------------------------------------


async def create_deal(
    session: AsyncSession,
    tid: uuid.UUID,
    actor_id: uuid.UUID,
    role: str,
    body: DealCreateIn,
) -> dict[str, Any]:
    p = await _get_pipeline(session, tid, body.pipeline_id)
    stage = await session.get(Stage, body.stage_id)
    if stage is None or stage.tenant_id != tid or stage.pipeline_id != p.id:
        raise ApiError("ERR_STAGE_MISMATCH", "stage must belong to the deal pipeline", 400)
    if body.contact_id is not None and not await _valid_contact(session, tid, body.contact_id):
        raise ApiError("ERR_NOT_FOUND", "contact not found", 404)
    owner = actor_id if role == "member" else (body.owner_id or actor_id)
    deal = Deal(
        tenant_id=tid,
        title=body.title,
        value=quantize_money(body.value),
        pipeline_id=p.id,
        stage_id=stage.id,
        status="open",
        owner_id=owner,
        contact_id=body.contact_id,
        source=body.source,
        expected_close_at=body.expected_close_at,
        custom=body.custom if body.custom is not None else {},
        created_by=actor_id,
    )
    session.add(deal)
    await session.flush()
    return _deal_dict(deal)


async def get_deal(
    session: AsyncSession,
    tid: uuid.UUID,
    role: str,
    sub: uuid.UUID,
    deal_id: uuid.UUID,
) -> dict[str, Any]:
    deal = await session.get(Deal, deal_id)
    if deal is None or deal.tenant_id != tid or deal.deleted_at is not None:
        raise ApiError("ERR_NOT_FOUND", "deal not found", 404)
    if not permissions.can_view_deal(role, deal.owner_id == sub):
        raise ApiError("ERR_FORBIDDEN", "not your deal", 403)
    return _deal_dict(deal)


async def list_deals(
    session: AsyncSession,
    tid: uuid.UUID,
    role: str,
    sub: uuid.UUID,
    pipeline_id: uuid.UUID | None = None,
    stage_id: uuid.UUID | None = None,
    owner_id: uuid.UUID | None = None,
    status: str | None = None,
    min_value: Decimal | None = None,
    max_value: Decimal | None = None,
    limit: int = DEALS_PAGE_MAX,
    cursor: str | None = None,
) -> dict[str, Any]:
    if status is not None and status not in ("open", "won", "lost"):
        raise ApiError("ERR_VALIDATION", "unknown status", 400)
    repo = TenantRepository(session, tid)
    stmt = repo.tenant_filter(Deal, select(Deal)).where(Deal.deleted_at.is_(None))
    if pipeline_id is not None:
        stmt = stmt.where(Deal.pipeline_id == pipeline_id)
    if stage_id is not None:
        stmt = stmt.where(Deal.stage_id == stage_id)
    if role == "member":  # FR-901: member sees assigned deals only
        stmt = stmt.where(Deal.owner_id == sub)
    elif owner_id is not None:
        stmt = stmt.where(Deal.owner_id == owner_id)
    if status is not None:
        stmt = stmt.where(Deal.status == status)
    if min_value is not None:
        stmt = stmt.where(Deal.value >= min_value)
    if max_value is not None:
        stmt = stmt.where(Deal.value <= max_value)
    # keyset cursor, contacts pattern — default page keeps the full-board
    # behavior the Kanban relies on (04_TRD §5 virtualization is client-side)
    effective = clamp_limit(limit, DEALS_PAGE_MAX)
    stmt = stmt.order_by(Deal.created_at.desc(), Deal.id.desc())
    if cursor:
        ts, rid = decode_cursor(cursor)
        stmt = stmt.where(
            or_(Deal.created_at < ts, and_(Deal.created_at == ts, Deal.id < rid))
        )
    rows = (await session.execute(stmt.limit(effective))).scalars().all()
    items = [_deal_dict(d) for d in rows]
    next_cursor = (
        encode_cursor(rows[-1].created_at, rows[-1].id) if len(rows) == effective else None
    )
    return {"items": items, "next_cursor": next_cursor}


async def _valid_contact(session: AsyncSession, tid: uuid.UUID, contact_id: uuid.UUID) -> bool:
    row = await session.execute(
        select(Contact.id).where(Contact.id == contact_id, Contact.tenant_id == tid)
    )
    return row.scalar() is not None


async def update_deal(
    session: AsyncSession,
    tid: uuid.UUID,
    role: str,
    sub: uuid.UUID,
    deal_id: uuid.UUID,
    patch: DealPatch,
) -> dict[str, Any]:
    # callers may pass str or UUID — normalize once (uuid.UUID rejects garbage)
    tid = uuid.UUID(str(tid))
    sub = uuid.UUID(str(sub))
    deal = await session.get(Deal, deal_id)
    if deal is None or deal.tenant_id != tid or deal.deleted_at is not None:
        raise ApiError("ERR_NOT_FOUND", "deal not found", 404)
    if role == "member" and deal.owner_id != sub:
        raise ApiError("ERR_FORBIDDEN", "not your deal", 403)
    if patch.stage_id is not None:
        action = plan_stage_change(deal.status, deal.stage_id, patch.stage_id)
        if action == "move":
            stage = await session.get(Stage, patch.stage_id)
            if stage is None or stage.tenant_id != tid or stage.pipeline_id != deal.pipeline_id:
                raise ApiError(
                    "ERR_STAGE_MISMATCH", "stage must belong to the deal pipeline", 400
                )
            deal.stage_id = patch.stage_id
    target = patch.status if patch.status is not None else deal.status
    transition = plan_transition(deal.status, target, patch.lost_reason)
    if transition == "win":
        deal.status = "won"
        if deal.closed_at is None:
            deal.closed_at = utcnow()
        if on_deal_won is not None:
            await on_deal_won(_won_payload(deal, tid))
    elif transition == "lose":
        deal.status = "lost"
        deal.lost_reason = patch.lost_reason
        if deal.closed_at is None:
            deal.closed_at = utcnow()
    if patch.title is not None:
        deal.title = patch.title
    if patch.value is not None:
        deal.value = quantize_money(patch.value)
    if patch.owner_id is not None:
        if role == "member" and patch.owner_id != sub:
            raise ApiError("ERR_FORBIDDEN", "members cannot reassign deals", 403)
        deal.owner_id = patch.owner_id
    if patch.contact_id is not None:
        if not await _valid_contact(session, tid, patch.contact_id):
            raise ApiError("ERR_NOT_FOUND", "contact not found", 404)
        deal.contact_id = patch.contact_id
    if patch.source is not None:
        deal.source = patch.source
    if patch.expected_close_at is not None:
        deal.expected_close_at = patch.expected_close_at
    if patch.custom is not None:
        deal.custom = patch.custom
    await session.flush()
    return _deal_dict(deal)


async def delete_deal(
    session: AsyncSession,
    tid: uuid.UUID,
    role: str,
    sub: uuid.UUID,
    deal_id: uuid.UUID,
) -> dict[str, Any]:
    deal = await session.get(Deal, deal_id)
    if deal is None or deal.tenant_id != tid or deal.deleted_at is not None:
        raise ApiError("ERR_NOT_FOUND", "deal not found", 404)
    if role == "member" and deal.owner_id != sub:
        raise ApiError("ERR_FORBIDDEN", "not your deal", 403)
    deal.deleted_at = utcnow()  # soft delete (05_Schema §1)
    await session.flush()
    return {"id": str(deal.id), "deleted": True}
