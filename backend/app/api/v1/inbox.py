"""Inbox triage + outbound message endpoints (FR-501–503, 02_AppFlow P3.13).

Read side: the lead entries whatsapp_service.parse_inbound parks (one per
inbound message when the contact has no open deal) and the WhatsApp thread
behind each entry. Write side: triage (convert-to-deal with the editable
suggested name, resolve, dismiss) and free-form reply (wraps the existing
send_message; nothing beyond what 02_AppFlow lists)."""

import uuid
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.permissions import allowed
from app.core.responses import ApiError, ok
from app.core.tenant import TenantClaims, get_claims, tenant_session
from app.db.repository import TenantRepository
from app.services import whatsapp_service

inbox_router = APIRouter(prefix="/inbox", tags=["inbox"])
messages_router = APIRouter(prefix="/messages", tags=["inbox"])

Claims = Annotated[TenantClaims, Depends(get_claims)]
Session = Annotated[AsyncSession, Depends(tenant_session)]


def _gate(claims: TenantClaims, action: str) -> None:
    if not allowed(claims.role, action):
        raise ApiError("ERR_FORBIDDEN", "insufficient role", 403)


def _repo(claims: TenantClaims, session: AsyncSession) -> TenantRepository:
    return TenantRepository(session, claims.tid)


class ConvertIn(BaseModel):
    # FR-503: the suggested name is editable — empty/absent keeps the heuristic
    name: str | None = Field(default=None, max_length=200)


class SendIn(BaseModel):
    contact_id: uuid.UUID
    body: str = Field(min_length=1, max_length=4096)


@inbox_router.get("")
async def list_inbox(
    claims: Claims,
    session: Session,
    status: Literal["new", "done", "dismissed"] | None = None,
    limit: int = 25,
    cursor: str | None = None,
) -> dict[str, Any]:
    _gate(claims, "contacts.read")
    return ok(
        await whatsapp_service.list_inbox(
            session, _repo(claims, session), status=status, limit=limit, cursor=cursor
        )
    )


@inbox_router.get("/{entry_id}/thread")
async def inbox_thread(
    entry_id: uuid.UUID,
    claims: Claims,
    session: Session,
    limit: int = 25,
    cursor: str | None = None,
) -> dict[str, Any]:
    _gate(claims, "contacts.read")
    return ok(
        await whatsapp_service.get_thread(
            session, _repo(claims, session), entry_id, limit=limit, cursor=cursor
        )
    )


@inbox_router.post("/{entry_id}/convert")
async def convert_entry(
    entry_id: uuid.UUID, body: ConvertIn, claims: Claims, session: Session
) -> dict[str, Any]:
    _gate(claims, "deals.write")  # the triage action creates a deal
    return ok(
        await whatsapp_service.convert_entry(
            session, _repo(claims, session), entry_id, claims.sub, claims.role, name=body.name
        )
    )


@inbox_router.post("/{entry_id}/dismiss")
async def dismiss_entry(
    entry_id: uuid.UUID, claims: Claims, session: Session
) -> dict[str, Any]:
    _gate(claims, "contacts.write")
    return ok(
        await whatsapp_service.resolve_entry(
            session, _repo(claims, session), entry_id, dismissed=True
        )
    )


@inbox_router.post("/{entry_id}/resolve")
async def resolve_entry(
    entry_id: uuid.UUID, claims: Claims, session: Session
) -> dict[str, Any]:
    _gate(claims, "contacts.write")
    return ok(await whatsapp_service.resolve_entry(session, _repo(claims, session), entry_id))


@messages_router.post("/send")
async def send_message(body: SendIn, claims: Claims, session: Session) -> dict[str, Any]:
    _gate(claims, "contacts.write")
    return ok(
        await whatsapp_service.send_message(
            session, _repo(claims, session), claims.sub, body.contact_id, body=body.body
        )
    )
