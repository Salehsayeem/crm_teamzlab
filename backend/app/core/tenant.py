import uuid
from collections.abc import AsyncIterator
from dataclasses import dataclass

from fastapi import Depends, HTTPException
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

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


async def get_claims() -> TenantClaims:
    # JWT parsing lands with the auth API (P1.5); until then every
    # dependency-based request is unauthenticated
    raise HTTPException(status_code=401, detail="unauthenticated")


async def tenant_session(
    claims: TenantClaims = Depends(get_claims),
) -> AsyncIterator[AsyncSession]:
    """Request dependency: one transaction with app.tenant_id SET LOCAL from
    the JWT tid (05_Schema §3 — session-level SET is forbidden)."""
    async with SessionLocal() as session:
        async with session.begin():
            await session.execute(text(tenant_guc_sql(claims.tid)))
            yield session
