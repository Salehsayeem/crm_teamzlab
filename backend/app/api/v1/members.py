"""Members endpoints (FR-103/104) — owner/admin gated, tenant-scoped."""

import uuid
from collections.abc import AsyncIterator
from typing import Annotated, Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.permissions import ROLES
from app.core.responses import ApiError, ok
from app.core.tenant import TenantClaims, get_claims, tenant_session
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


def _require_valid_role(role: str) -> None:
    # T1 (P4.10): roles hit the join/role-change paths as trusted values —
    # anything off the FR-901 set is caller error, not a conflict
    if role not in ROLES:
        raise ApiError("ERR_VALIDATION", "invalid role", 400)


@router.post("/invite")
async def invite(
    body: InviteIn,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _require_role(claims, {"owner", "admin"})
    _require_valid_role(body.role)
    # T1: the join trusts the token's role, so an admin minting an owner-role
    # invite would create an owner membership around the owner-only role change
    if body.role == "owner" and claims.role != "owner":
        raise ApiError("ERR_FORBIDDEN", "only the owner may mint an owner invite", 403)
    data = await members_service.invite(session, claims.tid, body.target, body.role)
    return ok(data)


@router.post("/join")
async def join(
    body: JoinIn,
    session: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, Any]:
    data = await members_service.join(session, body.token)
    return ok(data)


@router.get("")
async def list_members(
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    # members.invite = owner/admin in the FR-901 matrix — the table these
    # roles manage; member/viewer get 403
    _require_role(claims, {"owner", "admin"})
    data = await members_service.list_members(session, claims.tid)
    return ok(data)


@router.patch("/{membership_id}/role")
async def change_role(
    membership_id: uuid.UUID,
    body: RoleIn,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _require_role(claims, {"owner"})
    _require_valid_role(body.role)  # T1/F1: same gap as InviteIn.role
    data = await members_service.change_role(
        session, claims.tid, membership_id, body.role, actor_id=claims.sub
    )
    return ok(data)


@router.post("/{membership_id}/deactivate")
async def deactivate(
    membership_id: uuid.UUID,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _require_role(claims, {"owner", "admin"})
    data = await members_service.deactivate(
        session, claims.tid, membership_id, actor_id=claims.sub
    )
    return ok(data)
