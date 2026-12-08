"""Contacts domain endpoints (FR-201/202/203/204/206) — gated by the FR-901
permission matrix, tenant-scoped via tenant_session + TenantRepository.

Mounted in app.main (wave A1).
"""

import json
import uuid
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.permissions import allowed
from app.core.responses import ApiError, ok
from app.core.tenant import TenantClaims, get_claims, tenant_session
from app.services import contacts_service, timeline_service

router = APIRouter(tags=["contacts"])

Claims = Annotated[TenantClaims, Depends(get_claims)]
Session = Annotated[AsyncSession, Depends(tenant_session)]


def _gate(claims: TenantClaims, action: str) -> None:
    if not allowed(claims.role, action):
        raise ApiError("ERR_FORBIDDEN", "insufficient role", 403)


class ContactIn(BaseModel):
    name: str = Field(max_length=200)
    primary_phone: str | None = None
    secondary_phone: str | None = None
    email: str | None = None
    address: str | None = None
    company_id: uuid.UUID | None = None
    owner_id: uuid.UUID | None = None
    tags: list[str] = []
    custom: dict[str, Any] = {}


class ContactPatch(BaseModel):
    name: str | None = None
    primary_phone: str | None = None
    secondary_phone: str | None = None
    email: str | None = None
    address: str | None = None
    company_id: uuid.UUID | None = None
    owner_id: uuid.UUID | None = None
    tags: list[str] | None = None
    custom: dict[str, Any] | None = None


class BulkIn(BaseModel):
    action: str
    ids: list[str]
    owner_id: uuid.UUID | None = None
    tags: list[str] | None = None


class CompanyIn(BaseModel):
    name: str = Field(max_length=200)
    domain: str | None = None
    address: str | None = None
    custom: dict[str, Any] = {}


class CompanyPatch(BaseModel):
    name: str | None = None
    domain: str | None = None
    address: str | None = None
    custom: dict[str, Any] | None = None


class CustomFieldIn(BaseModel):
    entity: str
    key: str = Field(max_length=40)
    label: str = Field(max_length=40)
    type: str
    options: list[Any] | None = None
    required: bool = False
    position: int = 0


class CustomFieldPatch(BaseModel):
    label: str | None = None
    type: str | None = None
    options: list[Any] | None = None
    required: bool | None = None
    position: int | None = None


class MappingIn(BaseModel):
    mapping: dict[str, str]
    # 02_AppFlow §3 step 1 "dedupe choices (skip/merge)": merge ruled
    # fill-blanks-only (wave-A3 fix round — nothing non-null is overwritten);
    # skip is the default, error fails duplicate rows
    on_duplicate: Literal["skip", "merge", "error"] = "skip"


# ---------------------------------------------------------------------------
# Contacts (P2.1)
# ---------------------------------------------------------------------------


@router.post("/contacts")
async def create_contact(
    body: ContactIn, claims: Claims, session: Session
) -> dict[str, Any]:
    _gate(claims, "contacts.write")
    data = await contacts_service.create_contact(
        session, claims.tid, body.model_dump(), claims.sub
    )
    return ok(data)


@router.get("/contacts")
async def list_contacts(
    claims: Claims,
    session: Session,
    query: str | None = None,
    owner_id: uuid.UUID | None = None,
    tag: str | None = None,
    limit: int = 25,
    cursor: str | None = None,
) -> dict[str, Any]:
    _gate(claims, "contacts.read")
    return ok(
        await contacts_service.list_contacts(
            session, claims.tid, query=query, owner_id=owner_id, tag=tag, limit=limit, cursor=cursor
        )
    )


@router.get("/contacts/export")
async def export_contacts(
    claims: Claims,
    session: Session,
    limit: int = contacts_service.MAX_EXPORT_ROWS,
    cursor: str | None = None,
) -> Response:
    _gate(claims, "contacts.read")
    csv_text, next_cursor = await contacts_service.export_page(
        session, claims.tid, limit=limit, cursor=cursor, actor_id=claims.sub
    )
    headers = {"X-Next-Cursor": next_cursor} if next_cursor else {}
    # file downloads are the one envelope exception — the CSV body is the payload
    return Response(content=csv_text, media_type="text/csv", headers=headers)


@router.get("/contacts/{contact_id}")
async def get_contact(
    contact_id: uuid.UUID, claims: Claims, session: Session
) -> dict[str, Any]:
    _gate(claims, "contacts.read")
    return ok(await contacts_service.get_contact(session, claims.tid, contact_id))


@router.get("/contacts/{contact_id}/timeline")
async def get_contact_timeline(
    contact_id: uuid.UUID,
    claims: Claims,
    session: Session,
    limit: int = 25,
    cursor: str | None = None,
) -> dict[str, Any]:
    # 360 timeline (FR-207, 05_Schema §3): activities ∪ messages ∪ payments ∪ deals
    _gate(claims, "contacts.read")
    return ok(
        await timeline_service.contact_timeline(
            session, claims.tid, contact_id, limit=limit, cursor=cursor
        )
    )


@router.patch("/contacts/{contact_id}")
async def update_contact(
    contact_id: uuid.UUID, body: ContactPatch, claims: Claims, session: Session
) -> dict[str, Any]:
    _gate(claims, "contacts.write")
    data = await contacts_service.update_contact(
        session, claims.tid, contact_id, body.model_dump(exclude_unset=True), claims.sub
    )
    return ok(data)


@router.delete("/contacts/{contact_id}")
async def delete_contact(
    contact_id: uuid.UUID, claims: Claims, session: Session
) -> dict[str, Any]:
    _gate(claims, "contacts.write")
    return ok(
        await contacts_service.soft_delete_contact(
            session, claims.tid, contact_id, actor_id=claims.sub
        )
    )


@router.post("/contacts/bulk")
async def bulk_contacts(body: BulkIn, claims: Claims, session: Session) -> dict[str, Any]:
    _gate(claims, "contacts.write")
    contacts_service.validate_bulk(body.action, body.ids, owner_id=body.owner_id, tags=body.tags)
    return ok(
        await contacts_service.bulk_apply(
            session, claims.tid, body.action, body.ids, body.owner_id, body.tags, claims.sub
        )
    )


# ---------------------------------------------------------------------------
# Companies (P2.2)
# ---------------------------------------------------------------------------


@router.post("/companies")
async def create_company(
    body: CompanyIn, claims: Claims, session: Session
) -> dict[str, Any]:
    _gate(claims, "contacts.write")
    return ok(
        await contacts_service.create_company(session, claims.tid, body.model_dump(), claims.sub)
    )


@router.get("/companies")
async def list_companies(
    claims: Claims,
    session: Session,
    query: str | None = None,
    limit: int = 25,
    cursor: str | None = None,
) -> dict[str, Any]:
    _gate(claims, "contacts.read")
    return ok(
        await contacts_service.list_companies(
            session, claims.tid, query=query, limit=limit, cursor=cursor
        )
    )


@router.get("/companies/{company_id}")
async def get_company(
    company_id: uuid.UUID, claims: Claims, session: Session
) -> dict[str, Any]:
    _gate(claims, "contacts.read")
    return ok(await contacts_service.get_company(session, claims.tid, company_id))


@router.patch("/companies/{company_id}")
async def update_company(
    company_id: uuid.UUID, body: CompanyPatch, claims: Claims, session: Session
) -> dict[str, Any]:
    _gate(claims, "contacts.write")
    return ok(
        await contacts_service.update_company(
            session, claims.tid, company_id, body.model_dump(exclude_unset=True), claims.sub
        )
    )


@router.delete("/companies/{company_id}")
async def delete_company(
    company_id: uuid.UUID, claims: Claims, session: Session
) -> dict[str, Any]:
    _gate(claims, "contacts.write")
    return ok(await contacts_service.soft_delete_company(session, claims.tid, company_id))


# ---------------------------------------------------------------------------
# Custom fields (P2.3)
# ---------------------------------------------------------------------------


@router.get("/custom-fields")
async def list_custom_fields(
    claims: Claims, session: Session, entity: str | None = None
) -> dict[str, Any]:
    _gate(claims, "contacts.read")
    return ok(await contacts_service.list_custom_fields(session, claims.tid, entity))


@router.post("/custom-fields")
async def create_custom_field(
    body: CustomFieldIn, claims: Claims, session: Session
) -> dict[str, Any]:
    _gate(claims, "contacts.write")
    return ok(await contacts_service.create_custom_field(session, claims.tid, body.model_dump()))


@router.patch("/custom-fields/{field_id}")
async def update_custom_field(
    field_id: uuid.UUID, body: CustomFieldPatch, claims: Claims, session: Session
) -> dict[str, Any]:
    _gate(claims, "contacts.write")
    return ok(
        await contacts_service.update_custom_field(
            session, claims.tid, field_id, body.model_dump(exclude_unset=True)
        )
    )


@router.delete("/custom-fields/{field_id}")
async def delete_custom_field(
    field_id: uuid.UUID, claims: Claims, session: Session
) -> dict[str, Any]:
    _gate(claims, "contacts.write")
    return ok(await contacts_service.delete_custom_field(session, claims.tid, field_id))


# ---------------------------------------------------------------------------
# Import (P2.4) — template, upload, mapping, progress, row errors
# ---------------------------------------------------------------------------


@router.get("/imports/template")
async def import_template(claims: Claims, fmt: Literal["xlsx", "csv"] = "xlsx") -> Response:
    # 02_AppFlow §3 "Download template → upload .xlsx/.csv"; the P2.4 ledger
    # names XLSX — default xlsx, csv kept for the doc's .csv path
    _gate(claims, "contacts.read")
    if fmt == "csv":
        return Response(
            content=contacts_service.template_csv(),
            media_type="text/csv",
            headers={"Content-Disposition": 'attachment; filename="contacts-template.csv"'},
        )
    return Response(
        content=contacts_service.template_xlsx(),
        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        headers={"Content-Disposition": 'attachment; filename="contacts-template.xlsx"'},
    )


@router.post("/imports")
async def create_import(
    request: Request,
    claims: Claims,
    session: Session,
    entity: str = "contact",
    mapping: str | None = None,
    on_duplicate: Literal["skip", "merge", "error"] = "skip",
) -> dict[str, Any]:
    # The file arrives as the raw request body (no multipart dep): routed by
    # magic in the service — PK zip = .xlsx (stdlib-zip reader, wave-A3 fix),
    # anything else = CSV text.
    _gate(claims, "contacts.write")
    data = await request.body()
    mapping_dict: dict[str, str] | None = None
    if mapping:
        try:
            mapping_dict = json.loads(mapping)
        except json.JSONDecodeError as exc:
            raise ApiError("ERR_IMPORT_MAPPING_INVALID", "mapping must be JSON", 400) from exc
    return ok(
        await contacts_service.create_import(
            session, claims.tid, claims.sub, "upload.import", data, entity, mapping_dict,
            on_duplicate,
        )
    )


@router.post("/imports/{job_id}/preview")
async def preview_import(
    job_id: uuid.UUID, body: MappingIn, claims: Claims, session: Session
) -> dict[str, Any]:
    # 02_AppFlow §3 step 1: preview table with per-row validity for the
    # (edited) mapping — no state change, run still happens at mapping-apply
    _gate(claims, "contacts.write")
    return ok(
        await contacts_service.preview_import(
            session, claims.tid, job_id, body.mapping, body.on_duplicate
        )
    )


@router.post("/imports/{job_id}/mapping")
async def apply_import_mapping(
    job_id: uuid.UUID, body: MappingIn, claims: Claims, session: Session
) -> dict[str, Any]:
    _gate(claims, "contacts.write")
    return ok(
        await contacts_service.apply_import_mapping(
            session, claims.tid, claims.sub, job_id, body.mapping, body.on_duplicate
        )
    )


@router.get("/imports/{job_id}")
async def get_import(job_id: uuid.UUID, claims: Claims, session: Session) -> dict[str, Any]:
    _gate(claims, "contacts.read")
    return ok(await contacts_service.get_import(session, claims.tid, job_id))


@router.get("/imports/{job_id}/errors")
async def list_import_errors(
    job_id: uuid.UUID, claims: Claims, session: Session
) -> dict[str, Any]:
    _gate(claims, "contacts.read")
    return ok(await contacts_service.list_import_errors(session, claims.tid, job_id))
