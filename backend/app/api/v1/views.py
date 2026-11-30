"""Saved views endpoints (wave A3, P3.8/P3.9) — personal list views.

Every route is personal-scope: reads return the caller's own views, writes
only touch views owned by the JWT sub. Gate: views.manage — granted to all
four roles (a viewer may still save its own column/filter preset)."""

import uuid
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.permissions import allowed
from app.core.responses import ApiError, ok
from app.core.tenant import TenantClaims, get_claims, tenant_session
from app.db.repository import TenantRepository
from app.services import views_service

router = APIRouter(prefix="/views", tags=["views"])

Claims = Annotated[TenantClaims, Depends(get_claims)]
Session = Annotated[AsyncSession, Depends(tenant_session)]


def _gate(claims: TenantClaims) -> None:
    if not allowed(claims.role, "views.manage"):
        raise ApiError("ERR_FORBIDDEN", "insufficient role", 403)


def _repo(claims: TenantClaims, session: AsyncSession) -> TenantRepository:
    return TenantRepository(session, claims.tid)


class ViewIn(BaseModel):
    name: str = Field(max_length=120)
    entity: Literal["contacts", "deals"]
    query: dict[str, Any]


class ViewPatch(BaseModel):
    name: str | None = Field(default=None, max_length=120)
    query: dict[str, Any] | None = None


@router.get("")
async def list_views(
    claims: Claims, session: Session, entity: Literal["contacts", "deals"] | None = None
) -> dict[str, Any]:
    _gate(claims)
    return ok(await views_service.list_views(session, _repo(claims, session), claims.sub, entity))


@router.post("")
async def create_view(body: ViewIn, claims: Claims, session: Session) -> dict[str, Any]:
    _gate(claims)
    return ok(
        await views_service.create_view(
            session, _repo(claims, session), claims.sub, body.name, body.entity, body.query
        )
    )


@router.patch("/{view_id}")
async def update_view(
    view_id: uuid.UUID, body: ViewPatch, claims: Claims, session: Session
) -> dict[str, Any]:
    _gate(claims)
    return ok(
        await views_service.update_view(
            session,
            _repo(claims, session),
            claims.sub,
            view_id,
            body.model_dump(exclude_unset=True),
        )
    )


@router.delete("/{view_id}")
async def delete_view(
    view_id: uuid.UUID, claims: Claims, session: Session
) -> dict[str, Any]:
    _gate(claims)
    return ok(await views_service.delete_view(session, _repo(claims, session), claims.sub, view_id))
