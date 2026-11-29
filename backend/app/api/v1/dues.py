"""Dues endpoints (FR-601/602/603) — tenant-scoped, role-gated (02_AppFlow §2).

Tenant comes only from the JWT tid via tenant_session; role gates live in
dues_service (R-D1). Not wired into app.main — the controller mounts it."""

import uuid
from datetime import date
from decimal import Decimal
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.responses import ApiError, ok
from app.core.tenant import TenantClaims, get_claims, tenant_session
from app.db.repository import TenantRepository
from app.services import dues_service

router = APIRouter(prefix="/dues", tags=["dues"])

Method = Literal["cash", "bkash", "nagad", "bank", "other"]
Money = Annotated[Decimal, Field(gt=0, max_digits=14, decimal_places=2)]


class DuesCreateIn(BaseModel):
    contact_id: uuid.UUID
    deal_id: uuid.UUID | None = None
    title: str = Field(min_length=1, max_length=200)
    total: Money
    due_date: date | None = None
    advance: Money | None = None
    advance_method: Method = "cash"


class PaymentIn(BaseModel):
    amount: Money
    method: Method
    paid_at: date | None = None
    receipt_file_id: uuid.UUID | None = None
    note: str | None = None


def _gate_read(claims: TenantClaims) -> None:
    if not dues_service.can_read_dues(claims.role):
        raise ApiError("ERR_FORBIDDEN", "insufficient role", 403)


def _gate_manage(claims: TenantClaims) -> None:
    if not dues_service.can_manage_dues(claims.role):
        raise ApiError("ERR_FORBIDDEN", "insufficient role", 403)


@router.post("")
async def create_dues(
    body: DuesCreateIn,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate_manage(claims)
    data = await dues_service.create_dues(
        session,
        TenantRepository(session, claims.tid),
        claims.sub,
        contact_id=body.contact_id,
        deal_id=body.deal_id,
        title=body.title,
        total=body.total,
        due_date=body.due_date,
        advance=body.advance,
        advance_method=body.advance_method,
    )
    return ok(data)


@router.get("")
async def list_dues(
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate_read(claims)
    return ok(await dues_service.list_dues(session, TenantRepository(session, claims.tid)))


@router.get("/{dues_id}")
async def get_statement(
    dues_id: uuid.UUID,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate_read(claims)
    return ok(
        await dues_service.get_statement(session, TenantRepository(session, claims.tid), dues_id)
    )


@router.post("/{dues_id}/payments")
async def add_payment(
    dues_id: uuid.UUID,
    body: PaymentIn,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate_manage(claims)
    data = await dues_service.add_payment(
        session,
        TenantRepository(session, claims.tid),
        claims.sub,
        dues_id,
        amount=body.amount,
        method=body.method,
        paid_at=body.paid_at,
        receipt_file_id=body.receipt_file_id,
        note=body.note,
    )
    return ok(data)
