"""Dashboard endpoint (FR-801/802) — the Home payload: 4 KPIs + one funnel,
each aggregate a single statement (04_TRD §5). Tenant comes only from the
JWT tid via tenant_session; gate per FR-901 matrix (deals.read → viewer+).
Not wired into app.main — the controller mounts it (wave-1 pattern)."""

import uuid
from datetime import datetime, timezone
from typing import Annotated, Any

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.responses import ApiError, ok
from app.core.tenant import TenantClaims, get_claims, tenant_session
from app.services import dashboard_service

router = APIRouter(prefix="/dashboard", tags=["dashboard"])


@router.get("")
async def get_dashboard(
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    if not dashboard_service.can_read_dashboard(claims.role):
        raise ApiError("ERR_FORBIDDEN", "insufficient role", 403)
    return ok(
        await dashboard_service.dashboard(
            session,
            uuid.UUID(str(claims.tid)),
            claims.role,
            uuid.UUID(str(claims.sub)),
            datetime.now(timezone.utc),
        )
    )
