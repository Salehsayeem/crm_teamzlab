"""Workspace settings endpoints (FR-905, P3.14; onboarding flag FR-1001).

GET is any tenant role — the payload is the caller's own workspace, no
member data (02_AppFlow §2 gates the settings *page* owner/admin, not the
read). PATCH is owner-only per the wave-A1 ruling: name + owner_onboarded
only; currency is immutable (v1 lock, 05_Schema §1)."""

from typing import Annotated, Any

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.responses import ApiError, ok
from app.core.tenant import TenantClaims, get_claims, tenant_session
from app.services import workspace_service

router = APIRouter(prefix="/workspace", tags=["workspace"])

Claims = Annotated[TenantClaims, Depends(get_claims)]
Session = Annotated[AsyncSession, Depends(tenant_session)]


class WorkspacePatch(BaseModel):
    name: str | None = Field(None, max_length=120)
    owner_onboarded: bool | None = None


@router.get("")
async def get_workspace(claims: Claims, session: Session) -> dict[str, Any]:
    return ok(await workspace_service.get_workspace(session, claims.tid))


@router.patch("")
async def patch_workspace(
    body: WorkspacePatch, claims: Claims, session: Session
) -> dict[str, Any]:
    if claims.role != "owner":
        raise ApiError("ERR_FORBIDDEN", "workspace settings are owner-only", 403)
    data = await workspace_service.update_workspace(
        session, claims.tid, **body.model_dump(exclude_none=True)
    )
    return ok(data)
