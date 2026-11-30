"""PWA push subscription endpoints (FR-403, P2.17).

R-J5: no permission-matrix gate — device registration is not data access, so
every tenant role (incl. viewer) may subscribe. Tenant + user come from the
JWT, never from the request. POST /subscribe upserts the endpoint (R-J6);
POST /unsubscribe is idempotent."""

from typing import Annotated, Any

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.responses import ok
from app.core.tenant import TenantClaims, get_claims, tenant_session
from app.db.repository import TenantRepository
from app.services import push_service
from app.services.push_service import SubscribeIn, UnsubscribeIn

router = APIRouter(prefix="/push", tags=["push"])


@router.get("/public-key")
async def public_key(
    claims: Annotated[TenantClaims, Depends(get_claims)],
) -> dict[str, Any]:
    """VAPID public key for the PWA subscription (P3.16). Auth required per
    the matrix, any role — the key is public by definition; the private key
    never leaves settings (hard rule 10)."""
    return ok({"public_key": get_settings().push_vapid_public_key})


@router.post("/subscribe")
async def subscribe(
    body: SubscribeIn,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    repo = TenantRepository(session, claims.tid)
    return ok(await push_service.subscribe(session, repo, claims.sub, body))


@router.post("/unsubscribe")
async def unsubscribe(
    body: UnsubscribeIn,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    repo = TenantRepository(session, claims.tid)
    return ok(await push_service.unsubscribe(session, repo, body.endpoint))
