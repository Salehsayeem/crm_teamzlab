"""Saved views (wave A3) — personal list-view CRUD (P3.8/P3.9 "filters +
saved views", ruled server-side by the controller 2026-11-30).

Personal scope is (tenant, user): every read/write filters user_id = JWT sub
on top of the tenant filter. A view that belongs to another user — even in the
SAME tenant — is indistinguishable from a missing one (404), mirroring the
tenant-leak convention. Views are few, so the list is a plain JSON list (no
cursor), per 02_AppFlow."""

import json
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.responses import ApiError
from app.db.base import utcnow
from app.db.repository import TenantRepository
from app.models.saved_view import SavedView

ENTITY_TYPES = ("contacts", "deals")  # 05_Schema ruling; mirrors the DB CHECK
MAX_NAME_LEN = 120  # mirrors the column
MAX_QUERY_BYTES = 4096  # loose shape: jsonb object + size cap only


def _view_dict(view: SavedView) -> dict[str, Any]:
    return {
        "id": str(view.id),
        "name": view.name,
        "entity_type": view.entity_type,
        "query": view.query,
        "created_at": view.created_at.isoformat(),
        "updated_at": view.updated_at.isoformat(),
    }


def _validate_query(query: Any) -> dict[str, Any]:
    if not isinstance(query, dict):
        raise ApiError("ERR_VALIDATION", "query must be a JSON object", 400)
    if len(json.dumps(query).encode("utf-8")) > MAX_QUERY_BYTES:
        raise ApiError("ERR_VALIDATION", f"query exceeds {MAX_QUERY_BYTES} bytes", 400)
    return query


def _validate_name(name: Any) -> str:
    if not isinstance(name, str) or not name.strip():
        raise ApiError("ERR_VALIDATION", "name is required", 400)
    if len(name.strip()) > MAX_NAME_LEN:
        raise ApiError("ERR_VALIDATION", f"name exceeds {MAX_NAME_LEN} characters", 400)
    return name.strip()


async def list_views(
    session: AsyncSession,
    repo: TenantRepository,
    user_id: uuid.UUID,
    entity: str | None = None,
) -> list[dict[str, Any]]:
    if entity is not None and entity not in ENTITY_TYPES:
        raise ApiError("ERR_VALIDATION", "unknown entity filter", 400)
    stmt = repo.tenant_filter(
        SavedView, select(SavedView).where(SavedView.user_id == user_id)
    ).order_by(SavedView.updated_at.desc(), SavedView.id.desc())
    if entity is not None:
        stmt = stmt.where(SavedView.entity_type == entity)
    rows = (await session.execute(stmt)).scalars().all()
    return [_view_dict(v) for v in rows]


async def create_view(
    session: AsyncSession,
    repo: TenantRepository,
    user_id: uuid.UUID,
    name: str,
    entity: str,
    query: dict[str, Any],
) -> dict[str, Any]:
    if entity not in ENTITY_TYPES:
        raise ApiError("ERR_VALIDATION", "unknown entity type", 400)
    view = SavedView(
        tenant_id=repo.tenant_id,
        user_id=user_id,
        name=_validate_name(name),
        entity_type=entity,
        query=_validate_query(query),
    )
    session.add(view)
    await session.flush()
    return _view_dict(view)


async def _own_view(
    session: AsyncSession, repo: TenantRepository, user_id: uuid.UUID, view_id: uuid.UUID
) -> SavedView:
    # user_id in the WHERE: same-tenant-other-user hits the same 404 as a
    # missing id — personal scope is enforced here, RLS only guards the tenant
    stmt = repo.tenant_filter(
        SavedView,
        select(SavedView).where(SavedView.id == view_id, SavedView.user_id == user_id),
    )
    view: SavedView | None = (await session.execute(stmt)).scalars().first()
    if view is None:
        raise ApiError("ERR_NOT_FOUND", "saved view not found", 404)
    return view


async def update_view(
    session: AsyncSession,
    repo: TenantRepository,
    user_id: uuid.UUID,
    view_id: uuid.UUID,
    patch: dict[str, Any],
) -> dict[str, Any]:
    view = await _own_view(session, repo, user_id, view_id)
    if not patch:
        raise ApiError("ERR_VALIDATION", "nothing to update", 400)
    if "name" in patch and patch["name"] is not None:
        view.name = _validate_name(patch["name"])
    if "query" in patch and patch["query"] is not None:
        view.query = _validate_query(patch["query"])
    view.updated_at = utcnow()
    await session.flush()
    return _view_dict(view)


async def delete_view(
    session: AsyncSession,
    repo: TenantRepository,
    user_id: uuid.UUID,
    view_id: uuid.UUID,
) -> dict[str, Any]:
    view = await _own_view(session, repo, user_id, view_id)
    await session.delete(view)
    await session.flush()
    return {"id": str(view_id), "deleted": True}
