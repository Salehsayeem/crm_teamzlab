"""Auth endpoints (FR-101..106) — envelope per app.core.responses."""

import uuid
from collections.abc import AsyncIterator
from typing import Annotated, Any

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.responses import ApiError, ok
from app.core.tenant import TenantClaims, get_claims
from app.db.session import SessionLocal
from app.services import auth_service

router = APIRouter(prefix="/auth", tags=["auth"])

COOKIE_PATH = "/api/v1/auth"


class OtpRequestIn(BaseModel):
    target: str
    purpose: str = "login"


class OtpVerifyIn(BaseModel):
    target: str
    purpose: str
    code: str
    workspace_name: str | None = None


class SwitchWorkspaceIn(BaseModel):
    workspace_id: uuid.UUID


async def get_db() -> AsyncIterator[AsyncSession]:
    # one transaction per request; BEGIN is lazy so fake-service tests stay DB-free
    async with SessionLocal() as session:
        async with session.begin():
            yield session


def _client_ip(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _set_refresh_cookie(response: Response, raw: str) -> None:
    response.set_cookie(
        "refresh_token",
        raw,
        httponly=True,
        secure=True,
        samesite="lax",
        max_age=30 * 86400,
        path=COOKIE_PATH,
    )


@router.post("/otp/request")
async def otp_request(
    body: OtpRequestIn,
    request: Request,
    session: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, Any]:
    await auth_service.request_otp(session, body.target, body.purpose, _client_ip(request))
    return ok({"sent": True})


@router.post("/otp/verify")
async def otp_verify(
    body: OtpVerifyIn,
    request: Request,
    response: Response,
    session: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, Any]:
    tokens, user, tid, role, _new = await auth_service.verify_otp(
        session, body.target, body.purpose, body.code, body.workspace_name, _client_ip(request)
    )
    _set_refresh_cookie(response, tokens["refresh_token"])
    return ok(
        {
            "access_token": tokens["access_token"],
            "user_id": str(user.id),
            "workspace_id": str(tid),
            "role": role,
        }
    )


@router.post("/refresh")
async def refresh(
    request: Request,
    response: Response,
    session: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, Any]:
    raw = request.cookies.get("refresh_token")
    if not raw:
        raise ApiError("ERR_UNAUTHORIZED", "missing refresh token", 401)
    tokens = await auth_service.rotate_refresh(session, raw)
    _set_refresh_cookie(response, tokens["refresh_token"])
    return ok({"access_token": tokens["access_token"]})


@router.post("/switch-workspace")
async def switch_workspace(
    body: SwitchWorkspaceIn,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, Any]:
    data = await auth_service.switch_workspace(session, claims.sub, body.workspace_id)
    return ok(data)


@router.post("/logout-all")
async def logout_all(
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(get_db)],
) -> dict[str, Any]:
    await auth_service.logout_all(session, claims.sub)
    return ok({"logged_out": True})
