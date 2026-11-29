"""P2.12 dues API contract — role gates + envelope on a local app (DB in CI).

The router is mounted on a local FastAPI app (test_tenant_leak pattern) — it
is NOT wired into app.main. Gates per 02_AppFlow §2 (R-D1): manage owner/admin
(create + payments), read owner/admin/viewer (list + statement); member 403."""

import uuid
from decimal import Decimal

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.responses import ApiError, install_exception_handlers
from app.core.tenant import TenantClaims, get_claims, tenant_session
from app.services import dues_service

TID = uuid.uuid4()
SUB = uuid.uuid4()
DUES_ID = uuid.uuid4()

CANNED = {"id": "dues-1", "balance": "100.00"}


def _client(role: str) -> TestClient:
    from app.api.v1 import dues as dues_mod

    app = FastAPI()
    install_exception_handlers(app)
    app.include_router(dues_mod.router, prefix="/api/v1")
    claims = TenantClaims(sub=SUB, tid=TID, role=role)

    async def fake_session():
        yield object()

    app.dependency_overrides[get_claims] = lambda: claims
    app.dependency_overrides[tenant_session] = fake_session
    return TestClient(app)


def _create_payload() -> dict:
    return {
        "contact_id": str(uuid.uuid4()),
        "title": "Khata",
        "total": "100.00",
    }


def _pay_payload() -> dict:
    return {"amount": "50.00", "method": "bkash"}


ACTIONS = {
    "create": lambda c: c.post("/api/v1/dues", json=_create_payload()),
    "list": lambda c: c.get("/api/v1/dues"),
    "statement": lambda c: c.get(f"/api/v1/dues/{DUES_ID}"),
    "pay": lambda c: c.post(f"/api/v1/dues/{DUES_ID}/payments", json=_pay_payload()),
}

GATE_CASES = [
    # (role, action, expected status) — R-D1: 02_AppFlow §2 route table
    ("owner", "create", 200),
    ("admin", "create", 200),
    ("member", "create", 403),
    ("viewer", "create", 403),
    ("owner", "pay", 200),
    ("admin", "pay", 200),
    ("member", "pay", 403),
    ("viewer", "pay", 403),
    ("owner", "list", 200),
    ("admin", "list", 200),
    ("member", "list", 403),
    ("viewer", "list", 200),
    ("owner", "statement", 200),
    ("admin", "statement", 200),
    ("member", "statement", 403),
    ("viewer", "statement", 200),
]


@pytest.mark.parametrize(("role", "action", "status"), GATE_CASES)
def test_role_gates(monkeypatch, role: str, action: str, status: int) -> None:
    calls: list[str] = []

    async def fake(*args, **kwargs):
        calls.append(action)
        return CANNED

    for fn in ("create_dues", "add_payment", "list_dues", "get_statement"):
        monkeypatch.setattr(dues_service, fn, fake)
    resp = ACTIONS[action](_client(role))
    assert resp.status_code == status, resp.json()
    if status == 200:
        assert resp.json() == {"ok": True, "data": CANNED}
        assert calls == [action]
    else:
        assert resp.json()["error"]["code"] == "ERR_FORBIDDEN"
        assert calls == [], "gate must fire before the service runs"


def test_create_tenant_and_user_come_from_jwt(monkeypatch):
    captured: dict = {}

    async def fake(session, repo, user_id, **kwargs):
        captured["repo"] = repo
        captured["user_id"] = user_id
        return CANNED

    monkeypatch.setattr(dues_service, "create_dues", fake)
    resp = _client("owner").post(
        "/api/v1/dues",
        json={
            **_create_payload(),
            "tenant_id": str(uuid.uuid4()),  # client input must be ignored
        },
    )
    assert resp.status_code == 200
    assert str(captured["repo"].tenant_id) == str(TID)
    assert str(captured["user_id"]) == str(SUB)


def test_create_passes_full_payload(monkeypatch):
    captured: dict = {}

    async def fake(session, repo, user_id, **kwargs):
        captured.update(kwargs)
        return CANNED

    monkeypatch.setattr(dues_service, "create_dues", fake)
    contact = str(uuid.uuid4())
    deal = str(uuid.uuid4())
    resp = _client("owner").post(
        "/api/v1/dues",
        json={
            "contact_id": contact,
            "deal_id": deal,
            "title": "Sale",
            "total": "100.00",
            "due_date": "2026-12-31",
            "advance": "40.00",
            "advance_method": "bkash",
        },
    )
    assert resp.status_code == 200
    assert str(captured["contact_id"]) == contact
    assert str(captured["deal_id"]) == deal
    assert captured["total"] == Decimal("100.00")
    assert captured["due_date"].isoformat() == "2026-12-31"
    assert captured["advance"] == Decimal("40.00")
    assert captured["advance_method"] == "bkash"


@pytest.mark.parametrize(
    "body",
    [
        {"contact_id": str(uuid.uuid4()), "title": "T", "total": "0.00"},
        {"contact_id": str(uuid.uuid4()), "title": "T", "total": "-5"},
        {"contact_id": str(uuid.uuid4()), "title": "T", "total": "1.005"},  # >2dp
        {"contact_id": str(uuid.uuid4()), "title": "T", "total": "1" * 15},  # >14 digits
        {"contact_id": str(uuid.uuid4()), "total": "100.00"},  # title missing
        {"title": "T", "total": "100.00"},  # contact_id required (schema NOT NULL)
        {
            "contact_id": str(uuid.uuid4()),
            "title": "T",
            "total": "100.00",
            "advance": "0",
        },
        {
            "contact_id": str(uuid.uuid4()),
            "title": "T",
            "total": "100.00",
            "advance_method": "card",
        },
    ],
)
def test_create_validation_rejects(body: dict):
    resp = _client("owner").post("/api/v1/dues", json=body)
    assert resp.status_code == 422
    assert resp.json() == {
        "ok": False,
        "error": {"code": "ERR_VALIDATION", "message": "invalid request"},
    }


@pytest.mark.parametrize(
    "body",
    [
        {"amount": "0.00", "method": "cash"},
        {"amount": "-1", "method": "cash"},
        {"amount": "10.00", "method": "paypal"},
        {"method": "cash"},  # amount missing
    ],
)
def test_payment_validation_rejects(body: dict):
    resp = _client("admin").post(f"/api/v1/dues/{DUES_ID}/payments", json=body)
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "ERR_VALIDATION"


def test_overpay_maps_to_err_overpay_envelope(monkeypatch):
    async def fake(*args, **kwargs):
        raise ApiError("ERR_OVERPAY", "payment exceeds remaining balance", 400)

    monkeypatch.setattr(dues_service, "add_payment", fake)
    resp = _client("admin").post(f"/api/v1/dues/{DUES_ID}/payments", json=_pay_payload())
    assert resp.status_code == 400
    assert resp.json() == {
        "ok": False,
        "error": {"code": "ERR_OVERPAY", "message": "payment exceeds remaining balance"},
    }


def test_statement_not_found_envelope(monkeypatch):
    async def fake(*args, **kwargs):
        raise ApiError("ERR_NOT_FOUND", "dues account not found", 404)

    monkeypatch.setattr(dues_service, "get_statement", fake)
    resp = _client("viewer").get(f"/api/v1/dues/{DUES_ID}")
    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "ERR_NOT_FOUND"


def test_router_wired_into_main():
    # controller integration (P2.12 merge): the dues router IS included
    import app.main as main_mod

    routes = {r.path for r in main_mod.app.routes}
    assert any("/dues" in p for p in routes), routes
