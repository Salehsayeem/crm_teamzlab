import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass

import jwt
from fastapi import Depends, Request
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.responses import ApiError
from app.core.security import decode_access_token
from app.db.session import SessionLocal


@dataclass(frozen=True)
class TenantClaims:
    sub: uuid.UUID
    tid: uuid.UUID
    role: str


def tenant_guc_sql(tid: uuid.UUID) -> str:
    # trust boundary: tid originates in a JWT claim — validate before it
    # reaches SQL (uuid.UUID rejects anything else)
    return f"SET LOCAL app.tenant_id = '{uuid.UUID(str(tid))}'"


async def get_claims(request: Request) -> TenantClaims:
    """Parse the access JWT from the Authorization header (FR-101..106)."""
    auth = request.headers.get("Authorization", "")
    if not auth.startswith("Bearer "):
        raise ApiError("ERR_UNAUTHORIZED", "missing bearer token", 401)
    try:
        payload = decode_access_token(auth[7:])
    except jwt.PyJWTError as exc:
        raise ApiError("ERR_UNAUTHORIZED", "invalid or expired token", 401) from exc
    return TenantClaims(
        sub=uuid.UUID(payload["sub"]),
        tid=uuid.UUID(payload["tid"]),
        role=payload["role"],
    )


async def tenant_session(
    claims: TenantClaims = Depends(get_claims),
) -> AsyncIterator[AsyncSession]:
    """Request dependency: one transaction with app.tenant_id SET LOCAL from
    the JWT tid (05_Schema §3 — session-level SET is forbidden)."""
    async with SessionLocal() as session:
        async with session.begin():
            await session.execute(text(tenant_guc_sql(claims.tid)))
            yield session
