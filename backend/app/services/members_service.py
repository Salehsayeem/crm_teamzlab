"""Members flows (FR-103/104): invite, join, role change, deactivate.

Seat limits come from the plan-limits service (BRS §6, P2.9); the invite
check is trial-aware (FR-904)."""

import uuid
from datetime import datetime, timezone
from typing import Any

import jwt
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.permissions import ROLES
from app.core.responses import ApiError
from app.core.security import create_invite_token, decode_invite_token
from app.core.tenant import tenant_guc_sql
from app.models import User, UserMembership, Workspace
from app.services import audit_service
from app.services.limits_service import effective_plan, limit_for


def can_add_user(plan: str, active_members: int) -> bool:
    """Seat cap per plan (BRS §6) — the table lives in limits_service."""
    limit = limit_for(plan, "users")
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


async def list_members(session: AsyncSession, tenant_id: uuid.UUID) -> dict[str, Any]:
    """Settings members table (FR-905, P3.14): every membership in the tenant
    with role + active/deactivated status and the user's contact handle."""
    res = await session.execute(
        select(UserMembership, User)
        .join(User, User.id == UserMembership.user_id)
        .where(UserMembership.tenant_id == tenant_id)
        .order_by(UserMembership.created_at.asc(), UserMembership.id.asc())
    )
    items = [
        {
            "membership_id": str(m.id),
            "user_id": str(u.id),
            "phone": u.phone,
            "email": u.email,
            "role": m.role,
            "status": "deactivated" if m.deactivated_at is not None else "active",
            "joined_at": m.joined_at.isoformat() if m.joined_at else None,
        }
        for m, u in res.all()
    ]
    return {"items": items}


async def invite(
    session: AsyncSession, tenant_id: uuid.UUID, target: str, role: str
) -> dict[str, Any]:
    ws = await _workspace(session, tenant_id)
    active = await _active_member_count(session, tenant_id)
    if not can_add_user(effective_plan(ws.plan, ws.trial_ends_at), active):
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
    try:
        claims = decode_invite_token(token)
    except jwt.ExpiredSignatureError as exc:
        # expired = stale invite: same 404 class as the lookup miss below
        # (BE-FIX-2 — no leak about which side of the invite went stale)
        raise ApiError("ERR_NOT_FOUND", "invite not found", 404) from exc
    except jwt.PyJWTError as exc:
        # malformed/garbage signature is caller input -> validation envelope
        # (pre-fix the PyJWTError escaped as a bare 500)
        raise ApiError("ERR_VALIDATION", "invalid invite token", 400) from exc
    tenant_id = uuid.UUID(str(claims["tid"]))
    target = str(claims["target"])
    role = str(claims["role"])
    # T1: tokens minted before the invite whitelist (72h TTL) may carry an
    # off-matrix role — the join must not trust it into a membership
    if role not in ROLES:
        raise ApiError("ERR_VALIDATION", "invalid invite token", 400)
    # tenant-less resolution (0016 docstring): workspaces carries no tenant_id
    # and no RLS, so the invite's workspace row is readable before the GUC —
    # a stale invite (workspace gone) 404s instead of minting an orphan
    # membership. The token is server-signed, so tid is server-issued, never
    # client input (hard rule 1).
    await _workspace(session, tenant_id)
    # 0016/signup mechanism: SET LOCAL app.tenant_id from the resolved tenant
    # so the dup check and the membership INSERT pass user_memberships' FORCE
    # RLS — the join transaction has no claims to derive the GUC from, and
    # without it the INSERT 42501s (the defect this line fixes).
    await session.execute(text(tenant_guc_sql(tenant_id)))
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
    session: AsyncSession,
    tenant_id: uuid.UUID,
    membership_id: uuid.UUID,
    new_role: str,
    actor_id: uuid.UUID | None = None,
) -> dict[str, Any]:
    res = await session.execute(
        select(UserMembership).where(UserMembership.id == membership_id)
    )
    m = res.scalar_one_or_none()
    if m is None or m.tenant_id != tenant_id:
        raise ApiError("ERR_NOT_FOUND", "membership not found", 404)
    if m.role == "owner":
        raise ApiError("ERR_FORBIDDEN", "cannot change the owner role", 403)
    old_role = m.role
    m.role = new_role
    # FR-905 (R-H3): actor_id is None until the API passes claims.sub
    await audit_service.log(
        session,
        tenant_id,
        audit_service.ACTION_ROLE_CHANGE,
        actor_id=actor_id,
        entity="membership",
        entity_id=m.id,
        diff={"from": old_role, "to": new_role},
    )
    return {"membership_id": str(m.id), "role": new_role}


async def deactivate(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    membership_id: uuid.UUID,
    actor_id: uuid.UUID | None = None,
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
    # FR-905 (R-H3): actor_id is None until the API passes claims.sub
    await audit_service.log(
        session,
        tenant_id,
        audit_service.ACTION_DEACTIVATE,
        actor_id=actor_id,
        entity="membership",
        entity_id=m.id,
        diff={"role": m.role},
    )
    return {"membership_id": str(m.id), "deactivated": True}
