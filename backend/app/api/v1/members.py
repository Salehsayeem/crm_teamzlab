"""Members endpoints (FR-103/104) — owner/admin gated, tenant-scoped."""

import uuid
from collections.abc import AsyncIterator
from typing import Annotated, Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.responses import ApiError, ok
from app.core.tenant import TenantClaims, get_claims
from app.db.session import SessionLocal
from app.services import members_service

router = APIRouter(prefix="/members", tags=["members"])


class InviteIn(BaseModel):
    target: str
    role: str = "member"


class JoinIn(BaseModel):
    token: str


class RoleIn(BaseModel):
    role: str


async def get_db() -> AsyncIterator[AsyncSession]:
    async with SessionLocal() as session:
        async with session.begin():
            yield session


def _require_role(claims: TenantClaims, allowed: set[str]) -> None:
    if claims.role not in allowed:
        raise ApiError("ERR_FORBIDDEN", "insufficient role", 403)


@router.post("/invite")
async def invite(
    body: InviteIn,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, Any]:
    _require_role(claims, {"owner", "admin"})
    data = await members_service.invite(session, claims.tid, body.target, body.role)
    return ok(data)


@router.post("/join")
async def join(
    body: JoinIn,
    session: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, Any]:
    data = await members_service.join(session, body.token)
    return ok(data)


@router.patch("/{membership_id}/role")
async def change_role(
    membership_id: uuid.UUID,
    body: RoleIn,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, Any]:
    _require_role(claims, {"owner"})
    data = await members_service.change_role(
        session, claims.tid, membership_id, body.role
    )
    return ok(data)


@router.post("/{membership_id}/deactivate")
async def deactivate(
    membership_id: uuid.UUID,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, Any]:
    _require_role(claims, {"owner", "admin"})
    data = await members_service.deactivate(session, claims.tid, membership_id)
    return ok(data)
