"""Files endpoints (04_TRD §4.5) — raw-body upload (R-A12: multipart needs
python-multipart, forbidden), presigned download URLs ≤15 min.

Tenant comes only from the JWT tid via tenant_session; uploader_id from the
JWT sub. Not wired into app.main — the controller mounts it."""

import uuid
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.responses import ApiError, ok
from app.core.tenant import TenantClaims, get_claims, tenant_session
from app.db.repository import TenantRepository
from app.services import files_service

router = APIRouter(prefix="/files", tags=["files"])

Kind = Literal["receipt", "attachment", "import"]


def _gate_upload(claims: TenantClaims) -> None:
    if not files_service.can_upload_files(claims.role):
        raise ApiError("ERR_FORBIDDEN", "insufficient role", 403)


def _gate_read(claims: TenantClaims) -> None:
    if not files_service.can_read_files(claims.role):
        raise ApiError("ERR_FORBIDDEN", "insufficient role", 403)


@router.post("/upload")
async def upload_file(
    request: Request,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
    storage: Annotated[files_service.Storage, Depends(files_service.get_storage)],
    filename: str,
    kind: Kind = "attachment",
) -> dict[str, Any]:
    _gate_upload(claims)
    # Content-Length pre-check rejects oversized uploads before the body is
    # read into memory; the service re-checks the actual byte count.
    declared = request.headers.get("content-length")
    try:
        if declared is not None and int(declared) > files_service.MAX_UPLOAD_BYTES:
            raise ApiError("ERR_TOO_LARGE", "file exceeds the 10MB cap", 413)
    except ValueError:
        pass  # malformed header — starlette rejects at the server layer
    data = await request.body()
    return ok(
        await files_service.upload(
            session,
            TenantRepository(session, claims.tid),
            storage,
            claims.sub,
            kind=kind,
            data=data,
            filename=filename,
        )
    )


@router.get("/{file_id}/download-url")
async def download_url(
    file_id: uuid.UUID,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
    storage: Annotated[files_service.Storage, Depends(files_service.get_storage)],
    ttl_s: int = files_service.MAX_SIGNED_TTL_S,
) -> dict[str, Any]:
    _gate_read(claims)
    return ok(
        await files_service.download_url(
            session,
            TenantRepository(session, claims.tid),
            storage,
            file_id,
            ttl_s=ttl_s,
        )
    )
