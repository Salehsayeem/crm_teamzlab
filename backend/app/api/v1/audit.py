"""Audit query API (P2.15) — audit.read is owner-only (FR-901 matrix)."""

from datetime import datetime
from typing import Annotated, Any

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.permissions import allowed
from app.core.responses import ApiError, ok
from app.core.tenant import TenantClaims, get_claims, tenant_session
from app.services import audit_service

router = APIRouter(prefix="/audit", tags=["audit"])


@router.get("")
async def list_audit_events(
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
    limit: int | None = None,
    cursor: str | None = None,
    action: str | None = None,
    since: datetime | None = None,
    until: datetime | None = None,
) -> dict[str, Any]:
    if not allowed(claims.role, "audit.read"):
        raise ApiError("ERR_FORBIDDEN", "audit log is owner-only", 403)
    return ok(
        await audit_service.list_events(
            session,
            claims.tid,
            limit=limit,
            cursor=cursor,
            action=action,
            since=since,
            until=until,
        )
    )
