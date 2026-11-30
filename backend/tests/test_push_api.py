"""P2.17 push API contract — envelope + JWT; router on a local FastAPI app
(test_activities_api pattern; NOT wired into main.py — controller mounts).
R-J5: no permission-matrix gate — any tenant role (incl. viewer) registers
devices; tenant comes from the JWT tid, never from the request."""

import uuid
from collections.abc import AsyncIterator
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.responses import install_exception_handlers
from app.core.tenant import TenantClaims


def _make_app(role: str | None = "member") -> tuple[TestClient, TenantClaims | None]:
    from app.api.v1 import push as push_api

    app = FastAPI()
    install_exception_handlers(app)
    app.include_router(push_api.router, prefix="/api/v1")
    claims: TenantClaims | None = None
    if role is not None:
        claims = TenantClaims(sub=uuid.uuid4(), tid=uuid.uuid4(), role=role)

        async def fake_claims() -> TenantClaims:
            return claims  # type: ignore[return-value]

        async def fake_session() -> AsyncIterator[None]:
            yield None

        # key the override on the dependency object the ROUTER captured:
        # app.main (collection-time import) and the deals DB fixture's
        # importlib.reload(app.core.tenant) can both rebind the tenant module
        # mid-suite — overriding tenant_mod.get_claims by name would miss the
        # object the routes actually hold (R-J11)
        app.dependency_overrides[push_api.get_claims] = fake_claims
        app.dependency_overrides[push_api.tenant_session] = fake_session
    return TestClient(app), claims


SUB_BODY: dict[str, Any] = {
    "endpoint": "https://push.example.com/ep-1",
    "keys": {"p256dh": "p256dh-key", "auth": "auth-key"},
    "platform": "android",
}


@pytest.fixture()
def fake_service(monkeypatch):
    from app.services import push_service

    calls: dict[str, list[Any]] = {"subscribe": [], "unsubscribe": []}

    async def fake_subscribe(session, repo, user_id, body):
        calls["subscribe"].append({"tid": repo.tenant_id, "uid": user_id, "body": body})
        return {
            "id": str(uuid.uuid4()),
            "endpoint": body.endpoint,
            "platform": body.platform,
            "updated": False,
        }

    async def fake_unsubscribe(session, repo, endpoint):
        calls["unsubscribe"].append({"tid": repo.tenant_id, "endpoint": endpoint})
        return {"endpoint": endpoint, "deleted": True}

    monkeypatch.setattr(push_service, "subscribe", fake_subscribe)
    monkeypatch.setattr(push_service, "unsubscribe", fake_unsubscribe)
    return calls


def test_subscribe_requires_jwt():
    client, _ = _make_app(role=None)
    resp = client.post("/api/v1/push/subscribe", json=SUB_BODY)
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "ERR_UNAUTHORIZED"


def test_unsubscribe_requires_jwt():
    client, _ = _make_app(role=None)
    resp = client.post("/api/v1/push/unsubscribe", json={"endpoint": "https://push.example.com/x"})
    assert resp.status_code == 401


def test_member_subscribe_envelope(fake_service):
    client, _ = _make_app("member")
    resp = client.post("/api/v1/push/subscribe", json=SUB_BODY)
    assert resp.status_code == 200
    body = resp.json()
    assert body["ok"] is True
    assert body["data"]["endpoint"] == "https://push.example.com/ep-1"
    assert body["data"]["platform"] == "android"
    call = fake_service["subscribe"][0]
    assert call["body"].keys.p256dh == "p256dh-key"
    assert call["body"].user_agent is None


def test_viewer_can_subscribe(fake_service):
    # R-J5: device registration is not a data-access action — viewer allowed
    client, _ = _make_app("viewer")
    resp = client.post("/api/v1/push/subscribe", json=SUB_BODY)
    assert resp.status_code == 200
    assert resp.json()["ok"] is True


def test_subscribe_uses_jwt_subject_and_tenant_not_request(fake_service):
    client, claims = _make_app("admin")
    assert claims is not None
    resp = client.post(
        "/api/v1/push/subscribe",
        json={**SUB_BODY, "user_agent": "Mozilla/5.0 (Windows NT 10.0)"},
    )
    assert resp.status_code == 200
    call = fake_service["subscribe"][0]
    assert call["uid"] == claims.sub
    assert call["tid"] == claims.tid


def test_unsubscribe_envelope(fake_service):
    client, _ = _make_app("member")
    resp = client.post("/api/v1/push/unsubscribe", json={"endpoint": "https://push.example.com/ep-1"})
    assert resp.status_code == 200
    assert resp.json() == {
        "ok": True,
        "data": {"endpoint": "https://push.example.com/ep-1", "deleted": True},
    }
    assert fake_service["unsubscribe"][0]["endpoint"] == "https://push.example.com/ep-1"


def test_invalid_platform_422_envelope():
    client, _ = _make_app("member")
    resp = client.post("/api/v1/push/subscribe", json={**SUB_BODY, "platform": "linux"})
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "ERR_VALIDATION"


def test_missing_keys_422_envelope():
    client, _ = _make_app("member")
    resp = client.post(
        "/api/v1/push/subscribe",
        json={"endpoint": "https://push.example.com/x", "platform": "android"},
    )
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "ERR_VALIDATION"


def test_plaintext_endpoint_422_envelope():
    client, _ = _make_app("member")
    resp = client.post(
        "/api/v1/push/subscribe",
        json={**SUB_BODY, "endpoint": "http://push.example.com/x"},
    )
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "ERR_VALIDATION"


def test_unknown_route_404_envelope():
    client, _ = _make_app("member")
    resp = client.post("/api/v1/push/unknown", json=SUB_BODY)
    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "ERR_HTTP"


# ---------------------------------------------------------------------------
# Wave A1: VAPID public key (P3.16) — public by definition, auth required
# ---------------------------------------------------------------------------


def test_public_key_serves_settings_value(monkeypatch):
    from types import SimpleNamespace

    from app.api.v1 import push as push_api

    monkeypatch.setattr(
        push_api,
        "get_settings",
        lambda: SimpleNamespace(push_vapid_public_key="vapid-pub-test"),
    )
    client, _claims = _make_app("viewer")  # any role — device registration context
    resp = client.get("/api/v1/push/public-key")
    assert resp.status_code == 200
    assert resp.json() == {"ok": True, "data": {"public_key": "vapid-pub-test"}}


def test_public_key_never_serves_private_key(monkeypatch):
    from types import SimpleNamespace

    from app.api.v1 import push as push_api

    monkeypatch.setattr(
        push_api,
        "get_settings",
        lambda: SimpleNamespace(push_vapid_public_key="pub", push_vapid_private_key="secret"),
    )
    client, _claims = _make_app("member")
    body = client.get("/api/v1/push/public-key").text
    assert "secret" not in body


def test_public_key_requires_auth():
    client, _claims = _make_app(None)
    resp = client.get("/api/v1/push/public-key")
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "ERR_UNAUTHORIZED"
