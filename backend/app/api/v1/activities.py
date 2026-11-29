"""Activities endpoints (FR-401/402/404) — permission-gated, tenant-scoped."""

import uuid
from datetime import datetime, timezone
from typing import Annotated, Any

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.permissions import allowed
from app.core.responses import ApiError, ok
from app.core.tenant import TenantClaims, get_claims, tenant_session
from app.services import activities_service
from app.services.activities_service import ActivityIn, ActivityUpdate

router = APIRouter(prefix="/activities", tags=["activities"])


def _gate_any(claims: TenantClaims, actions: tuple[str, ...]) -> None:
    """FR-901: passes when the role holds ANY of `actions`. Id-based ops use
    OR-gates because every matrix role holds both contacts/deals perms or
    neither; create gates on the specific link (contact-linked → contacts.write)."""
    if not any(allowed(claims.role, action) for action in actions):
        raise ApiError("ERR_FORBIDDEN", "insufficient permissions", 403)


def _now() -> datetime:
    return datetime.now(timezone.utc)


@router.post("")
async def create_activity(
    body: ActivityIn,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate_any(claims, ("contacts.write",) if body.contact_id else ("deals.write",))
    return ok(await activities_service.create(session, claims.tid, claims.sub, body))


@router.get("/today")
async def today(
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate_any(claims, ("contacts.read", "deals.read"))
    return ok(await activities_service.today(session, claims.tid, claims.sub, _now()))


@router.get("/{activity_id}")
async def get_activity(
    activity_id: uuid.UUID,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate_any(claims, ("contacts.read", "deals.read"))
    return ok(await activities_service.get(session, claims.tid, activity_id))


@router.patch("/{activity_id}")
async def update_activity(
    activity_id: uuid.UUID,
    body: ActivityUpdate,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate_any(claims, ("contacts.write", "deals.write"))
    return ok(
        await activities_service.update(session, claims.tid, activity_id, body)
    )


@router.delete("/{activity_id}")
async def delete_activity(
    activity_id: uuid.UUID,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate_any(claims, ("contacts.write", "deals.write"))
    return ok(await activities_service.delete(session, claims.tid, activity_id))


@router.post("/{activity_id}/done")
async def done_activity(
    activity_id: uuid.UUID,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate_any(claims, ("contacts.write", "deals.write"))
    return ok(await activities_service.done(session, claims.tid, activity_id))


@router.post("/{activity_id}/undo")
async def undo_activity(
    activity_id: uuid.UUID,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate_any(claims, ("contacts.write", "deals.write"))
    return ok(await activities_service.undo(session, claims.tid, activity_id))
