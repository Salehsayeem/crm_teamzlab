"""Dues + payments (khata) — FR-601/602/603.

Locked money rules (05_Schema §1): NUMERIC(14,2) + Decimal only, never float;
balance is always derived (total − Σ payments) and never stored. Overpayment
is rejected by the payments_no_overpay DB trigger (race-safe via a FOR UPDATE
lock on the dues row) and surfaced here as ERR_OVERPAY; the app-side
would_overpay pre-check gives the same answer without hitting the trigger.
Gate roles per 02_AppFlow §2: manage owner/admin, read owner/admin/viewer."""

import uuid
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.responses import ApiError
from app.db.repository import TenantRepository
from app.models.dues import DuesAccount, Payment

TWO_PLACES = Decimal("0.01")
ZERO = Decimal("0.00")
# FR-603 aging buckets (R-D2): days past due_date with outstanding balance
BUCKETS = ("current", "1_30", "31_60", "61_90", "90_plus")


def as_money(value: Decimal) -> str:
    """Fixed-point wire format — money never crosses the API as JSON floats."""
    return str(Decimal(value).quantize(TWO_PLACES))


def balance_of(total: Decimal, paid: Decimal) -> Decimal:
    return (total - paid).quantize(TWO_PLACES)


def days_overdue(due_date: date | None, today: date) -> int | None:
    if due_date is None:
        return None
    return (today - due_date).days


def aging_bucket(days: int | None) -> str:
    if days is None or days <= 0:
        return "current"
    if days <= 30:
        return "1_30"
    if days <= 60:
        return "31_60"
    if days <= 90:
        return "61_90"
    return "90_plus"


def would_overpay(total: Decimal, paid: Decimal, amount: Decimal) -> bool:
    """App-side mirror of the trigger rule: strictly greater fails; an exact
    settling payment passes."""
    return paid + amount > total


def is_overpay_db_error(exc: object) -> bool:
    """True when a DB error is the payments_no_overpay trigger RAISE."""
    orig = getattr(exc, "orig", exc)
    message = str(orig)
    if "ERR_OVERPAY" in message:
        return True
    return getattr(orig, "sqlstate", None) == "P0001" and "dues" in message


def can_manage_dues(role: str) -> bool:
    return role in ("owner", "admin")


def can_read_dues(role: str) -> bool:
    return role in ("owner", "admin", "viewer")


def _dues_data(acc: DuesAccount, paid: Decimal) -> dict[str, Any]:
    balance = balance_of(acc.total, paid)
    bucket = aging_bucket(days_overdue(acc.due_date, date.today()))
    return {
        "id": str(acc.id),
        "contact_id": str(acc.contact_id),
        "deal_id": str(acc.deal_id) if acc.deal_id is not None else None,
        "title": acc.title,
        "total": as_money(acc.total),
        "paid": as_money(paid),
        "balance": as_money(balance),
        "status": acc.status,
        "due_date": acc.due_date.isoformat() if acc.due_date is not None else None,
        "aging": bucket if balance > ZERO else "current",
    }


def _payment_data(pay: Payment) -> dict[str, Any]:
    return {
        "id": str(pay.id),
        "amount": as_money(pay.amount),
        "method": pay.method,
        "paid_at": pay.paid_at.isoformat() if pay.paid_at is not None else None,
        "receipt_file_id": (
            str(pay.receipt_file_id) if pay.receipt_file_id is not None else None
        ),
        "note": pay.note,
        "entered_by": str(pay.entered_by),
        "created_at": pay.created_at.isoformat(),
    }


def _paid_sum() -> Any:
    """Derived Σ payments per dues row (balance is never stored, FR-602)."""
    return (
        select(func.coalesce(func.sum(Payment.amount), ZERO))
        .where(Payment.dues_account_id == DuesAccount.id)
        .correlate(DuesAccount)
        .scalar_subquery()
    )


async def _account_paid(session: AsyncSession, dues_id: uuid.UUID) -> Decimal:
    res = await session.execute(
        select(func.coalesce(func.sum(Payment.amount), ZERO)).where(
            Payment.dues_account_id == dues_id
        )
    )
    return Decimal(str(res.scalar_one()))


async def _insert_payment(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    user_id: uuid.UUID,
    dues_account_id: uuid.UUID,
    amount: Decimal,
    method: str,
    paid_at: date | None,
    receipt_file_id: uuid.UUID | None,
    note: str | None,
) -> Payment:
    pay = Payment(
        tenant_id=tenant_id,
        dues_account_id=dues_account_id,
        amount=amount,
        method=method,
        paid_at=paid_at,
        receipt_file_id=receipt_file_id,
        note=note,
        entered_by=user_id,
    )
    session.add(pay)
    try:
        await session.flush()
    except DBAPIError as exc:
        if is_overpay_db_error(exc):
            raise ApiError("ERR_OVERPAY", "payment exceeds remaining balance", 400) from exc
        raise
    return pay


async def create_dues(
    session: AsyncSession,
    repo: TenantRepository,
    user_id: uuid.UUID,
    *,
    contact_id: uuid.UUID,
    deal_id: uuid.UUID | None,
    title: str,
    total: Decimal,
    due_date: date | None,
    advance: Decimal | None,
    advance_method: str,
) -> dict[str, Any]:
    acc = DuesAccount(
        tenant_id=repo.tenant_id,
        contact_id=contact_id,
        deal_id=deal_id,
        title=title,
        total=total,
        due_date=due_date,
        created_by=user_id,
    )
    session.add(acc)
    await session.flush()
    paid = ZERO
    if advance is not None:
        # the advance is the first payment entry (FR-601); trigger still guards it
        await _insert_payment(
            session, repo.tenant_id, user_id, acc.id, advance, advance_method, None, None, None
        )
        paid = advance
    return _dues_data(acc, paid)


async def add_payment(
    session: AsyncSession,
    repo: TenantRepository,
    user_id: uuid.UUID,
    dues_id: uuid.UUID,
    *,
    amount: Decimal,
    method: str,
    paid_at: date | None,
    receipt_file_id: uuid.UUID | None,
    note: str | None,
) -> dict[str, Any]:
    stmt = repo.tenant_filter(
        DuesAccount, select(DuesAccount).where(DuesAccount.id == dues_id)
    ).with_for_update()
    acc = (await session.execute(stmt)).scalar_one_or_none()
    if acc is None:
        raise ApiError("ERR_NOT_FOUND", "dues account not found", 404)
    paid = await _account_paid(session, dues_id)
    if would_overpay(acc.total, paid, amount):
        raise ApiError("ERR_OVERPAY", "payment exceeds remaining balance", 400)
    pay = await _insert_payment(
        session, repo.tenant_id, user_id, acc.id, amount, method, paid_at, receipt_file_id, note
    )
    balance = balance_of(acc.total, paid + amount)
    status = acc.status
    if balance == ZERO and status == "open":
        status = "settled"  # derived threshold (R-D3): balance 0 ⇒ settled
        acc.status = status
    return {
        "payment_id": str(pay.id),
        "dues_id": str(acc.id),
        "balance": as_money(balance),
        "status": status,
    }


async def list_dues(session: AsyncSession, repo: TenantRepository) -> dict[str, Any]:
    """FR-603 dashboard: summary totals + per-account rows with aging — one query."""
    stmt = repo.tenant_filter(
        DuesAccount,
        select(DuesAccount, _paid_sum()).order_by(
            DuesAccount.created_at.desc(), DuesAccount.id
        ),
    )
    rows = (await session.execute(stmt)).all()
    summary: dict[str, Decimal] = {
        "outstanding": ZERO,
        "overdue": ZERO,
        **{bucket: ZERO for bucket in BUCKETS},
    }
    items: list[dict[str, Any]] = []
    for acc, paid in rows:
        row = _dues_data(acc, Decimal(str(paid)))
        items.append(row)
        if acc.status == "written_off":
            continue
        balance = Decimal(row["balance"])
        summary["outstanding"] += balance
        summary[row["aging"]] += balance
        if balance > ZERO and row["aging"] != "current":
            summary["overdue"] += balance
    return {
        "summary": {key: as_money(value) for key, value in summary.items()},
        "items": items,
    }


async def get_statement(
    session: AsyncSession, repo: TenantRepository, dues_id: uuid.UUID
) -> dict[str, Any]:
    """FR-601/602 statement data: account + payment entries + derived balance."""
    stmt = repo.tenant_filter(
        DuesAccount, select(DuesAccount, _paid_sum()).where(DuesAccount.id == dues_id)
    )
    row = (await session.execute(stmt)).first()
    if row is None:
        raise ApiError("ERR_NOT_FOUND", "dues account not found", 404)
    acc, paid = row
    pays = (
        (
            await session.execute(
                repo.tenant_filter(
                    Payment,
                    select(Payment)
                    .where(Payment.dues_account_id == dues_id)
                    .order_by(Payment.created_at.asc(), Payment.id),
                )
            )
        )
        .scalars()
        .all()
    )
    data = _dues_data(acc, Decimal(str(paid)))
    data["payments"] = [_payment_data(pay) for pay in pays]
    return data
