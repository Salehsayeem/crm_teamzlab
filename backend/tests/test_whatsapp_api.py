"""P2.14 webhook API contract — GET hub challenge + POST signature gate.

NO auth dependency: the X-Hub-Signature-256 check IS the auth and must run
BEFORE parsing (04_TRD §3). Router mounted on a local app (test_tenant_leak
pattern) — NOT wired into app.main (controller mounts)."""

import hashlib
import hmac
import json
import os

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import text

from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

TENANT_A = "11111111-1111-4111-8111-111111111111"
USER_A = "33333333-3333-4333-8333-333333333333"
CHANNEL_A = "44444444-4444-4444-8444-444444444444"
PNID = "pnid-100"
VERIFY_TOKEN = "verify-tok-1"
APP_SECRET = "app-sec-1"


def _sign(body: bytes, secret: str = APP_SECRET) -> str:
    return "sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest()


def _payload(*messages: dict, phone_number_id: str = PNID) -> bytes:
    return json.dumps(
        {
            "object": "whatsapp_business_account",
            "entry": [
                {
                    "id": "waba-1",
                    "changes": [
                        {
                            "field": "messages",
                            "value": {
                                "messaging_product": "whatsapp",
                                "metadata": {"phone_number_id": phone_number_id},
                                "messages": list(messages),
                            },
                        }
                    ],
                }
            ],
        }
    ).encode()


MSG = {
    "from": "8801700000001",
    "id": "wamid.api-0001",
    "timestamp": "1764411600",
    "type": "text",
    "text": {"body": "ছাতা কত দাম"},
}


@pytest.fixture()
def webhook_client(migrated_db, pg_engines, monkeypatch):  # noqa: F811
    admin, _app = pg_engines
    os.environ["DATABASE_URL"] = os.environ["TEST_DATABASE_URL"]
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    monkeypatch.setenv("WHATSAPP_VERIFY_TOKEN", VERIFY_TOKEN)
    monkeypatch.setenv("WHATSAPP_APP_SECRET", APP_SECRET)
    from app.core.config import get_settings
    from app.db.session import reset_engines
    from app.services import whatsapp_service

    get_settings.cache_clear()
    reset_engines()
    whatsapp_service.reset_webhook_engines()

    with admin.begin() as conn:
        conn.execute(
            text("INSERT INTO workspaces (id, name) VALUES (:a, 'A')"),
            {"a": TENANT_A},
        )
        conn.execute(
            text("INSERT INTO users (id, phone) VALUES (:u, '+8801700000099')"),
            {"u": USER_A},
        )
        conn.execute(
            text(
                "INSERT INTO channel_accounts (id, tenant_id, provider, external_id, "
                "display_name, status, connected_by) VALUES "
                "(:c, :a, 'whatsapp', :p, 'Bikri Shop', 'connected', :u)"
            ),
            {"c": CHANNEL_A, "a": TENANT_A, "p": PNID, "u": USER_A},
        )

    from app.api.v1.webhooks import router

    app = FastAPI()
    from app.core.responses import install_exception_handlers

    install_exception_handlers(app)
    app.include_router(router, prefix="/api/v1")
    with TestClient(app) as client:
        yield client

    with admin.begin() as conn:
        for stmt in (
            "DELETE FROM lead_inbox",
            "DELETE FROM messages",
            "DELETE FROM contacts",
            "DELETE FROM channel_accounts",
            "DELETE FROM user_memberships",
            "DELETE FROM users",
            "DELETE FROM workspaces",
        ):
            conn.execute(text(stmt))
    monkeypatch.delenv("WHATSAPP_VERIFY_TOKEN", raising=False)
    monkeypatch.delenv("WHATSAPP_APP_SECRET", raising=False)
    os.environ.pop("DATABASE_URL", None)
    os.environ.pop("APP_DATABASE_URL", None)
    get_settings.cache_clear()
    reset_engines()
    whatsapp_service.reset_webhook_engines()


# ---------------------------------------------------------------------------
# GET — Meta subscription handshake
# ---------------------------------------------------------------------------


def test_get_verify_echoes_challenge(webhook_client):  # noqa: F811
    resp = webhook_client.get(
        "/api/v1/webhooks/whatsapp",
        params={
            "hub.mode": "subscribe",
            "hub.verify_token": VERIFY_TOKEN,
            "hub.challenge": "chal-12345",
        },
    )
    assert resp.status_code == 200
    # Meta contract: bare challenge body — an envelope would fail the handshake
    assert resp.text == "chal-12345"
    assert resp.headers["content-type"].startswith("text/plain")


def test_get_verify_wrong_token_403(webhook_client):  # noqa: F811
    resp = webhook_client.get(
        "/api/v1/webhooks/whatsapp",
        params={
            "hub.mode": "subscribe",
            "hub.verify_token": "nope",
            "hub.challenge": "chal",
        },
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "ERR_FORBIDDEN"


@pytest.mark.parametrize(
    "params",
    [
        {"hub.verify_token": VERIFY_TOKEN, "hub.challenge": "c"},  # no mode
        {"hub.mode": "unsubscribe", "hub.verify_token": VERIFY_TOKEN, "hub.challenge": "c"},
        {"hub.mode": "subscribe", "hub.verify_token": VERIFY_TOKEN},  # no challenge
    ],
)
def test_get_verify_partial_params_403(webhook_client, params):  # noqa: F811
    resp = webhook_client.get("/api/v1/webhooks/whatsapp", params=params)
    assert resp.status_code == 403


# ---------------------------------------------------------------------------
# POST — signature gate before parse
# ---------------------------------------------------------------------------


def test_post_missing_signature_401(webhook_client):  # noqa: F811
    resp = webhook_client.post("/api/v1/webhooks/whatsapp", content=_payload(MSG))
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "ERR_UNAUTHORIZED"


def test_post_bad_signature_401(webhook_client):  # noqa: F811
    resp = webhook_client.post(
        "/api/v1/webhooks/whatsapp",
        content=_payload(MSG),
        headers={"X-Hub-Signature-256": _sign(_payload(MSG), "wrong-secret")},
    )
    assert resp.status_code == 401


def test_post_bad_json_with_valid_signature_400(webhook_client):  # noqa: F811
    body = b"{not json"
    resp = webhook_client.post(
        "/api/v1/webhooks/whatsapp",
        content=body,
        headers={"X-Hub-Signature-256": _sign(body)},
    )
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "ERR_VALIDATION"


def test_post_bad_envelope_with_valid_signature_400(webhook_client):  # noqa: F811
    body = b'{"object": "whatsapp_business_account"}'  # no entry list
    resp = webhook_client.post(
        "/api/v1/webhooks/whatsapp",
        content=body,
        headers={"X-Hub-Signature-256": _sign(body)},
    )
    assert resp.status_code == 400


def test_post_unknown_channel_acked_not_failed(webhook_client):  # noqa: F811
    body = _payload(MSG, phone_number_id="pnid-unknown")
    resp = webhook_client.post(
        "/api/v1/webhooks/whatsapp",
        content=body,
        headers={"X-Hub-Signature-256": _sign(body)},
    )
    assert resp.status_code == 200  # Meta retries on non-200 (R-G4)
    assert resp.json() == {"ok": True, "data": {"processed": 0, "duplicates": 0, "ignored": 1}}


def test_post_inbound_end_to_end_creates_lead(webhook_client, pg_engines):  # noqa: F811
    """E1 end-to-end: unknown number → contact + message + lead-inbox entry,
    all inside the request (synchronous — well under the <10s budget)."""
    body = _payload(MSG)
    resp = webhook_client.post(
        "/api/v1/webhooks/whatsapp",
        content=body,
        headers={"X-Hub-Signature-256": _sign(body)},
    )
    assert resp.status_code == 200
    assert resp.json() == {
        "ok": True,
        "data": {"processed": 1, "duplicates": 0, "ignored": 0},
    }

    # replay — same wa_message_id: duplicate, no new rows (idempotency)
    resp2 = webhook_client.post(
        "/api/v1/webhooks/whatsapp",
        content=body,
        headers={"X-Hub-Signature-256": _sign(body)},
    )
    assert resp2.json()["data"]["duplicates"] == 1

    admin, _app = pg_engines
    with admin.begin() as conn:
        assert conn.execute(text("SELECT count(*) FROM messages")).scalar() == 1
        contact = conn.execute(text("SELECT name, primary_phone FROM contacts")).mappings().one()
        assert contact["primary_phone"] == "+8801700000001"
        inbox = conn.execute(text("SELECT suggested_name FROM lead_inbox")).scalar()
        assert inbox == "ছাতা কত দাম"
