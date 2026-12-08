"""P1.6 members API contract — role gates and envelope (fakes; DB in CI)."""

import uuid

import pytest
from fastapi.testclient import TestClient

from app.core.tenant import TenantClaims, get_claims
from app.main import app


def _client_for(role: str):
    claims = TenantClaims(sub=uuid.uuid4(), tid=uuid.uuid4(), role=role)
    app.dependency_overrides[get_claims] = lambda: claims
    return TestClient(app)


@pytest.fixture()
def owner_client(monkeypatch):
    from app.api.v1 import members as members_mod

    async def fake_invite(session, tid, target, role):
        return {"invite_token": "tok", "role": role}

    async def fake_deactivate(session, tid, membership_id, actor_id=None):
        return {"membership_id": str(membership_id), "deactivated": True}

    monkeypatch.setattr(members_mod.members_service, "invite", fake_invite)
    monkeypatch.setattr(members_mod.members_service, "deactivate", fake_deactivate)
    client = _client_for("owner")
    yield client
    app.dependency_overrides.pop(get_claims)


def test_invite_as_owner_returns_token(owner_client):
    resp = owner_client.post(
        "/api/v1/members/invite",
        json={"target": "+8801700000000", "role": "member"},
    )
    assert resp.status_code == 200
    assert resp.json() == {"ok": True, "data": {"invite_token": "tok", "role": "member"}}


def test_invite_as_member_is_403():
    client = _client_for("member")
    try:
        resp = client.post(
            "/api/v1/members/invite",
            json={"target": "+8801700000000", "role": "member"},
        )
        assert resp.status_code == 403
        assert resp.json()["error"]["code"] == "ERR_FORBIDDEN"
    finally:
        app.dependency_overrides.pop(get_claims)


def test_change_role_as_admin_is_403(monkeypatch):
    from app.api.v1 import members as members_mod

    async def fake_change_role(session, tid, membership_id, new_role, actor_id=None):
        return {"membership_id": str(membership_id), "role": new_role}

    monkeypatch.setattr(members_mod.members_service, "change_role", fake_change_role)
    client = _client_for("admin")
    try:
        resp = client.patch(
            f"/api/v1/members/{uuid.uuid4()}/role", json={"role": "admin"}
        )
        # the router-level owner gate fires before the service fake runs
        assert resp.status_code == 403
        assert resp.json()["error"]["code"] == "ERR_FORBIDDEN"
    finally:
        app.dependency_overrides.pop(get_claims)


def test_deactivate_as_admin_returns_envelope(owner_client):
    mid = uuid.uuid4()
    resp = owner_client.post(f"/api/v1/members/{mid}/deactivate")
    assert resp.status_code == 200
    assert resp.json() == {
        "ok": True,
        "data": {"membership_id": str(mid), "deactivated": True},
    }


def test_list_members_role_gate(monkeypatch):
    """Wave A1: GET /members is owner/admin (FR-901 members.invite set)."""
    from app.api.v1 import members as members_mod

    async def fake_list(session, tid):
        return {"items": [{"membership_id": "m1", "role": "owner"}]}

    monkeypatch.setattr(members_mod.members_service, "list_members", fake_list)
    try:
        for role, expected in (
            ("owner", 200),
            ("admin", 200),
            ("member", 403),
            ("viewer", 403),
        ):
            client = _client_for(role)
            resp = client.get("/api/v1/members")
            assert resp.status_code == expected, role
            if expected == 200:
                assert resp.json() == {
                    "ok": True,
                    "data": {"items": [{"membership_id": "m1", "role": "owner"}]},
                }
    finally:
        app.dependency_overrides.pop(get_claims)
