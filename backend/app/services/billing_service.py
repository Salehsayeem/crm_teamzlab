"""Billing service (FR-903, P2.16) — checkout, the manual fallback (BRS),
webhook apply, and invoice → subscription activation.

Locked money rules: NUMERIC/Decimal only, wire as fixed-point strings;
amount = plan price × active memberships (BRS §6 per-user pricing, R-B2).
Paid-once guards are atomic status transitions (UPDATE … WHERE status IN
(…)) — webhook replays and double marks are idempotent no-ops or conflicts
without a processed_webhook_events table (R-I2).

Webhook tenant resolution: a provider callback carries no JWT — the lookup
by (provider, external_id) is the one tenant-less read, on the bypassrls
migration engine (R-G3 pattern); the apply itself runs tenant-scoped."""

import logging
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from functools import lru_cache
from typing import Any

from sqlalchemy import func, select, text, update
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.config import get_settings
from app.core.responses import ApiError
from app.core.tenant import tenant_guc_sql
from app.db.repository import TenantRepository
from app.db.session import SessionLocal
from app.models.billing import Invoice, Subscription
from app.models.workspace import UserMembership
from app.services.dues_service import as_money
from app.services.limits_service import LIMITS
from app.services.payment_providers import (
    PaymentProvider,
    ProviderEvent,
    StripeProvider,
    get_payment_provider,
)

logger = logging.getLogger("bikri.billing")

# BRS §6 — monthly BDT per-user pricing (v1: one currency per workspace)
PLANS: dict[str, Decimal] = {
    "starter": Decimal("499.00"),
    "pro": Decimal("999.00"),
    "business": Decimal("2499.00"),
}
CHECKOUT_PROVIDERS = ("bkash", "nagad", "stripe")
PAIDABLE_STATUSES = ("pending", "failed")  # refunded never resurrects
PAID_EVENT_TYPES = ("checkout.session.completed", "invoice.paid")
PERIOD_DAYS = 30
TWO_PLACES = Decimal("0.01")
MINOR_UNITS = Decimal(100)


@lru_cache(maxsize=1)
def _admin_factory() -> async_sessionmaker[AsyncSession]:
    # bypassrls migration role: the webhook must find the invoice without a
    # tenant GUC (R-G3 pattern)
    return async_sessionmaker(
        create_async_engine(get_settings().database_url, pool_pre_ping=True),
        expire_on_commit=False,
    )


def reset_billing_engines() -> None:
    _admin_factory.cache_clear()


def price_for(plan: str) -> Decimal:
    price = PLANS.get(plan)
    if price is None:
        raise ApiError("ERR_VALIDATION", "unknown plan", 400)
    return price


def plan_catalog() -> list[dict[str, Any]]:
    """Static pricing catalog (P3.15 /pricing): served straight from the
    plan config — price = monthly per-seat BDT (free = 0), limits from
    limits_service.LIMITS (None = unlimited → JSON null)."""
    return [
        {
            "id": plan_id,
            "name": plan_id,
            "price": as_money(PLANS.get(plan_id, Decimal("0.00"))),
            "limits": LIMITS.get(plan_id, LIMITS["free"]),
        }
        for plan_id in ("free", *PLANS)
    ]


def invoice_amount(plan: str, seats: int) -> Decimal:
    return (price_for(plan) * seats).quantize(TWO_PLACES)


def _invoice_data(inv: Invoice) -> dict[str, Any]:
    return {
        "id": str(inv.id),
        "subscription_id": str(inv.subscription_id) if inv.subscription_id else None,
        "provider": inv.provider,
        "amount": as_money(inv.amount),
        "status": inv.status,
        "external_id": inv.external_id,
        "paid_at": inv.paid_at.isoformat() if inv.paid_at else None,
        "created_at": inv.created_at.isoformat() if inv.created_at else None,
    }


async def _seat_count(session: AsyncSession, repo: TenantRepository) -> int:
    row = await session.execute(
        repo.tenant_filter(
            UserMembership,
            select(func.count())
            .select_from(UserMembership)
            .where(UserMembership.deactivated_at.is_(None)),
        )
    )
    return int(row.scalar_one())


async def _ensure_subscription(
    session: AsyncSession, repo: TenantRepository, *, provider: str, plan: str
) -> Subscription:
    """One subscription per tenant (latest wins). First checkout parks it in
    'past_due'; a renewal checkout never downgrades an ACTIVE subscription
    (the customer keeps the plan until the period ends, R-B3)."""
    row = await session.execute(
        repo.tenant_filter(
            Subscription,
            select(Subscription)
            .order_by(Subscription.created_at.desc(), Subscription.id.desc())
            .limit(1),
        )
    )
    sub = row.scalars().first()
    if sub is None:
        sub = Subscription(
            tenant_id=repo.tenant_id, plan=plan, provider=provider, status="past_due"
        )
        session.add(sub)
    else:
        sub.plan = plan
        sub.provider = provider
        if sub.status != "active":
            sub.status = "past_due"
    await session.flush()
    return sub


async def start_checkout(
    session: AsyncSession, repo: TenantRepository, *, provider: str, plan: str
) -> dict[str, Any]:
    if provider not in CHECKOUT_PROVIDERS:
        raise ApiError(
            "ERR_VALIDATION", "manual invoices go through the manual-invoice endpoint", 400
        )
    price_for(plan)  # validates the plan before any write
    amount = invoice_amount(plan, await _seat_count(session, repo))
    sub = await _ensure_subscription(session, repo, provider=provider, plan=plan)
    cs = get_payment_provider(provider).create_checkout(
        reference=str(sub.id), amount=as_money(amount), plan=plan
    )
    inv = Invoice(
        tenant_id=repo.tenant_id,
        subscription_id=sub.id,
        amount=amount,
        provider=provider,
        external_id=cs.external_id,
        status="pending",
    )
    session.add(inv)
    await session.flush()
    data = _invoice_data(inv)
    data.update({"plan": plan, "checkout_url": cs.url})
    return data


async def create_manual_invoice(
    session: AsyncSession, repo: TenantRepository, *, plan: str
) -> dict[str, Any]:
    price_for(plan)
    amount = invoice_amount(plan, await _seat_count(session, repo))
    sub = await _ensure_subscription(session, repo, provider="manual", plan=plan)
    inv = Invoice(
        tenant_id=repo.tenant_id,
        subscription_id=sub.id,
        amount=amount,
        provider="manual",
        external_id=None,
        status="pending",
    )
    session.add(inv)
    await session.flush()
    data = _invoice_data(inv)
    data["plan"] = plan
    return data


async def _activate_subscription(
    session: AsyncSession, subscription_id: uuid.UUID, now: datetime
) -> None:
    row = await session.execute(
        select(Subscription).where(Subscription.id == subscription_id).with_for_update()
    )
    sub = row.scalars().first()
    if sub is None:
        return
    if sub.status != "active":
        sub.period_start = now
        base = now
    else:
        base = sub.period_end if (sub.period_end and sub.period_end > now) else now
    sub.status = "active"
    sub.period_end = base + timedelta(days=PERIOD_DAYS)
    await session.flush()  # mid-transaction readers (webhook chains) see it


async def mark_invoice_paid(
    session: AsyncSession, repo: TenantRepository, invoice_id: uuid.UUID
) -> dict[str, Any]:
    """Owner action on a manual invoice. The paid-once guard is the atomic
    status transition — a double mark matches 0 rows and conflicts (R-B3)."""
    now = datetime.now(timezone.utc)
    res = await session.execute(
        update(Invoice)
        .where(
            Invoice.id == invoice_id,
            Invoice.tenant_id == repo.tenant_id,
            Invoice.status.in_(PAIDABLE_STATUSES),
        )
        .values(status="paid", paid_at=now)
    )
    row = await session.execute(
        repo.tenant_filter(Invoice, select(Invoice).where(Invoice.id == invoice_id))
    )
    inv = row.scalars().first()
    if res.rowcount == 0:
        if inv is None:
            raise ApiError("ERR_NOT_FOUND", "invoice not found", 404)
        raise ApiError("ERR_CONFLICT", f"invoice is {inv.status}, not payable", 409)
    assert inv is not None  # rowcount 1 → the row exists
    if inv.subscription_id is not None:
        await _activate_subscription(session, inv.subscription_id, now)
    return _invoice_data(inv)


async def list_invoices(session: AsyncSession, repo: TenantRepository) -> list[dict[str, Any]]:
    rows = await session.execute(
        repo.tenant_filter(Invoice, select(Invoice).order_by(Invoice.created_at.desc()))
    )
    return [_invoice_data(inv) for inv in rows.scalars().all()]


async def _find_invoice_by_external(provider: str, external_id: str | None) -> Invoice | None:
    if not external_id:
        return None
    async with _admin_factory()() as session:
        row = await session.execute(
            select(Invoice)
            .where(Invoice.provider == provider, Invoice.external_id == external_id)
            .limit(1)
        )
        found: Invoice | None = row.scalars().first()
        return found


async def _apply_payment_event(invoice: Invoice, event: ProviderEvent) -> str:
    """Tenant-scoped apply: amount re-verified against our record (04_TRD
    §4.4), then the atomic paid-once guard, then subscription activation.
    Returns "processed" | "duplicate" | "ignored"."""
    if event.amount_minor is None:
        raise ApiError("ERR_AMOUNT_MISMATCH", "webhook carries no amount", 400)
    amount = (Decimal(event.amount_minor) / MINOR_UNITS).quantize(TWO_PLACES)
    async with SessionLocal() as session:
        async with session.begin():
            await session.execute(text(tenant_guc_sql(invoice.tenant_id)))
            repo = TenantRepository(session, invoice.tenant_id)
            row = await session.execute(
                repo.tenant_filter(Invoice, select(Invoice).where(Invoice.id == invoice.id))
            )
            current = row.scalars().first()
            if current is None or current.status == "refunded":
                return "ignored"
            if as_money(current.amount) != as_money(amount):
                raise ApiError("ERR_AMOUNT_MISMATCH", "webhook amount ≠ invoice amount", 400)
            if current.status == "paid":
                return "duplicate"
            res = await session.execute(
                update(Invoice)
                .where(Invoice.id == current.id, Invoice.status == current.status)
                .values(status="paid", paid_at=datetime.now(timezone.utc))
            )
            if res.rowcount == 0:
                return "duplicate"  # a concurrent processor won the transition
            if current.subscription_id is not None:
                await _activate_subscription(
                    session, current.subscription_id, datetime.now(timezone.utc)
                )
            return "processed"


async def process_stripe_event(
    payload: bytes,
    signature: str | None,
    *,
    provider: StripeProvider | None = None,
) -> dict[str, int]:
    """Signature verification (SDK construct_event) runs BEFORE any lookup;
    unknown objects/events are acked, not failed — providers retry on
    non-200 and retrying what we cannot route only burns the queue."""
    verifier: PaymentProvider = (
        provider if provider is not None else get_payment_provider("stripe")
    )
    event = verifier.verify_webhook(payload, signature)  # ERR_UNAUTHORIZED on bad sig
    counts = {"processed": 0, "duplicates": 0, "ignored": 0}
    if event.type not in PAID_EVENT_TYPES:
        counts["ignored"] += 1
        return counts
    invoice = await _find_invoice_by_external("stripe", event.external_id)
    if invoice is None:
        counts["ignored"] += 1
        return counts
    result = await _apply_payment_event(invoice, event)
    counts["duplicates" if result == "duplicate" else result] += 1
    return counts
