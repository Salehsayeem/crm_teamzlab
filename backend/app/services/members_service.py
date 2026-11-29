"""Members flows (FR-103/104): invite, join, role change, deactivate.

Seat limits are the Phase-1 stub (BRS §6); the cached limits service
lands with P2.9."""

import uuid
from datetime import datetime, timezone
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.responses import ApiError
from app.core.security import create_invite_token, decode_invite_token
from app.models import User, UserMembership, Workspace

PLAN_USER_LIMITS: dict[str, int | None] = {
    "free": 2,
    "starter": 5,
    "pro": None,  # unlimited
    "business": None,  # unlimited
}


def can_add_user(plan: str, active_members: int) -> bool:
    """Seat-limit stub (BRS §6); P2.9 replaces with the limits service."""
    limit = PLAN_USER_LIMITS.get(plan, PLAN_USER_LIMITS["free"])
    return limit is None or active_members < limit


def _now() -> datetime:
    return datetime.now(timezone.utc)


async def _workspace(session: AsyncSession, tenant_id: uuid.UUID) -> Workspace:
    res = await session.execute(select(Workspace).where(Workspace.id == tenant_id))
    ws = res.scalar_one_or_none()
    if ws is None:
        raise ApiError("ERR_NOT_FOUND", "workspace not found", 404)
    return ws


async def _active_member_count(session: AsyncSession, tenant_id: uuid.UUID) -> int:
    res = await session.execute(
        select(func.count())
        .select_from(UserMembership)
        .where(
            UserMembership.tenant_id == tenant_id,
            UserMembership.deactivated_at.is_(None),
        )
    )
    return int(res.scalar_one())


async def invite(
    session: AsyncSession, tenant_id: uuid.UUID, target: str, role: str
) -> dict[str, Any]:
    ws = await _workspace(session, tenant_id)
    active = await _active_member_count(session, tenant_id)
    if not can_add_user(ws.plan, active):
        raise ApiError("ERR_SEAT_LIMIT", "plan seat limit reached", 403)
    existing_user = await session.execute(
        select(User).where(
            (User.phone == target) | (User.email == target),
            User.deleted_at.is_(None),
        )
    )
    user = existing_user.scalar_one_or_none()
    if user is not None:
        already = await session.execute(
            select(UserMembership).where(
                UserMembership.tenant_id == tenant_id,
                UserMembership.user_id == user.id,
            )
        )
        if already.scalar_one_or_none() is not None:
            raise ApiError("ERR_ALREADY_MEMBER", "already a member", 409)
    token = create_invite_token(tid=tenant_id, role=role, target=target)
    return {"invite_token": token, "role": role}


async def join(session: AsyncSession, token: str) -> dict[str, Any]:
    claims = decode_invite_token(token)
    tenant_id = uuid.UUID(str(claims["tid"]))
    target = str(claims["target"])
    role = str(claims["role"])
    res = await session.execute(
        select(User).where(
            ((User.phone == target) | (User.email == target)),
            User.deleted_at.is_(None),
        )
    )
    user = res.scalar_one_or_none()
    if user is None:
        user = User(
            phone=target if target.startswith("+") else None,
            email=None if target.startswith("+") else target,
        )
        session.add(user)
        await session.flush()
    dup = await session.execute(
        select(UserMembership).where(
            UserMembership.tenant_id == tenant_id,
            UserMembership.user_id == user.id,
        )
    )
    if dup.scalar_one_or_none() is not None:
        raise ApiError("ERR_ALREADY_MEMBER", "already a member", 409)
    membership = UserMembership(
        tenant_id=tenant_id, user_id=user.id, role=role, joined_at=_now()
    )
    session.add(membership)
    await session.flush()
    return {
        "membership_id": str(membership.id),
        "workspace_id": str(tenant_id),
        "role": role,
    }


async def change_role(
    session: AsyncSession, tenant_id: uuid.UUID, membership_id: uuid.UUID, new_role: str
) -> dict[str, Any]:
    res = await session.execute(
        select(UserMembership).where(UserMembership.id == membership_id)
    )
    m = res.scalar_one_or_none()
    if m is None or m.tenant_id != tenant_id:
        raise ApiError("ERR_NOT_FOUND", "membership not found", 404)
    if m.role == "owner":
        raise ApiError("ERR_FORBIDDEN", "cannot change the owner role", 403)
    m.role = new_role
    return {"membership_id": str(m.id), "role": new_role}


async def deactivate(
    session: AsyncSession, tenant_id: uuid.UUID, membership_id: uuid.UUID
) -> dict[str, Any]:
    res = await session.execute(
        select(UserMembership).where(UserMembership.id == membership_id)
    )
    m = res.scalar_one_or_none()
    if m is None or m.tenant_id != tenant_id:
        raise ApiError("ERR_NOT_FOUND", "membership not found", 404)
    if m.role == "owner":
        raise ApiError("ERR_FORBIDDEN", "cannot deactivate the owner", 403)
    m.deactivated_at = _now()
    return {"membership_id": str(m.id), "deactivated": True}
