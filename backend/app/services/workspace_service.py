"""Workspace settings (FR-905, P3.14) + the owner_onboarded wizard flag
(FR-1001, 02_AppFlow §1). Currency is locked for v1 (05_Schema §1) — there is
no update path; PATCH only touches name and owner_onboarded."""

import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.responses import ApiError
from app.models import Workspace
from app.services.limits_service import trial_active


async def _workspace(session: AsyncSession, tenant_id: uuid.UUID) -> Workspace:
    row = await session.execute(select(Workspace).where(Workspace.id == tenant_id))
    ws = row.scalar_one_or_none()
    if ws is None:
        raise ApiError("ERR_NOT_FOUND", "workspace not found", 404)
    return ws


async def get_workspace(session: AsyncSession, tenant_id: uuid.UUID) -> dict[str, Any]:
    ws = await _workspace(session, tenant_id)
    return {
        "id": str(ws.id),
        "name": ws.name,
        "currency": ws.currency,  # read-only v1 — no update path exists
        "locale_default": ws.locale_default,
        "timezone": ws.timezone,
        "plan": ws.plan,  # stored plan; the in-force plan rides /billing/subscription
        "trial_active": trial_active(ws.trial_ends_at),
        "trial_ends_at": ws.trial_ends_at.isoformat() if ws.trial_ends_at else None,
        "owner_onboarded": ws.owner_onboarded,
    }


async def update_workspace(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    *,
    name: str | None = None,
    owner_onboarded: bool | None = None,
) -> dict[str, Any]:
    ws = await _workspace(session, tenant_id)
    if name is not None:
        stripped = name.strip()
        if not stripped:
            raise ApiError("ERR_VALIDATION", "workspace name cannot be empty", 400)
        ws.name = stripped
    if owner_onboarded is not None:
        ws.owner_onboarded = owner_onboarded
    await session.flush()
    return await get_workspace(session, tenant_id)
