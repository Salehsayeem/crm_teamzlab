"""P2.16 billing API contract — owner-only gates (FR-901: billing.manage),
JWT tenant binding, webhook signature gate (fail closed) on a local app.

The router is mounted on a local FastAPI app (test_tenant_leak pattern) — it
is NOT wired into app.main (controller mounts)."""

import json
import os
import uuid

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.core.responses import install_exception_handlers
from app.core.tenant import TenantClaims, get_claims, tenant_session
from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

TID = uuid.uuid4()
SUB = uuid.uuid4()
INV = uuid.uuid4()

CANNED = {"id": "inv-1", "amount": "998.00", "status": "pending"}


def _client(role: str) -> TestClient:
    from app.api.v1 import billing as billing_mod

    app = FastAPI()
    install_exception_handlers(app)
    app.include_router(billing_mod.router, prefix="/api/v1")
    claims = TenantClaims(sub=SUB, tid=TID, role=role)

    async def fake_session():
        yield object()

    app.dependency_overrides[get_claims] = lambda: claims
    app.dependency_overrides[tenant_session] = fake_session
    return TestClient(app)


def _fake_service(monkeypatch: pytest.MonkeyPatch) -> dict[str, list]:
    calls: dict[str, list] = {}

    async def fake(*args, **kwargs):
        name = kwargs.pop("_n")
        calls.setdefault(name, []).append(kwargs)
        return CANNED

    from app.services import billing_service

    for fn in ("start_checkout", "create_manual_invoice", "mark_invoice_paid", "list_invoices"):
        monkeypatch.setattr(billing_service, fn, lambda *a, _n=fn, **k: fake(_n=_n, *a, **k))
    return calls


ACTIONS = {
    "checkout": lambda c: c.post(
        "/api/v1/billing/checkout", json={"provider": "stripe", "plan": "pro"}
    ),
    "manual_invoice": lambda c: c.post("/api/v1/billing/manual-invoice", json={"plan": "starter"}),
    "mark_paid": lambda c: c.post(f"/api/v1/billing/manual-invoice/{INV}/mark-paid"),
    "invoices": lambda c: c.get("/api/v1/billing/invoices"),
}

GATE_CASES = [
    # (role, action, expected status) — billing.manage is owner-only (FR-901)
    ("owner", "checkout", 200),
    ("admin", "checkout", 403),
    ("member", "checkout", 403),
    ("viewer", "checkout", 403),
    ("owner", "manual_invoice", 200),
    ("admin", "manual_invoice", 403),
    ("member", "manual_invoice", 403),
    ("viewer", "manual_invoice", 403),
    ("owner", "mark_paid", 200),
    ("admin", "mark_paid", 403),
    ("member", "mark_paid", 403),
    ("viewer", "mark_paid", 403),
    ("owner", "invoices", 200),
    ("admin", "invoices", 403),
    ("member", "invoices", 403),
    ("viewer", "invoices", 403),
]


@pytest.mark.parametrize(("role", "action", "status"), GATE_CASES)
def test_role_gates(monkeypatch, role: str, action: str, status: int) -> None:
    calls = _fake_service(monkeypatch)
    resp = ACTIONS[action](_client(role))
    assert resp.status_code == status, resp.json()
    if status == 200:
        assert resp.json() == {"ok": True, "data": CANNED}
        assert sum(len(v) for v in calls.values()) == 1
    else:
        assert resp.json()["error"]["code"] == "ERR_FORBIDDEN"
        assert calls == {}, "gate must fire before the service runs"


def test_checkout_tenant_comes_from_jwt(monkeypatch) -> None:
    calls = _fake_service(monkeypatch)
    resp = _client("owner").post(
        "/api/v1/billing/checkout",
        json={"provider": "stripe", "plan": "pro", "tenant_id": str(uuid.uuid4())},
    )
    assert resp.status_code == 200
    assert str(calls["start_checkout"][0]["repo"].tenant_id) == str(TID)


def test_manual_mark_paid_passes_path_invoice_id(monkeypatch) -> None:
    calls = _fake_service(monkeypatch)
    resp = _client("owner").post(f"/api/v1/billing/manual-invoice/{INV}/mark-paid")
    assert resp.status_code == 200
    assert str(calls["mark_invoice_paid"][0]["invoice_id"]) == str(INV)


# --- webhook route: signature gate + provider routing ---------------------------


def _stripe_body(external_id: str = "cs_x", amount: int = 99800) -> bytes:
    return json.dumps(
        {
            "id": "evt_api",
            "object": "event",
            "type": "checkout.session.completed",
            "data": {"object": {"id": external_id, "amount_total": amount}},
        }
    ).encode()


def _sig(body: bytes, secret: str = "whsec_api") -> str:
    import hashlib
    import hmac
    import time

    t = int(time.time())
    mac = hmac.new(secret.encode(), f"{t}.".encode() + body, hashlib.sha256).hexdigest()
    return f"t={t},v1={mac}"


@pytest.fixture()
def webhook_app(monkeypatch):  # noqa: ANN201
    monkeypatch.setenv("STRIPE_WEBHOOK_SECRET", "whsec_api")
    from app.core.config import get_settings

    get_settings.cache_clear()
    from app.api.v1 import billing as billing_mod

    app = FastAPI()
    install_exception_handlers(app)
    app.include_router(billing_mod.router, prefix="/api/v1")
    with TestClient(app) as client:
        yield client
    monkeypatch.delenv("STRIPE_WEBHOOK_SECRET", raising=False)
    get_settings.cache_clear()


def test_webhook_bad_signature_401(webhook_app) -> None:
    resp = webhook_app.post(
        "/api/v1/billing/webhooks/stripe",
        content=_stripe_body(),
        headers={"Stripe-Signature": "t=1,v1=deadbeef"},
    )
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "ERR_UNAUTHORIZED"


def test_webhook_missing_signature_401(webhook_app) -> None:
    resp = webhook_app.post("/api/v1/billing/webhooks/stripe", content=_stripe_body())
    assert resp.status_code == 401


@pytest.mark.parametrize("provider", ["bkash", "nagad", "manual"])
def test_non_stripe_webhooks_501(webhook_app, provider: str) -> None:
    resp = webhook_app.post(f"/api/v1/billing/webhooks/{provider}", content=b"{}")
    assert resp.status_code == 501
    assert resp.json()["error"]["code"] == "ERR_NOT_IMPLEMENTED"


# --- webhook happy path through HTTP (DB) ----------------------------------------


@pytest.fixture()
def webhook_db(monkeypatch, migrated_db, pg_engines):  # noqa: F811
    admin, _app = pg_engines
    os.environ["DATABASE_URL"] = os.environ["TEST_DATABASE_URL"]
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    monkeypatch.setenv("STRIPE_WEBHOOK_SECRET", "whsec_api")
    from app.core.config import get_settings
    from app.db.session import reset_engines
    from app.services import billing_service

    get_settings.cache_clear()
    reset_engines()
    billing_service.reset_billing_engines()
    uid = str(uuid.uuid4())
    with admin.begin() as conn:
        conn.execute(text("INSERT INTO workspaces (id, name) VALUES (:t, 'WA')"), {"t": str(TID)})
        conn.execute(
            text("INSERT INTO users (id, phone) VALUES (:u, '+8801799990001')"), {"u": uid}
        )
        conn.execute(
            text(
                "INSERT INTO user_memberships (tenant_id, user_id, role, joined_at) "
                "VALUES (:t, :u, 'owner', now())"
            ),
            {"t": str(TID), "u": uid},
        )
    from app.api.v1 import billing as billing_mod

    app = FastAPI()
    install_exception_handlers(app)
    app.include_router(billing_mod.router, prefix="/api/v1")
    with TestClient(app) as client:
        yield client, admin
    with admin.begin() as conn:
        for stmt in (
            "DELETE FROM invoices WHERE tenant_id = :t",
            "DELETE FROM subscriptions WHERE tenant_id = :t",
            "DELETE FROM user_memberships WHERE tenant_id = :t",
            "DELETE FROM workspaces WHERE id = :t",
        ):
            conn.execute(text(stmt), {"t": str(TID)})
        conn.execute(text("DELETE FROM users WHERE id = :u"), {"u": uid})
    monkeypatch.delenv("STRIPE_WEBHOOK_SECRET", raising=False)
    os.environ.pop("DATABASE_URL", None)
    os.environ.pop("APP_DATABASE_URL", None)
    get_settings.cache_clear()
    reset_engines()
    billing_service.reset_billing_engines()


def test_webhook_happy_path_marks_invoice_paid(webhook_db) -> None:  # noqa: F811
    client, admin = webhook_db

    async def seed():
        from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

        from app.db.repository import TenantRepository
        from app.services import billing_service

        engine = create_async_engine(os.environ["TEST_APP_DATABASE_URL"])
        try:
            async with AsyncSession(engine) as session:
                async with session.begin():
                    await session.execute(text(f"SET LOCAL app.tenant_id = '{TID}'"))
                    repo = TenantRepository(session, TID)
                    data = await billing_service.start_checkout(
                        session, repo, provider="stripe", plan="starter"
                    )
                    return data["external_id"]
        finally:
            await engine.dispose()

    import asyncio

    external_id = asyncio.run(seed())
    body = json.dumps(
        {
            "id": "evt_hp",
            "object": "event",
            "type": "checkout.session.completed",
            "data": {"object": {"id": external_id, "amount_total": 49900}},
        }
    ).encode()
    resp = client.post(
        "/api/v1/billing/webhooks/stripe",
        content=body,
        headers={"Stripe-Signature": _sig(body, "whsec_api")},
    )
    assert resp.status_code == 200, resp.json()
    assert resp.json() == {"ok": True, "data": {"processed": 1, "duplicates": 0, "ignored": 0}}
    with admin.begin() as conn:
        inv = conn.execute(
            text("SELECT status FROM invoices WHERE tenant_id = :t"), {"t": str(TID)}
        ).scalar()
        assert inv == "paid"
