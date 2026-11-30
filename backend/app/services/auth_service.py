"""Auth flows (FR-101..106). DB round-trips execute in CI (R-P06); the
decisions they rely on are pure functions in app.core.security."""

import uuid
from datetime import datetime, timedelta, timezone
from typing import Any

from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.responses import ApiError
from app.core.security import (
    create_access_token,
    decide_refresh,
    evaluate_otp,
    hash_otp_code,
    hash_refresh_token,
    make_refresh_row,
    new_otp_code,
    new_refresh_token,
)
from app.core.stores import get_ttl_store
from app.core.tenant import tenant_guc_sql
from app.integrations.sms import get_sms_provider
from app.models import OtpCode, RefreshToken, User, UserMembership, Workspace
from app.services import audit_service


def _now() -> datetime:
    return datetime.now(timezone.utc)


async def request_otp(
    session: AsyncSession, target: str, purpose: str, ip: str
) -> None:
    s = get_settings()
    store = get_ttl_store()
    if store.hit(f"otp:cooldown:{target}", s.otp_cooldown_seconds) > 1:
        raise ApiError("ERR_OTP_COOLDOWN", "please wait before requesting again", 429)
    if store.hit(f"rl:{ip}", 60) > 5:  # 04_TRD §4.6: 5/min/IP on login paths
        raise ApiError("ERR_RATE_LIMIT", "too many requests", 429)
    code = new_otp_code()
    session.add(
        OtpCode(
            purpose=purpose,
            target=target,
            code_hash=hash_otp_code(purpose, target, code),
            expires_at=_now() + timedelta(minutes=s.otp_ttl_minutes),
        )
    )
    await session.flush()
    get_sms_provider().send(target, code)


async def _user_by_target(session: AsyncSession, target: str) -> User | None:
    column = User.phone if target.startswith("+") else User.email
    res = await session.execute(
        select(User).where(column == target, User.deleted_at.is_(None))
    )
    return res.scalar_one_or_none()


async def _signup(
    session: AsyncSession, target: str, workspace_name: str | None
) -> tuple[User, uuid.UUID, str]:
    s = get_settings()
    user = User(
        phone=target if target.startswith("+") else None,
        email=None if target.startswith("+") else target,
        phone_verified=target.startswith("+"),
    )
    session.add(user)
    ws = Workspace(
        name=workspace_name or "My Workspace",
        trial_ends_at=_now() + timedelta(days=s.trial_days),
    )
    session.add(ws)
    await session.flush()
    # the workspace id is a server-created value (hard rule 1: tenant context
    # never from client input) — setting the GUC here lets the owner
    # membership INSERT pass user_memberships' FORCE RLS WITH CHECK; without
    # it a real boot has no app.tenant_id pre-auth and the insert 42501s
    await session.execute(text(tenant_guc_sql(ws.id)))
    session.add(
        UserMembership(
            tenant_id=ws.id, user_id=user.id, role="owner", joined_at=_now()
        )
    )
    await session.flush()
    return user, ws.id, "owner"


async def _default_membership(
    session: AsyncSession, user_id: uuid.UUID
) -> tuple[uuid.UUID | None, str | None]:
    # cross-tenant membership lookup (auth only — business reads never call
    # this): the SECURITY DEFINER fn (0016) returns the user's memberships
    # without any app.tenant_id, which a bare auth transaction has no claim
    # to set pre-auth (0016 docstring = the safety argument)
    res = await session.execute(
        text("select tenant_id, role from auth_memberships_for_user(:uid)"),
        {"uid": user_id},
    )
    m = res.first()
    if m is None:
        return None, None
    return m.tenant_id, m.role


def _issue(
    session: AsyncSession, *, user_id: uuid.UUID, tid: uuid.UUID, role: str
) -> dict[str, Any]:
    s = get_settings()
    raw = new_refresh_token()
    session.add(
        RefreshToken(
            user_id=user_id,
            family_id=uuid.uuid4(),
            token_hash=hash_refresh_token(raw),
            expires_at=_now() + timedelta(days=s.refresh_ttl_days),
        )
    )
    return {
        "access_token": create_access_token(sub=user_id, tid=tid, role=role),
        "refresh_token": raw,
    }


async def verify_otp(
    session: AsyncSession,
    target: str,
    purpose: str,
    code: str,
    workspace_name: str | None = None,
    ip: str | None = None,
) -> tuple[dict[str, Any], User, uuid.UUID, str, bool]:
    if ip and get_ttl_store().hit(f"rl:{ip}", 60) > 5:
        raise ApiError("ERR_RATE_LIMIT", "too many requests", 429)
    res = await session.execute(
        select(OtpCode)
        .where(OtpCode.target == target, OtpCode.purpose == purpose)
        .order_by(OtpCode.created_at.desc())
        .limit(1)
    )
    row = res.scalar_one_or_none()
    if row is None:
        raise ApiError("ERR_OTP_INVALID", "no code requested", 400)
    decision = evaluate_otp(
        {
            "consumed_at": row.consumed_at,
            "expires_at": row.expires_at,
            "attempts": row.attempts,
            "code_hash": row.code_hash,
        },
        hash_otp_code(purpose, target, code),
        _now(),
    )
    if decision == "mismatch":
        row.attempts += 1
        raise ApiError("ERR_OTP_INVALID", "wrong code", 400)
    if decision == "expired":
        raise ApiError("ERR_OTP_EXPIRED", "code expired", 400)
    if decision == "locked":
        raise ApiError("ERR_OTP_LOCKED", "too many attempts", 400)
    if decision == "consumed":
        raise ApiError("ERR_OTP_CONSUMED", "code already used", 400)

    row.consumed_at = _now()
    user = await _user_by_target(session, target)
    tid: uuid.UUID | None
    role: str | None
    if user is None:
        user, tid, role = await _signup(session, target, workspace_name)
        new_user = True
    else:
        tid, role = await _default_membership(session, user.id)
        new_user = False
        if tid is None or role is None:
            raise ApiError("ERR_NO_WORKSPACE", "no workspace membership", 403)
    result = _issue(session, user_id=user.id, tid=tid, role=role)
    # FR-905: every successful login appends auth.login (a fresh signup's
    # first login included — R-H5)
    await audit_service.log(
        session,
        tid,
        audit_service.ACTION_LOGIN,
        actor_id=user.id,
        entity="user",
        entity_id=user.id,
        ip=ip,
    )
    return result, user, tid, role, new_user


async def rotate_refresh(session: AsyncSession, raw_presented: str) -> dict[str, Any]:
    s = get_settings()
    res = await session.execute(
        select(RefreshToken).where(
            RefreshToken.token_hash == hash_refresh_token(raw_presented)
        )
    )
    row_orm = res.scalar_one_or_none()
    if row_orm is None:
        raise ApiError("ERR_INVALID_REFRESH", "invalid refresh token", 401)
    row = make_refresh_row(
        family_id=row_orm.family_id,
        expires_at=row_orm.expires_at,
        revoked_at=row_orm.revoked_at,
    )
    decision, _ = decide_refresh(row, raw_presented, _now())
    if decision == "revoke_family":
        # reuse of a revoked token → revoke whole family (05_Schema §3)
        await session.execute(
            update(RefreshToken)
            .where(
                RefreshToken.family_id == row_orm.family_id,
                RefreshToken.revoked_at.is_(None),
            )
            .values(revoked_at=_now())
        )
        raise ApiError("ERR_REFRESH_REUSE", "refresh token reuse detected", 401)
    if decision == "reject":
        raise ApiError("ERR_INVALID_REFRESH", "expired refresh token", 401)
    new_raw = new_refresh_token()
    row_orm.revoked_at = _now()
    session.add(
        RefreshToken(
            user_id=row_orm.user_id,
            family_id=row_orm.family_id,
            token_hash=hash_refresh_token(new_raw),
            expires_at=_now() + timedelta(days=s.refresh_ttl_days),
        )
    )
    tid, role = await _default_membership(session, row_orm.user_id)
    if tid is None or role is None:
        raise ApiError("ERR_NO_WORKSPACE", "no workspace membership", 403)
    return {
        "access_token": create_access_token(sub=row_orm.user_id, tid=tid, role=role),
        "refresh_token": new_raw,
    }


async def switch_workspace(
    session: AsyncSession, user_id: uuid.UUID, workspace_id: uuid.UUID
) -> dict[str, Any]:
    # definer fn like _default_membership: switching workspaces is by
    # definition cross-tenant (the caller is leaving the JWT tid behind)
    res = await session.execute(
        text(
            "select tenant_id, role from auth_memberships_for_user(:uid) "
            "where tenant_id = :tid"
        ),
        {"uid": user_id, "tid": workspace_id},
    )
    m = res.first()
    if m is None:
        raise ApiError("ERR_FORBIDDEN", "not a member of this workspace", 403)
    return {
        "access_token": create_access_token(sub=user_id, tid=m.tenant_id, role=m.role)
    }


async def logout_all(session: AsyncSession, user_id: uuid.UUID) -> None:
    await session.execute(
        update(RefreshToken)
        .where(RefreshToken.user_id == user_id, RefreshToken.revoked_at.is_(None))
        .values(revoked_at=_now())
    )
