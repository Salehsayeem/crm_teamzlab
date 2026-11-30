"""Billing endpoints (FR-903, P2.16) — Owner-only (FR-901: billing.manage is
in the owner set only), tenant from the JWT tid; the webhook route is
signature-gated and takes no JWT (04_TRD §4.4). Mounted in app.main
(wave A1)."""

import uuid
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.permissions import allowed
from app.core.responses import ApiError, ok
from app.core.tenant import TenantClaims, get_claims, tenant_session
from app.db.repository import TenantRepository
from app.services import billing_service, limits_service

router = APIRouter(prefix="/billing", tags=["billing"])

Plan = Literal["starter", "pro", "business"]
CheckoutProvider = Literal["bkash", "nagad", "stripe"]


class CheckoutIn(BaseModel):
    provider: CheckoutProvider
    plan: Plan


class ManualInvoiceIn(BaseModel):
    plan: Plan


def _gate(claims: TenantClaims) -> None:
    if not allowed(claims.role, "billing.manage"):
        raise ApiError("ERR_FORBIDDEN", "insufficient role", 403)


@router.post("/checkout")
async def checkout(
    body: CheckoutIn,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate(claims)
    repo = TenantRepository(session, claims.tid)
    return ok(
        await billing_service.start_checkout(
            session, repo=repo, provider=body.provider, plan=body.plan
        )
    )


@router.post("/manual-invoice")
async def create_manual_invoice(
    body: ManualInvoiceIn,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate(claims)
    return ok(
        await billing_service.create_manual_invoice(
            session, repo=TenantRepository(session, claims.tid), plan=body.plan
        )
    )


@router.post("/manual-invoice/{invoice_id}/mark-paid")
async def mark_invoice_paid(
    invoice_id: uuid.UUID,
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate(claims)
    return ok(
        await billing_service.mark_invoice_paid(
            session, repo=TenantRepository(session, claims.tid), invoice_id=invoice_id
        )
    )


@router.get("/invoices")
async def list_invoices(
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    _gate(claims)
    repo = TenantRepository(session, claims.tid)
    return ok(await billing_service.list_invoices(session, repo=repo))


@router.post("/webhooks/{provider}")
async def receive_webhook(
    provider: Literal["stripe", "bkash", "nagad", "manual"],
    request: Request,
) -> dict[str, Any]:
    raw = await request.body()
    if provider != "stripe":
        # signature-verified bKash/Nagad callbacks land with the live sandbox
        # (CONCERN: deferred until merchant onboarding — no claim is made that
        # they work today)
        raise ApiError("ERR_NOT_IMPLEMENTED", f"{provider} webhook not live yet", 501)
    return ok(
        await billing_service.process_stripe_event(
            raw, request.headers.get("Stripe-Signature")
        )
    )


@router.get("/plans")
async def list_plans(
    claims: Annotated[TenantClaims, Depends(get_claims)],
) -> dict[str, Any]:
    """Static pricing catalog (wave-A1 controller ruling): ids/limits/prices
    from the plan config — authenticated, no role gate, no secrets."""
    return ok(billing_service.plan_catalog())


@router.get("/subscription")
async def get_subscription(
    claims: Annotated[TenantClaims, Depends(get_claims)],
    session: Annotated[AsyncSession, Depends(tenant_session)],
) -> dict[str, Any]:
    """Current (trial-aware) plan + usage vs caps (FR-903/904, P3.15)."""
    _gate(claims)  # billing.manage — owner-only per FR-901
    return ok(await limits_service.usage(session, claims.tid))
