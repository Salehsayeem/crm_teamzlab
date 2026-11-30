"""Pipelines + deals endpoints (FR-301..307) — permission-gated, tenant-scoped.

Session comes from tenant_session: one transaction per request with
SET LOCAL app.tenant_id from the JWT tid (05_Schema §3)."""

import uuid
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import permissions
from app.core.responses import ApiError, ok
from app.core.tenant import TenantClaims, get_claims, tenant_session
from app.services import deals_service
from app.services.deals_service import DealCreateIn, DealPatch

pipelines_router = APIRouter(prefix="/pipelines", tags=["pipelines"])
deals_router = APIRouter(prefix="/deals", tags=["deals"])


def _gate(claims: TenantClaims, action: str) -> None:
    if not permissions.allowed(claims.role, action):
        raise ApiError("ERR_FORBIDDEN", "insufficient role", 403)


class StageIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    probability: int = Field(default=0, ge=0, le=100)


class PipelineCreateIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)
    stages: list[StageIn]


class PipelineRenameIn(BaseModel):
    name: str = Field(min_length=1, max_length=120)


class ReorderIn(BaseModel):
    stage_ids: list[uuid.UUID]


# --- pipelines (P2.7): writes = settings (owner/admin); reads = every role -----


@pipelines_router.post("/sample")
async def create_sample_pipeline(
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate(claims, "settings.write")
    return ok(await deals_service.create_sample_pipeline(session, claims.tid))


@pipelines_router.get("")
async def list_pipelines(
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate(claims, "deals.read")
    return ok(await deals_service.list_pipelines(session, claims.tid))


@pipelines_router.post("")
async def create_pipeline(
    body: PipelineCreateIn,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate(claims, "settings.write")
    stages = [{"name": s.name, "probability": s.probability} for s in body.stages]
    return ok(await deals_service.create_pipeline(session, claims.tid, body.name, stages))


@pipelines_router.patch("/{pipeline_id}")
async def rename_pipeline(
    pipeline_id: uuid.UUID,
    body: PipelineRenameIn,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate(claims, "settings.write")
    return ok(await deals_service.rename_pipeline(session, claims.tid, pipeline_id, body.name))


@pipelines_router.post("/{pipeline_id}/stages")
async def add_stage(
    pipeline_id: uuid.UUID,
    body: StageIn,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate(claims, "settings.write")
    return ok(
        await deals_service.add_stage(
            session, claims.tid, pipeline_id, body.name, body.probability
        )
    )


@pipelines_router.delete("/{pipeline_id}/stages/{stage_id}")
async def remove_stage(
    pipeline_id: uuid.UUID,
    stage_id: uuid.UUID,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate(claims, "settings.write")
    return ok(await deals_service.remove_stage(session, claims.tid, pipeline_id, stage_id))


@pipelines_router.patch("/{pipeline_id}/stages/reorder")
async def reorder_stages(
    pipeline_id: uuid.UUID,
    body: ReorderIn,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate(claims, "settings.write")
    return ok(
        await deals_service.reorder_stages(session, claims.tid, pipeline_id, body.stage_ids)
    )


# --- deals (P2.8): member = assigned-only via service; viewer = read -----------


@deals_router.post("")
async def create_deal(
    body: DealCreateIn,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate(claims, "deals.write")
    return ok(
        await deals_service.create_deal(session, claims.tid, claims.sub, claims.role, body)
    )


@deals_router.get("")
async def list_deals(
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
    pipeline_id: uuid.UUID | None = Query(default=None),
    stage_id: uuid.UUID | None = Query(default=None),
    owner_id: uuid.UUID | None = Query(default=None),
    status: Literal["open", "won", "lost"] | None = Query(default=None),
    min_value: Decimal | None = Query(default=None, ge=0),
    max_value: Decimal | None = Query(default=None, ge=0),
    limit: int = Query(default=deals_service.DEALS_PAGE_MAX),
    cursor: str | None = Query(default=None),
) -> dict[str, Any]:
    _gate(claims, "deals.read")
    return ok(
        await deals_service.list_deals(
            session,
            claims.tid,
            claims.role,
            claims.sub,
            pipeline_id=pipeline_id,
            stage_id=stage_id,
            owner_id=owner_id,
            status=status,
            min_value=min_value,
            max_value=max_value,
            limit=limit,
            cursor=cursor,
        )
    )


@deals_router.get("/{deal_id}")
async def get_deal(
    deal_id: uuid.UUID,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate(claims, "deals.read")
    return ok(await deals_service.get_deal(session, claims.tid, claims.role, claims.sub, deal_id))


@deals_router.patch("/{deal_id}")
async def update_deal(
    deal_id: uuid.UUID,
    patch: DealPatch,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate(claims, "deals.write")
    return ok(
        await deals_service.update_deal(
            session, claims.tid, claims.role, claims.sub, deal_id, patch
        )
    )


@deals_router.delete("/{deal_id}")
async def delete_deal(
    deal_id: uuid.UUID,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate(claims, "deals.write")
    return ok(
        await deals_service.delete_deal(session, claims.tid, claims.role, claims.sub, deal_id)
    )
