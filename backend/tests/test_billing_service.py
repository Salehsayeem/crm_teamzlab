"""P2.16 billing domain rules — subscriptions + invoices (05_Schema §2), the
manual fallback lifecycle (BRS), Stripe webhook idempotency, and the plan
limits seam (effective_plan consults subscriptions first).

Money rules: NUMERIC(14,2) + Decimal only, wire as fixed-point strings;
amount = plan price × active memberships (BRS per-user pricing, R-B2);
paid-once guards are DB-level status transitions, race-safe by construction
(UPDATE ... WHERE status IN (…) — the loser's UPDATE matches 0 rows).

Rulings (cost-if-wrong in the P2.16 report):
- R-B1  an active/trialing subscription overrides workspace plan; expired
  trial (trial_ends_at) applies only when no such subscription exists.
- R-B2  invoice amount = price × memberships with deactivated_at IS NULL.
- R-B3  checkout/first invoice parks the subscription in 'past_due'; a paid
  invoice activates it (period = 30d, extended from an unexpired period).
- R-I2  webhook dedupe = status guards + partial UNIQUE (provider,
  external_id) on invoices; NO processed_webhook_events table.
"""

import asyncio
import os
import threading
import uuid
from datetime import datetime, timedelta, timezone
from decimal import Decimal

import pytest
from sqlalchemy import CheckConstraint, Numeric, text

from app.core.responses import ApiError
from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

D = Decimal
NOW = datetime(2026, 11, 30, tzinfo=timezone.utc)

WS = "99999999-9999-4999-8999-999999999991"
OWNER = "88888888-8888-4888-8888-888888888881"
M2 = "88888888-8888-4888-8888-888888888882"  # active member
M3 = "88888888-8888-4888-8888-888888888883"  # deactivated member


# --- model spec (local mirrors of 05_Schema §2) --------------------------------


def _billing_tables() -> tuple[object, object]:
    import app.models.billing  # noqa: F401 — registers the tables
    from app.db.base import Base

    return Base.metadata.tables["subscriptions"], Base.metadata.tables["invoices"]


def test_billing_model_spec():
    subs, inv = _billing_tables()
    sub_cols = {c.name for c in subs.columns}
    assert {"id", "tenant_id", "plan", "provider", "status", "period_start",
            "period_end", "external_id", "created_at", "updated_at"} <= sub_cols
    inv_cols = {c.name for c in inv.columns}
    assert {"id", "tenant_id", "subscription_id", "amount", "provider",
            "external_id", "status", "paid_at", "created_at"} <= inv_cols
    # invoices hard-finish (05_Schema §2): created_at only, no updated_at
    assert "updated_at" not in inv_cols and "deleted_at" not in inv_cols


def test_billing_money_columns_numeric_14_2():
    subs, inv = _billing_tables()
    c = inv.columns["amount"]
    assert isinstance(c.type, Numeric)
    assert c.type.precision == 14 and c.type.scale == 2
    assert c.nullable is False
    assert subs.columns["tenant_id"].nullable is False
    assert inv.columns["tenant_id"].nullable is False
    assert inv.columns["subscription_id"].nullable is True  # standalone invoices


def test_billing_check_constraints():
    subs, inv = _billing_tables()
    sub_checks = [str(c.sqltext) for c in subs.constraints if isinstance(c, CheckConstraint)]
    assert any(
        all(p in s for p in ("bkash", "nagad", "stripe", "manual")) for s in sub_checks
    )
    assert any(
        all(s_ in str(s) for s_ in ("trialing", "active", "past_due", "canceled"))
        for s in sub_checks
    )
    inv_checks = [str(c.sqltext) for c in inv.constraints if isinstance(c, CheckConstraint)]
    assert any(
        all(s_ in str(s) for s_ in ("pending", "paid", "failed", "refunded"))
        for s in inv_checks
    )
    assert any("amount > 0" in s for s in inv_checks)


def test_billing_tenant_leads_every_table():
    subs, inv = _billing_tables()
    assert subs.columns["tenant_id"].nullable is False
    assert inv.columns["tenant_id"].nullable is False


def test_draft_migration_spec():
    src = (
        __import__("pathlib").Path(__file__).parents[1]
        / "alembic"
        / "versions"
        / "draft_0011_billing.py"
    ).read_text(encoding="utf-8")
    assert 'revision: str = "0013"' in src
    assert 'down_revision: str | None = "0012"' in src
    assert "chained in wave-3 integration (0013)" in src
    assert "sa.Numeric(14, 2)" in src
    assert 'add_tenant_policy("subscriptions")' in src
    assert 'add_tenant_policy("invoices")' in src
    # webhook idempotency anchor: UNIQUE where not null (R-I2)
    assert "external_id IS NOT NULL" in src


# --- money tables (local TDD) ---------------------------------------------------


PRICE_CASES = [
    # (plan, seats, expected wire amount) — BRS §6 BDT per-user monthly
    ("starter", 1, "499.00"),
    ("starter", 3, "1497.00"),
    ("pro", 5, "4995.00"),
    ("business", 5, "12495.00"),
]


@pytest.mark.parametrize(("plan", "seats", "expected"), PRICE_CASES)
def test_invoice_amount_price_times_seats(plan: str, seats: int, expected: str) -> None:
    from app.services import billing_service

    amount = billing_service.invoice_amount(plan, seats)
    assert isinstance(amount, D)
    assert billing_service.as_money(amount) == expected


def test_price_catalog_is_decimal_bd():
    from app.services import billing_service

    assert billing_service.PLANS == {
        "starter": D("499.00"),
        "pro": D("999.00"),
        "business": D("2499.00"),
    }
    for price in billing_service.PLANS.values():
        assert isinstance(price, D)


@pytest.mark.parametrize("plan", ["free", "", "mystery"])
def test_unknown_plan_rejected(plan: str) -> None:
    from app.services import billing_service

    with pytest.raises(ApiError) as ei:
        billing_service.price_for(plan)
    assert ei.value.code == "ERR_VALIDATION"


# --- DB-bound (R-P06: local PG18 via backend/.env) ------------------------------


def _seed_billing(admin: object) -> dict[str, str]:
    ids = {"tenant": WS, "owner": OWNER, "m2": M2, "m3": M3}
    with admin.begin() as conn:  # type: ignore[attr-defined]
        conn.execute(
            text(
                "INSERT INTO workspaces (id, name, plan, trial_ends_at) "
                "VALUES (:t, 'BillT', 'free', now() - interval '1 hour')"
            ),
            {"t": ids["tenant"]},
        )
        conn.execute(
            text("INSERT INTO users (id, phone) VALUES (:u, :p)"),
            {"u": ids["owner"], "p": "+8801733330001"},
        )
        conn.execute(
            text("INSERT INTO users (id, phone) VALUES (:u, :p)"),
            {"u": ids["m2"], "p": "+8801733330002"},
        )
        conn.execute(
            text("INSERT INTO users (id, phone) VALUES (:u, :p)"),
            {"u": ids["m3"], "p": "+8801733330003"},
        )
        for uid in (ids["owner"], ids["m2"]):
            conn.execute(
                text(
                    "INSERT INTO user_memberships (tenant_id, user_id, role, joined_at) "
                    "VALUES (:t, :u, 'member', now())"
                ),
                {"t": ids["tenant"], "u": uid},
            )
        conn.execute(
            text(
                "INSERT INTO user_memberships (tenant_id, user_id, role, joined_at, "
                "deactivated_at) VALUES (:t, :u, 'member', now(), now())"
            ),
            {"t": ids["tenant"], "u": ids["m3"]},
        )
    return ids


@pytest.fixture()
def billing_seed(migrated_db, pg_engines, monkeypatch):  # noqa: F811
    admin, _app = pg_engines
    os.environ["DATABASE_URL"] = os.environ["TEST_DATABASE_URL"]
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    from app.core.config import get_settings
    from app.db.session import reset_engines
    from app.services import billing_service

    get_settings.cache_clear()
    reset_engines()
    billing_service.reset_billing_engines()
    ids = _seed_billing(admin)
    yield ids
    with admin.begin() as conn:
        for stmt in (
            "DELETE FROM invoices WHERE tenant_id = :t",
            "DELETE FROM subscriptions WHERE tenant_id = :t",
            "DELETE FROM stages WHERE tenant_id = :t",
            "DELETE FROM pipelines WHERE tenant_id = :t",
            "DELETE FROM user_memberships WHERE tenant_id = :t",
            "DELETE FROM workspaces WHERE id = :t",
        ):
            conn.execute(text(stmt), {"t": ids["tenant"]})
        for uid in (ids["owner"], ids["m2"], ids["m3"]):
            conn.execute(text("DELETE FROM users WHERE id = :u"), {"u": uid})
    os.environ.pop("DATABASE_URL", None)
    os.environ.pop("APP_DATABASE_URL", None)
    get_settings.cache_clear()
    reset_engines()
    billing_service.reset_billing_engines()


def _scoped(app_engine: object, tid: str, coro_fn):  # noqa: ANN001
    from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

    async def scenario():
        engine = create_async_engine(app_engine.url.render_as_string(hide_password=False))
        try:
            async with AsyncSession(engine) as session:
                async with session.begin():
                    await session.execute(text(f"SET LOCAL app.tenant_id = '{tid}'"))
                    return await coro_fn(session)
        finally:
            await engine.dispose()

    return asyncio.run(scenario())


# --- manual fallback lifecycle (BRS: the fully working path) --------------------


def test_manual_invoice_created_pending_with_seat_pricing(billing_seed, pg_engines) -> None:  # noqa: F811
    _admin, app = pg_engines
    ids = billing_seed

    async def scenario(session):
        from app.db.repository import TenantRepository
        from app.services import billing_service

        repo = TenantRepository(session, uuid.UUID(ids["tenant"]))
        data = await billing_service.create_manual_invoice(session, repo, plan="starter")
        assert data["status"] == "pending"
        assert data["provider"] == "manual"
        assert data["amount"] == "998.00"  # 499 × 2 ACTIVE members (R-B2)
        assert uuid.UUID(data["subscription_id"])
        subs = await session.execute(
            text("SELECT status, plan, provider FROM subscriptions WHERE tenant_id = :t"),
            {"t": ids["tenant"]},
        )
        row = subs.first()
        assert row is not None
        assert (row[0], row[1], row[2]) == ("past_due", "starter", "manual")
        return data

    data = _scoped(app, ids["tenant"], scenario)
    assert data["amount"] == "998.00"


def test_mark_paid_activates_subscription_30d(billing_seed, pg_engines) -> None:  # noqa: F811
    _admin, app = pg_engines
    ids = billing_seed

    async def scenario(session):
        from app.db.repository import TenantRepository
        from app.services import billing_service

        repo = TenantRepository(session, uuid.UUID(ids["tenant"]))
        inv = await billing_service.create_manual_invoice(session, repo, plan="starter")
        res = await billing_service.mark_invoice_paid(
            session, repo, uuid.UUID(inv["id"])
        )
        assert res["status"] == "paid"
        assert res["paid_at"] is not None
        sub = (
            await session.execute(
                text(
                    "SELECT status, plan, period_start, period_end FROM subscriptions "
                    "WHERE tenant_id = :t"
                ),
                {"t": ids["tenant"]},
            )
        ).first()
        assert (sub[0], sub[1]) == ("active", "starter")
        assert (sub[3] - sub[2]) == timedelta(days=30)
        # R-B1: the active subscription now drives the effective plan
        from app.services import limits_service

        plan = await limits_service.subscription_plan(session, uuid.UUID(ids["tenant"]))
        assert plan == "starter"
        return res

    _scoped(app, ids["tenant"], scenario)


def test_double_mark_paid_conflicts(billing_seed, pg_engines) -> None:  # noqa: F811
    _admin, app = pg_engines
    ids = billing_seed

    async def scenario(session):
        from app.db.repository import TenantRepository
        from app.services import billing_service

        repo = TenantRepository(session, uuid.UUID(ids["tenant"]))
        inv = await billing_service.create_manual_invoice(session, repo, plan="pro")
        iid = uuid.UUID(inv["id"])
        await billing_service.mark_invoice_paid(session, repo, iid)
        with pytest.raises(ApiError) as ei:
            await billing_service.mark_invoice_paid(session, repo, iid)
        assert (ei.value.code, ei.value.status) == ("ERR_CONFLICT", 409)

    _scoped(app, ids["tenant"], scenario)


def test_mark_paid_race_exactly_one_wins(billing_seed, pg_engines) -> None:  # noqa: F811
    admin, app = pg_engines
    ids = billing_seed

    async def create(session):
        from app.db.repository import TenantRepository
        from app.services import billing_service

        repo = TenantRepository(session, uuid.UUID(ids["tenant"]))
        return await billing_service.create_manual_invoice(session, repo, plan="starter")

    inv = _scoped(app, ids["tenant"], create)
    iid = inv["id"]
    out1: dict = {}
    out2: dict = {}

    def _mark(out: dict) -> None:
        from sqlalchemy import create_engine
        from sqlalchemy.orm import Session

        engine = create_engine(app.url.render_as_string(hide_password=False))
        try:
            with Session(engine) as session:
                with session.begin():
                    session.execute(text(f"SET LOCAL app.tenant_id = '{ids['tenant']}'"))
                    row = session.execute(
                        text(
                            "UPDATE invoices SET status = 'paid', paid_at = now() "
                            "WHERE id = :i AND tenant_id = :t "
                            "AND status IN ('pending', 'failed')"
                        ),
                        {"i": uuid.UUID(iid), "t": ids["tenant"]},
                    )
                    out["rows"] = row.rowcount
        finally:
            engine.dispose()

    th1 = threading.Thread(target=_mark, args=(out1,))
    th2 = threading.Thread(target=_mark, args=(out2,))
    th1.start()
    th2.start()
    th1.join(timeout=30)
    th2.join(timeout=30)
    assert sorted([out1["rows"], out2["rows"]]) == [0, 1]
    with admin.begin() as conn:
        statuses = conn.execute(
            text("SELECT status FROM invoices WHERE id = :i"), {"i": uuid.UUID(iid)}
        ).scalars().all()
        assert statuses == ["paid"]


def test_list_invoices_wire_money_strings(billing_seed, pg_engines) -> None:  # noqa: F811
    _admin, app = pg_engines
    ids = billing_seed

    async def scenario(session):
        from app.db.repository import TenantRepository
        from app.services import billing_service

        repo = TenantRepository(session, uuid.UUID(ids["tenant"]))
        await billing_service.create_manual_invoice(session, repo, plan="business")
        rows = await billing_service.list_invoices(session, repo)
        assert len(rows) == 1
        row = rows[0]
        assert row["amount"] == "4998.00"  # 2499 × 2, string never float
        assert isinstance(row["amount"], str)
        assert row["status"] == "pending"

    _scoped(app, ids["tenant"], scenario)


# --- checkout (Stripe/bKash/Nagad stubs) ----------------------------------------


def test_checkout_creates_pending_invoice_with_provider_id(billing_seed, pg_engines) -> None:  # noqa: F811
    _admin, app = pg_engines
    ids = billing_seed

    async def scenario(session):
        from app.db.repository import TenantRepository
        from app.services import billing_service

        repo = TenantRepository(session, uuid.UUID(ids["tenant"]))
        data = await billing_service.start_checkout(
            session, repo, provider="stripe", plan="pro"
        )
        assert data["status"] == "pending"
        assert data["amount"] == "1998.00"  # 999 × 2 active members
        assert data["external_id"].startswith("cs_test_")
        assert "checkout.stripe.invalid" in data["checkout_url"]
        row = (
            await session.execute(
                text("SELECT provider, external_id FROM invoices WHERE tenant_id = :t"),
                {"t": ids["tenant"]},
            )
        ).first()
        assert (row[0], row[1]) == ("stripe", data["external_id"])

    _scoped(app, ids["tenant"], scenario)


def test_checkout_does_not_downgrade_active_subscription(billing_seed, pg_engines) -> None:  # noqa: F811
    """A renewal checkout while active must NOT park the subscription in
    past_due — the customer keeps the plan until the period ends (R-B3)."""
    _admin, app = pg_engines
    ids = billing_seed

    async def scenario(session):
        from app.db.repository import TenantRepository
        from app.services import billing_service

        repo = TenantRepository(session, uuid.UUID(ids["tenant"]))
        inv = await billing_service.create_manual_invoice(session, repo, plan="pro")
        await billing_service.mark_invoice_paid(session, repo, uuid.UUID(inv["id"]))
        await billing_service.start_checkout(session, repo, provider="stripe", plan="pro")
        sub = (
            await session.execute(
                text("SELECT status FROM subscriptions WHERE tenant_id = :t"),
                {"t": ids["tenant"]},
            )
        ).scalar()
        assert sub == "active"

    _scoped(app, ids["tenant"], scenario)


@pytest.mark.parametrize(
    ("provider", "plan"),
    [("manual", "starter"), ("stripe", "free"), ("paypal", "starter")],
)
def test_checkout_invalid_provider_or_plan(provider: str, plan: str) -> None:
    from app.db.repository import TenantRepository
    from app.services import billing_service

    async def scenario(session):
        repo = TenantRepository(session, uuid.UUID(WS))
        with pytest.raises(ApiError) as ei:
            await billing_service.start_checkout(session, repo, provider=provider, plan=plan)
        assert ei.value.code == "ERR_VALIDATION"

    asyncio.run(scenario(None))  # validation fires before any DB access


# --- webhook processing (signature-verified upstream; idempotent apply) ---------


def _stripe_event(
    external_id: str, amount_minor: int, etype: str = "checkout.session.completed"
) -> bytes:
    import json

    return json.dumps(
        {
            "id": f"evt_{external_id}",
            "object": "event",
            "type": etype,
            "data": {"object": {"id": external_id, "amount_total": amount_minor}},
        }
    ).encode()


def _signed(body: bytes) -> str:
    import hashlib
    import hmac
    import time as _t

    t = int(_t.time())
    mac = hmac.new(b"whsec_test", f"{t}.".encode() + body, hashlib.sha256).hexdigest()
    return f"t={t},v1={mac}"


def _stripe_provider():
    from app.services.payment_providers import StripeProvider

    return StripeProvider("whsec_test")


def test_webhook_marks_invoice_paid_and_activates(billing_seed, pg_engines) -> None:  # noqa: F811
    admin, app = pg_engines
    ids = billing_seed
    from app.services import billing_service

    async def checkout(session):
        from app.db.repository import TenantRepository
        from app.services import billing_service

        return await billing_service.start_checkout(
            session, TenantRepository(session, uuid.UUID(ids["tenant"])),
            provider="stripe", plan="pro",
        )

    data = _scoped(app, ids["tenant"], checkout)
    counts = asyncio.run(
        billing_service.process_stripe_event(
            _stripe_event(data["external_id"], 199800),
            _signed(_stripe_event(data["external_id"], 199800)),
            provider=_stripe_provider(),
        )
    )
    assert counts == {"processed": 1, "duplicates": 0, "ignored": 0}
    with admin.begin() as conn:
        inv = conn.execute(
            text("SELECT status, paid_at FROM invoices WHERE tenant_id = :t"),
            {"t": ids["tenant"]},
        ).first()
        assert (inv[0], inv[1] is not None) == ("paid", True)
        sub = conn.execute(
            text("SELECT status, plan FROM subscriptions WHERE tenant_id = :t"),
            {"t": ids["tenant"]},
        ).first()
        assert (sub[0], sub[1]) == ("active", "pro")


def test_webhook_replay_is_duplicate_noop(billing_seed, pg_engines) -> None:  # noqa: F811
    _admin, app = pg_engines
    ids = billing_seed
    from app.services import billing_service

    async def checkout(session):
        from app.db.repository import TenantRepository
        from app.services import billing_service

        return await billing_service.start_checkout(
            session, TenantRepository(session, uuid.UUID(ids["tenant"])),
            provider="stripe", plan="starter",
        )

    data = _scoped(app, ids["tenant"], checkout)
    body = _stripe_event(data["external_id"], 99800)
    first = asyncio.run(
        billing_service.process_stripe_event(body, _signed(body), provider=_stripe_provider())
    )
    assert first == {"processed": 1, "duplicates": 0, "ignored": 0}
    counts = asyncio.run(
        billing_service.process_stripe_event(body, _signed(body), provider=_stripe_provider())
    )
    assert counts == {"processed": 0, "duplicates": 1, "ignored": 0}
    admin, _app = pg_engines
    with admin.begin() as conn:
        n_paid = conn.execute(
            text("SELECT count(*) FROM invoices WHERE tenant_id = :t AND status = 'paid'"),
            {"t": ids["tenant"]},
        ).scalar()
        assert int(n_paid) == 1  # replay mutated nothing


def test_webhook_amount_mismatch_rejected(billing_seed, pg_engines) -> None:  # noqa: F811
    """04_TRD §4.4: provider signature AND amount re-verification against our
    record — a paid webhook for the wrong amount must not enrich anyone."""
    _admin, app = pg_engines
    ids = billing_seed
    from app.services import billing_service

    async def checkout(session):
        from app.db.repository import TenantRepository
        from app.services import billing_service

        return await billing_service.start_checkout(
            session, TenantRepository(session, uuid.UUID(ids["tenant"])),
            provider="stripe", plan="starter",
        )

    data = _scoped(app, ids["tenant"], checkout)
    body = _stripe_event(data["external_id"], 100)  # 1.00 vs our 998.00
    with pytest.raises(ApiError) as ei:
        asyncio.run(
            billing_service.process_stripe_event(body, _signed(body), provider=_stripe_provider())
        )
    assert ei.value.code == "ERR_AMOUNT_MISMATCH"
    admin, _app = pg_engines
    with admin.begin() as conn:
        status = conn.execute(
            text("SELECT status FROM invoices WHERE tenant_id = :t"), {"t": ids["tenant"]}
        ).scalar()
        sub = conn.execute(
            text("SELECT count(*) FROM subscriptions WHERE tenant_id = :t AND status = 'active'"),
            {"t": ids["tenant"]},
        ).scalar()
        assert status == "pending"  # unchanged
        assert int(sub) == 0


def test_webhook_unknown_external_id_ignored(billing_seed, pg_engines) -> None:  # noqa: F811
    from app.services import billing_service

    body = _stripe_event("cs_unknown", 99900)
    counts = asyncio.run(
        billing_service.process_stripe_event(body, _signed(body), provider=_stripe_provider())
    )
    assert counts == {"processed": 0, "duplicates": 0, "ignored": 1}


def test_webhook_unrelated_event_type_ignored(billing_seed, pg_engines) -> None:  # noqa: F811
    _admin, app = pg_engines
    ids = billing_seed
    from app.services import billing_service

    async def checkout(session):
        from app.db.repository import TenantRepository
        from app.services import billing_service

        return await billing_service.start_checkout(
            session, TenantRepository(session, uuid.UUID(ids["tenant"])),
            provider="stripe", plan="starter",
        )

    data = _scoped(app, ids["tenant"], checkout)
    body = _stripe_event(data["external_id"], 99800, etype="customer.created")
    counts = asyncio.run(
        billing_service.process_stripe_event(body, _signed(body), provider=_stripe_provider())
    )
    assert counts["ignored"] == 1


def test_webhook_recovers_failed_invoice(billing_seed, pg_engines) -> None:  # noqa: F811
    """Stripe retries after payment_failed: a paid webhook may recover a
    'failed' invoice, never a 'refunded' one."""
    _admin, app = pg_engines
    ids = billing_seed
    from app.services import billing_service

    async def checkout(session):
        from app.db.repository import TenantRepository
        from app.services import billing_service

        return await billing_service.start_checkout(
            session, TenantRepository(session, uuid.UUID(ids["tenant"])),
            provider="stripe", plan="starter",
        )

    data = _scoped(app, ids["tenant"], checkout)
    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(
            text("UPDATE invoices SET status = 'failed' WHERE tenant_id = :t"),
            {"t": ids["tenant"]},
        )
    body = _stripe_event(data["external_id"], 99800)
    counts = asyncio.run(
        billing_service.process_stripe_event(body, _signed(body), provider=_stripe_provider())
    )
    assert counts == {"processed": 1, "duplicates": 0, "ignored": 0}


# --- plan-gating seam (R-B1) -----------------------------------------------------


def test_subscription_plan_states(billing_seed, pg_engines) -> None:  # noqa: F811
    _admin, app = pg_engines
    ids = billing_seed

    async def scenario(session):
        from app.db.repository import TenantRepository
        from app.services import billing_service, limits_service

        tid = uuid.UUID(ids["tenant"])
        repo = TenantRepository(session, tid)
        assert await limits_service.subscription_plan(session, tid) is None  # no sub
        inv = await billing_service.create_manual_invoice(session, repo, plan="pro")
        # past_due ≠ unlocked — an unpaid checkout must not open the gates
        assert await limits_service.subscription_plan(session, tid) is None
        await billing_service.mark_invoice_paid(session, repo, uuid.UUID(inv["id"]))
        assert await limits_service.subscription_plan(session, tid) == "pro"
        # canceled → falls back to the trial seam (expired here → free)
        await session.execute(
            text("UPDATE subscriptions SET status = 'canceled' WHERE tenant_id = :t"),
            {"t": ids["tenant"]},
        )
        assert await limits_service.subscription_plan(session, tid) is None

    _scoped(app, ids["tenant"], scenario)


def test_active_subscription_unlocks_pipeline_cap(billing_seed, pg_engines) -> None:  # noqa: F811
    """Free workspace (expired trial) at the 1-pipeline cap: an active manual
    subscription unlocks creation; cancellation re-arms the cap (R-B1)."""
    _admin, app = pg_engines
    ids = billing_seed
    pid = "77777777-7777-4777-8777-777777777771"

    with _admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO pipelines (id, tenant_id, name, position) "
                "VALUES (:p, :t, 'P1', 0)"
            ),
            {"p": pid, "t": ids["tenant"]},
        )

    async def create(session):
        from app.services import deals_service

        return await deals_service.create_pipeline(
            session,
            uuid.UUID(ids["tenant"]),
            "P2",
            [
                {"name": "New", "probability": 10},
                {"name": "Won", "probability": 100},
                {"name": "Lost", "probability": 0},
            ],
        )

    async def unlock(session):
        from app.db.repository import TenantRepository
        from app.services import billing_service

        repo = TenantRepository(session, uuid.UUID(ids["tenant"]))
        inv = await billing_service.create_manual_invoice(session, repo, plan="starter")
        await billing_service.mark_invoice_paid(session, repo, uuid.UUID(inv["id"]))

    with pytest.raises(ApiError) as ei:
        _scoped(app, ids["tenant"], create)
    assert ei.value.code == "ERR_PIPELINE_LIMIT"  # free cap armed

    _scoped(app, ids["tenant"], unlock)  # paid manual subscription
    assert _scoped(app, ids["tenant"], create)["name"] == "P2"  # unlocked

    async def cancel(session):
        await session.execute(
            text("UPDATE subscriptions SET status = 'canceled' WHERE tenant_id = :t"),
            {"t": ids["tenant"]},
        )

    _scoped(app, ids["tenant"], cancel)
    with pytest.raises(ApiError) as ei:
        _scoped(app, ids["tenant"], create)
    assert ei.value.code == "ERR_PIPELINE_LIMIT"  # cap re-armed


# --- RLS (tenant-leak guard, CI-blocking rule 8) ---------------------------------


def test_billing_rls_no_tenant_guc_zero_rows(pg_engines, billing_seed) -> None:  # noqa: F811
    _admin, app_engine = pg_engines
    with app_engine.begin() as conn:
        assert conn.execute(text("SELECT count(*) FROM subscriptions")).scalar() == 0
        assert conn.execute(text("SELECT count(*) FROM invoices")).scalar() == 0


def test_billing_rls_other_tenant_sees_zero_rows(pg_engines, billing_seed) -> None:  # noqa: F811
    _admin, app_engine = pg_engines
    other = uuid.uuid4()
    with app_engine.connect() as conn:
        with conn.begin():
            conn.execute(text(f"SET LOCAL app.tenant_id = '{other}'"))
            assert conn.execute(text("SELECT count(*) FROM subscriptions")).scalar() == 0
            assert conn.execute(text("SELECT count(*) FROM invoices")).scalar() == 0
