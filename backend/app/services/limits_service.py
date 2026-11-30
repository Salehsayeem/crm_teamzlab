"""Plan limits (BRS §6, FR-902/904): caps for seats/contacts/pipelines and the
14-day Pro trial. Enforced server-side at creation paths (members invite,
create_contact, import worker, create_pipeline).

Counts cache for 60s through get_ttl_store() (core/stores.py): the first hit
in a window recomputes from the DB, later hits serve the cached value — the
Redis store (lands with messaging) makes the window shared across workers."""

import uuid
from datetime import datetime, timezone
from typing import Any, Awaitable, Callable

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.responses import ApiError
from app.core.stores import get_ttl_store
from app.db.repository import TenantRepository
from app.models import Contact, Pipeline, UserMembership, Workspace
from app.models.billing import Subscription

CACHE_TTL = 60  # seconds — cap decisions may lag reality by this much (R-E7)

# BRS §6; None = unlimited. Unknown plans fall back to Free (deny-safe, R-E4).
LIMITS: dict[str, dict[str, int | None]] = {
    "free": {"users": 2, "contacts": 250, "pipelines": 1},
    "starter": {"users": 5, "contacts": None, "pipelines": None},
    "pro": {"users": None, "contacts": None, "pipelines": None},
    "business": {"users": None, "contacts": None, "pipelines": None},
}
TRIAL_PLAN = "pro"  # FR-904: 14-day trial = Pro features

_MODELS: dict[str, Any] = {"contacts": Contact, "pipelines": Pipeline}
_LIVE: dict[str, Any] = {
    "contacts": Contact.deleted_at.is_(None),  # R-E5: live rows only
    "pipelines": Pipeline.archived_at.is_(None),
}
_LIMIT_ERRORS: dict[str, str] = {
    "contacts": "ERR_CONTACT_LIMIT",
    "pipelines": "ERR_PIPELINE_LIMIT",
}
_LIMIT_MESSAGES: dict[str, str] = {
    "contacts": "contact limit reached for the plan",
    "pipelines": "pipeline limit reached for the plan",
}

_cache: dict[str, int] = {}


def trial_active(trial_ends_at: datetime | None, now: datetime | None = None) -> bool:
    """Trial runs while trial_ends_at is in the future (None = no trial)."""
    if trial_ends_at is None:
        return False
    return trial_ends_at > (now if now is not None else datetime.now(timezone.utc))


def effective_plan(plan: str, trial_ends_at: datetime | None, now: datetime | None = None) -> str:
    return TRIAL_PLAN if trial_active(trial_ends_at, now) else (plan or "free")


async def subscription_plan(session: AsyncSession, tenant_id: uuid.UUID) -> str | None:
    """Billing seam (P2.16, R-B1): an active/trialing subscription overrides
    the workspace plan; None → fall back to the trial_ends_at seam."""
    repo = TenantRepository(session, tenant_id)
    row = await session.execute(
        repo.tenant_filter(
            Subscription,
            select(Subscription)
            .where(Subscription.status.in_(("active", "trialing")))
            .order_by(Subscription.created_at.desc(), Subscription.id.desc())
            .limit(1),
        )
    )
    found: Subscription | None = row.scalars().first()
    return found.plan if found is not None else None


def limit_for(plan: str, resource: str) -> int | None:
    return LIMITS.get(plan, LIMITS["free"]).get(resource)


async def cached_count(key: str, fetch: Callable[[], Awaitable[int]]) -> int:
    """TTL-gated count: hit() == 1 means first call in the window → recompute."""
    if get_ttl_store().hit(key, CACHE_TTL) > 1 and key in _cache:
        return _cache[key]
    count = await fetch()
    _cache[key] = count
    return count


async def enforce_limit(session: AsyncSession, tenant_id: uuid.UUID, resource: str) -> None:
    """Raise 403 when the workspace's (trial-aware) plan cap is reached."""
    res = await session.execute(select(Workspace).where(Workspace.id == tenant_id))
    ws = res.scalar_one_or_none()
    plan = "free"
    if ws is not None:
        # billing seam (P2.16, R-B1): a paid subscription beats the trial clock
        plan = (await subscription_plan(session, tenant_id)) or effective_plan(
            ws.plan, ws.trial_ends_at
        )
    limit = limit_for(plan, resource)
    if limit is None:
        return
    repo = TenantRepository(session, tenant_id)
    model = _MODELS[resource]
    stmt = repo.tenant_filter(model, select(func.count()).select_from(model)).where(
        _LIVE[resource]
    )

    async def fetch() -> int:
        row = await session.execute(stmt)
        return int(row.scalar_one())

    count = await cached_count(f"limits:{tenant_id}:{resource}:{plan}", fetch)
    if count >= limit:
        raise ApiError(_LIMIT_ERRORS[resource], _LIMIT_MESSAGES[resource], 403)


async def usage(session: AsyncSession, tenant_id: uuid.UUID) -> dict[str, Any]:
    """Current (trial-aware) plan + live counts vs caps — GET
    /billing/subscription (P3.15). Counts ride the same 60s TTL cache as
    enforce_limit (same keys). Limits are None when unlimited."""
    res = await session.execute(select(Workspace).where(Workspace.id == tenant_id))
    ws = res.scalar_one_or_none()
    if ws is None:
        raise ApiError("ERR_NOT_FOUND", "workspace not found", 404)
    # billing seam (P2.16, R-B1): a paid subscription beats the trial clock
    plan = (await subscription_plan(session, tenant_id)) or effective_plan(
        ws.plan, ws.trial_ends_at
    )
    repo = TenantRepository(session, tenant_id)
    counts: dict[str, int] = {}
    for resource, model in _MODELS.items():
        stmt = repo.tenant_filter(model, select(func.count()).select_from(model)).where(
            _LIVE[resource]
        )

        async def fetch(stmt: Any = stmt) -> int:
            row = await session.execute(stmt)
            return int(row.scalar_one())

        counts[resource] = await cached_count(
            f"limits:{tenant_id}:{resource}:{plan}", fetch
        )
    seats_row = await session.execute(
        select(func.count())
        .select_from(UserMembership)
        .where(
            UserMembership.tenant_id == tenant_id,
            UserMembership.deactivated_at.is_(None),
        )
    )
    counts["seats"] = int(seats_row.scalar_one())
    return {
        "plan": plan,
        "trial_active": trial_active(ws.trial_ends_at),
        "trial_ends_at": ws.trial_ends_at.isoformat() if ws.trial_ends_at else None,
        "usage": {
            # seats cap comes from LIMITS["users"] (same table the invite gate reads)
            key: {"used": counts[key], "limit": limit_for(plan, limits_key)}
            for key, limits_key in (
                ("contacts", "contacts"),
                ("pipelines", "pipelines"),
                ("seats", "users"),
            )
        },
    }
