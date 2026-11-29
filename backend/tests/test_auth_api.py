"""P1.5 auth API contract — envelope shapes, status codes, cookie flags.

Service layer is faked; DB round-trips execute in CI (R-P06)."""

import pytest
from fastapi.testclient import TestClient

from app.core.responses import ApiError
from app.main import app


@pytest.fixture()
def client(monkeypatch):
    from app.api.v1 import auth as auth_mod

    async def fake_request_otp(session, target, purpose, ip):
        return None

    async def fake_verify(session, target, purpose, code, workspace_name=None, ip=None):
        user = type("U", (), {"id": "u-1"})()
        return (
            {"access_token": "acc", "refresh_token": "raw"},
            user,
            "w-1",
            "owner",
            True,
        )

    async def fake_rotate(session, raw):
        if raw == "bad":
            raise ApiError("ERR_INVALID_REFRESH", "invalid refresh token", 401)
        return {"access_token": "acc2", "refresh_token": "raw2"}

    monkeypatch.setattr(auth_mod.auth_service, "request_otp", fake_request_otp)
    monkeypatch.setattr(auth_mod.auth_service, "verify_otp", fake_verify)
    monkeypatch.setattr(auth_mod.auth_service, "rotate_refresh", fake_rotate)
    return TestClient(app)


def test_otp_request_envelope(client):
    resp = client.post(
        "/api/v1/auth/otp/request",
        json={"target": "+8801700000000", "purpose": "login"},
    )
    assert resp.status_code == 200
    assert resp.json() == {"ok": True, "data": {"sent": True}}


def test_otp_verify_returns_tokens_and_httponly_cookie(client):
    resp = client.post(
        "/api/v1/auth/otp/verify",
        json={"target": "+8801700000000", "purpose": "login", "code": "123456"},
    )
    assert resp.status_code == 200
    body = resp.json()
    assert body["ok"] is True
    assert body["data"]["access_token"] == "acc"
    assert body["data"]["role"] == "owner"
    cookie = resp.headers["set-cookie"]
    assert "httponly" in cookie.lower()
    assert "refresh_token" in cookie


def test_refresh_missing_cookie_is_envelope_401(client):
    resp = client.post("/api/v1/auth/refresh")
    assert resp.status_code == 401
    body = resp.json()
    assert body["ok"] is False
    assert body["error"]["code"] == "ERR_UNAUTHORIZED"


def test_refresh_invalid_token_is_envelope_401(client):
    client.cookies.set("refresh_token", "bad")
    resp = client.post("/api/v1/auth/refresh")
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "ERR_INVALID_REFRESH"


def test_validation_error_envelope(client):
    resp = client.post("/api/v1/auth/otp/request", json={"purpose": "login"})
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "ERR_VALIDATION"


def test_switch_workspace_requires_auth():
    with TestClient(app) as c:
        resp = c.post(
            "/api/v1/auth/switch-workspace",
            json={"workspace_id": "00000000-0000-4000-8000-000000000000"},
        )
        assert resp.status_code == 401
        assert resp.json()["error"]["code"] == "ERR_UNAUTHORIZED"
