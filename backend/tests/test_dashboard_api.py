"""P2.11 dashboard API contract — permission gate + envelope on a local app
(test_dues_api pattern). The router is NOT wired into app.main — the
controller mounts it (wave-1 pattern). Gate per FR-901 matrix: dashboard
reads ride deals.read → viewer+ (owner/admin/member/viewer 200, unknown
role 403 before the service runs)."""

import uuid

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.responses import ApiError, install_exception_handlers
from app.core.tenant import TenantClaims, get_claims, tenant_session
from app.services import dashboard_service

TID = uuid.uuid4()
SUB = uuid.uuid4()

CANNED = {
    "kpis": {
        "pipeline_open_value": "1500.00",
        "won_this_month": "3055.00",
        "tasks_today": 2,
        "dues_outstanding": "600.00",
    },
    "funnel": [
        {
            "stage_id": str(uuid.uuid4()),
            "pipeline_id": str(uuid.uuid4()),
            "name": "Qualified",
            "position": 2,
            "probability": 50,
            "deal_count": 4,
            "total_value": "90000.00",
        }
    ],
}


def _client(role: str) -> TestClient:
    from app.api.v1 import dashboard as dashboard_mod

    app = FastAPI()
    install_exception_handlers(app)
    app.include_router(dashboard_mod.router, prefix="/api/v1")
    claims = TenantClaims(sub=SUB, tid=TID, role=role)

    async def fake_session():
        yield object()

    app.dependency_overrides[get_claims] = lambda: claims
    app.dependency_overrides[tenant_session] = fake_session
    return TestClient(app)


GATE_CASES = [
    # (role, expected status) — FR-901: dashboard reads ride deals.read
    ("owner", 200),
    ("admin", 200),
    ("member", 200),
    ("viewer", 200),
    ("root", 403),  # unknown roles are always denied
]


@pytest.mark.parametrize(("role", "status"), GATE_CASES)
def test_role_gate(monkeypatch, role: str, status: int) -> None:
    calls: list[str] = []

    async def fake(*args, **kwargs):
        calls.append("dashboard")
        return CANNED

    monkeypatch.setattr(dashboard_service, "dashboard", fake)
    resp = _client(role).get("/api/v1/dashboard")
    assert resp.status_code == status, resp.json()
    if status == 200:
        assert resp.json() == {"ok": True, "data": CANNED}
        assert calls == ["dashboard"]
    else:
        assert resp.json()["error"]["code"] == "ERR_FORBIDDEN"
        assert calls == [], "gate must fire before the service runs"


def test_tenant_role_and_sub_come_from_jwt(monkeypatch):
    captured: dict = {}

    async def fake(session, tid, role, sub, now):
        captured["tid"] = tid
        captured["role"] = role
        captured["sub"] = sub
        captured["now"] = now
        return CANNED

    monkeypatch.setattr(dashboard_service, "dashboard", fake)
    resp = _client("member").get("/api/v1/dashboard")
    assert resp.status_code == 200
    assert str(captured["tid"]) == str(TID)  # tenant never from client input
    assert str(captured["sub"]) == str(SUB)
    assert captured["role"] == "member"
    assert captured["now"].tzinfo is not None  # 'now' is a UTC instant


def test_api_error_maps_to_envelope(monkeypatch):
    async def fake(*args, **kwargs):
        raise ApiError("ERR_FORBIDDEN", "insufficient role", 403)

    monkeypatch.setattr(dashboard_service, "dashboard", fake)
    resp = _client("viewer").get("/api/v1/dashboard")
    assert resp.status_code == 403
    assert resp.json() == {
        "ok": False,
        "error": {"code": "ERR_FORBIDDEN", "message": "insufficient role"},
    }


def test_dashboard_is_get_only():
    resp = _client("owner").post("/api/v1/dashboard")
    assert resp.status_code == 405
