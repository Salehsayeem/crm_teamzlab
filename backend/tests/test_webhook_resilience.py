"""P4.5 webhook resilience — replayed/duplicate/out-of-order Meta events,
signature failures, the mid-processing IntegrityError race branch, Stripe
idempotent storm, and the honest bKash/Nagad/manual 501 storm.

Storage facts under test (frozen code, no invented ledger):
- Meta dedup IS real storage: `uq_messages_wa_message_id` UNIQUE partial index
  (models/whatsapp.py, migration 0010, docs/05_Schema.md "UNIQUE where not
  null — webhook idempotency") + the service pre-check (whatsapp_service
  process_inbound_message) + the IntegrityError race branch for deliveries
  that overlap mid-processing. `uq_lead_inbox_message_id` caps parks at one
  per message.
- Billing has NO processed_webhook_events table (R-I2): idempotency comes
  entirely from the atomic paid-once status guards in _apply_payment_event —
  amount re-verification, `status == "paid"` pre-check, `UPDATE … WHERE
  status = <current>` rowcount guard, and PAIDABLE_STATUSES so refunded
  never resurrects.

Concurrency mechanics: the race cases drive two concurrent service tasks on
ONE event loop with a deterministic gate (the brief's paired-thread pattern
targets sync engines; the async service path shares lru_cached engines that
must not cross event loops). The gate forces both transactions to overlap —
PostgreSQL's unique index / row-lock arbitration then decides the winner, so
assertions stay race-tolerant invariants (exactly-one-processed + row
counts), never scheduling order.

24 planned rows (A8 B4 C3 D4 E5; the E sequential-provider row is
parametrized ×3). Backend app/ is frozen — this file is tests only."""

import asyncio
import hashlib
import hmac
import json
import os
import threading
import uuid
from datetime import datetime, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import text

from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

# --- Meta constants (test-only; nothing committed to .env, hard rule 10) -------

TENANT_A = "11111111-1111-4111-8111-111111111111"
USER_A = "33333333-3333-4333-8333-333333333333"
CHANNEL_A = "44444444-4444-4444-8444-444444444444"
PNID = "pnid-p45"  # Meta phone_number_id — the webhook routing key
VERIFY_TOKEN = "verify-tok-1"
APP_SECRET = "app-sec-1"

# --- billing constants ----------------------------------------------------------

BTID = "55555555-5555-4555-8555-555555555555"
BOWNER = "66666666-6666-4666-8666-666666666661"
BM2 = "66666666-6666-4666-8666-666666666662"

# --- event-time constants (provider sent_at, out-of-order group C) --------------

T_NEW = datetime(2026, 12, 1, 12, 0, 0, tzinfo=timezone.utc)
T_OLD = datetime(2026, 11, 1, 12, 0, 0, tzinfo=timezone.utc)
T_ANCIENT = datetime(2020, 1, 1, 12, 0, 0, tzinfo=timezone.utc)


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


MSG_A = {
    "from": "8801700000001",
    "id": "wamid.p45-a1",
    "timestamp": "1764411600",
    "type": "text",
    "text": {"body": "ছাতা কত দাম"},
}


def _inbound(wamid: str, ts: datetime, body: str = "Hi"):
    from app.services.whatsapp_service import InboundMessage

    return InboundMessage(
        phone_number_id=PNID,
        wa_message_id=wamid,
        from_phone="8801700000001",
        profile_name="Rahim",
        body=body,
        timestamp=ts,
        mtype="text",
    )


def _run(target):
    """asyncio.run for either a zero-arg coro function or a bare coroutine."""
    return asyncio.run(target() if callable(target) else target)


def _count(conn, sql: str) -> int:  # noqa: ANN001
    return int(conn.execute(text(sql)).scalar())


def _scoped(app_engine: object, tid: str, coro_fn):  # noqa: ANN001
    """Tenant-scoped async session runner (test_billing_service._scoped
    pattern) — SET LOCAL GUC from the seed tenant, never from a payload."""

    async def scenario():
        from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

        engine = create_async_engine(app_engine.url.render_as_string(hide_password=False))
        try:
            async with AsyncSession(engine) as session:
                async with session.begin():
                    await session.execute(text(f"SET LOCAL app.tenant_id = '{tid}'"))
                    return await coro_fn(session)
        finally:
            await engine.dispose()

    return _run(scenario)


# --- shared env discipline (whatsapp path) --------------------------------------


def _wa_env_setup() -> None:
    os.environ["DATABASE_URL"] = os.environ["TEST_DATABASE_URL"]
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    from app.core.config import get_settings
    from app.db.session import reset_engines
    from app.services import whatsapp_service

    get_settings.cache_clear()
    reset_engines()
    whatsapp_service.reset_webhook_engines()


def _wa_env_teardown() -> None:
    os.environ.pop("DATABASE_URL", None)
    os.environ.pop("APP_DATABASE_URL", None)
    from app.core.config import get_settings
    from app.db.session import reset_engines
    from app.services import whatsapp_service

    get_settings.cache_clear()
    reset_engines()
    whatsapp_service.reset_webhook_engines()


def _wa_cleanup(admin: object) -> None:
    with admin.begin() as conn:  # type: ignore[attr-defined]
        for stmt in (
            "DELETE FROM lead_inbox",
            "DELETE FROM messages",
            "DELETE FROM deals",
            "DELETE FROM contacts",
            "DELETE FROM stages",
            "DELETE FROM pipelines",
            "DELETE FROM channel_accounts",
            "DELETE FROM user_memberships",
            "DELETE FROM users",
            "DELETE FROM workspaces",
        ):
            conn.execute(text(stmt))


@pytest.fixture()
def wa_hook_client(migrated_db, pg_engines, monkeypatch):  # noqa: F811
    """HTTP webhook client (test_whatsapp_api.webhook_client pattern): router
    mounted on a local app, signature env set, seed channel for tenant R-G2."""
    admin, _app = pg_engines
    _wa_env_setup()
    monkeypatch.setenv("WHATSAPP_VERIFY_TOKEN", VERIFY_TOKEN)
    monkeypatch.setenv("WHATSAPP_APP_SECRET", APP_SECRET)
    from app.core.config import get_settings

    get_settings.cache_clear()

    with admin.begin() as conn:
        conn.execute(
            text("INSERT INTO workspaces (id, name) VALUES (:a, 'A') ON CONFLICT DO NOTHING"),
            {"a": TENANT_A},
        )
        conn.execute(
            text(
                "INSERT INTO users (id, phone) VALUES (:u, '+8801700000099') "
                "ON CONFLICT DO NOTHING"
            ),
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

    _wa_cleanup(admin)
    monkeypatch.delenv("WHATSAPP_VERIFY_TOKEN", raising=False)
    monkeypatch.delenv("WHATSAPP_APP_SECRET", raising=False)
    _wa_env_teardown()


@pytest.fixture()
def wa_service_seed(migrated_db, pg_engines):  # noqa: F811
    """Service-level seed (test_whatsapp_service.wa_seed pattern) with a
    pipeline + stage so group C can insert an open deal for the contact."""
    admin, _app = pg_engines
    _wa_env_setup()
    pipe = str(uuid.uuid4())
    stage = str(uuid.uuid4())
    with admin.begin() as conn:
        conn.execute(
            text("INSERT INTO workspaces (id, name) VALUES (:a, 'A') ON CONFLICT DO NOTHING"),
            {"a": TENANT_A},
        )
        conn.execute(
            text(
                "INSERT INTO users (id, phone) VALUES (:u, '+8801700000099') "
                "ON CONFLICT DO NOTHING"
            ),
            {"u": USER_A},
        )
        conn.execute(
            text(
                "INSERT INTO user_memberships (tenant_id, user_id, role) "
                "VALUES (:a, :u, 'owner') ON CONFLICT DO NOTHING"
            ),
            {"a": TENANT_A, "u": USER_A},
        )
        conn.execute(
            text(
                "INSERT INTO channel_accounts (id, tenant_id, provider, external_id, "
                "display_name, status, connected_by) VALUES "
                "(:c, :a, 'whatsapp', :p, 'Bikri Shop', 'connected', :u)"
            ),
            {"c": CHANNEL_A, "a": TENANT_A, "p": PNID, "u": USER_A},
        )
        conn.execute(
            text(
                "INSERT INTO pipelines (id, tenant_id, name, position) "
                "VALUES (:p, :a, 'Default', 0)"
            ),
            {"p": pipe, "a": TENANT_A},
        )
        conn.execute(
            text(
                "INSERT INTO stages (id, tenant_id, pipeline_id, name, position, probability) "
                "VALUES (:s, :a, :p, 'New', 1, 10)"
            ),
            {"s": stage, "a": TENANT_A, "p": pipe},
        )
    yield {"pipeline": pipe, "stage": stage}
    _wa_cleanup(admin)
    _wa_env_teardown()


# --- shared env discipline (billing path) ---------------------------------------


@pytest.fixture()
def billing_storm_seed(migrated_db, pg_engines):  # noqa: F811
    """Billing seed (test_billing_service.billing_seed pattern): two ACTIVE
    memberships → starter checkout = 998.00 (amount re-verified against this)."""
    admin, _app = pg_engines
    os.environ["DATABASE_URL"] = os.environ["TEST_DATABASE_URL"]
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    from app.core.config import get_settings
    from app.db.session import reset_engines
    from app.services import billing_service

    get_settings.cache_clear()
    reset_engines()
    billing_service.reset_billing_engines()
    with admin.begin() as conn:
        conn.execute(
            text("INSERT INTO workspaces (id, name) VALUES (:t, 'P45')"), {"t": BTID}
        )
        conn.execute(
            text("INSERT INTO users (id, phone) VALUES (:u, '+8801755550001')"), {"u": BOWNER}
        )
        conn.execute(
            text("INSERT INTO users (id, phone) VALUES (:u, '+8801755550002')"), {"u": BM2}
        )
        for uid in (BOWNER, BM2):
            conn.execute(
                text(
                    "INSERT INTO user_memberships (tenant_id, user_id, role, joined_at) "
                    "VALUES (:t, :u, 'member', now())"
                ),
                {"t": BTID, "u": uid},
            )
    yield admin
    with admin.begin() as conn:
        for stmt in (
            "DELETE FROM invoices WHERE tenant_id = :t",
            "DELETE FROM subscriptions WHERE tenant_id = :t",
            "DELETE FROM user_memberships WHERE tenant_id = :t",
            "DELETE FROM workspaces WHERE id = :t",
        ):
            conn.execute(text(stmt), {"t": BTID})
        for uid in (BOWNER, BM2):
            conn.execute(text("DELETE FROM users WHERE id = :u"), {"u": uid})
    os.environ.pop("DATABASE_URL", None)
    os.environ.pop("APP_DATABASE_URL", None)
    get_settings.cache_clear()
    reset_engines()
    billing_service.reset_billing_engines()


@pytest.fixture()
def billing_hook_client(monkeypatch):
    """Billing webhook router on a local app; STRIPE secret in env so the
    Stripe route is the REAL construct_event path (no DB — E rows only)."""
    monkeypatch.setenv("STRIPE_WEBHOOK_SECRET", "whsec_api")
    from app.core.config import get_settings

    get_settings.cache_clear()
    from app.api.v1 import billing as billing_mod
    from app.core.responses import install_exception_handlers

    app = FastAPI()
    install_exception_handlers(app)
    app.include_router(billing_mod.router, prefix="/api/v1")
    with TestClient(app) as client:
        yield client
    monkeypatch.delenv("STRIPE_WEBHOOK_SECRET", raising=False)
    get_settings.cache_clear()


# --- billing helpers -------------------------------------------------------------


def _checkout(app_engine: object, plan: str = "starter") -> dict:
    from app.db.repository import TenantRepository
    from app.services import billing_service

    async def scenario(session):
        repo = TenantRepository(session, uuid.UUID(BTID))
        return await billing_service.start_checkout(session, repo, provider="stripe", plan=plan)

    return _scoped(app_engine, BTID, scenario)


def _stripe_event(
    external_id: str, amount_minor: int, etype: str = "checkout.session.completed"
) -> bytes:
    return json.dumps(
        {
            "id": f"evt_{external_id}",
            "object": "event",
            "type": etype,
            "data": {"object": {"id": external_id, "amount_total": amount_minor}},
        }
    ).encode()


def _signed(body: bytes, secret: str = "whsec_test") -> str:
    # fresh epoch — the SDK rejects stale timestamps (test_payment_providers)
    import time

    t = int(time.time())
    mac = hmac.new(secret.encode(), f"{t}.".encode() + body, hashlib.sha256).hexdigest()
    return f"t={t},v1={mac}"


def _stripe_provider():
    from app.services.payment_providers import StripeProvider

    return StripeProvider("whsec_test")  # explicit injection — no ambient env


def _billing_dump(admin: object) -> str:
    """Canonical text dump of invoices+subscriptions (money via NUMERIC → str,
    fixed-point — never float). Used for the storm byte-identical check."""
    with admin.begin() as conn:  # type: ignore[attr-defined]
        inv = [
            tuple(str(c) for c in row)
            for row in conn.execute(
                text(
                    "SELECT id, tenant_id, subscription_id, provider, amount, external_id, "
                    "status, paid_at FROM invoices ORDER BY id"
                )
            )
        ]
        subs = [
            tuple(str(c) for c in row)
            for row in conn.execute(
                text(
                    "SELECT id, tenant_id, plan, provider, status, period_start, period_end, "
                    "external_id FROM subscriptions ORDER BY id"
                )
            )
        ]
    return repr((inv, subs))


# =================================================================================
# Group A — Meta signature gate (8 rows): verify_signature runs BEFORE any parse;
# the signature IS the auth (04_TRD §3). Fail-closed rows must leave zero rows.
# =================================================================================

VALID_BODY = _payload(MSG_A)
_TAMPERED_SIG = _sign(_payload({**MSG_A, "id": "wamid.p45-not-this"}))
_SHA1_SIG = "sha1=" + hmac.new(APP_SECRET.encode(), VALID_BODY, hashlib.sha1).hexdigest()

A_CASES = [
    # (row, body, header, env_override, status, err_code, ok_data)
    ("valid-envelope-accepted", VALID_BODY, _sign(VALID_BODY), None, 200, None,
     {"processed": 1, "duplicates": 0, "ignored": 0}),
    ("missing-header-401", VALID_BODY, None, None, 401, "ERR_UNAUTHORIZED", None),
    ("wrong-secret-401", VALID_BODY, _sign(VALID_BODY, "wh-other"), None, 401,
     "ERR_UNAUTHORIZED", None),
    ("tampered-payload-401", VALID_BODY, _TAMPERED_SIG, None, 401, "ERR_UNAUTHORIZED", None),
    ("sha1-prefix-fail-closed-401", VALID_BODY, _SHA1_SIG, None, 401, "ERR_UNAUTHORIZED", None),
    ("empty-app-secret-fail-closed-401", VALID_BODY, _sign(VALID_BODY, ""),
     {"WHATSAPP_APP_SECRET": ""}, 401, "ERR_UNAUTHORIZED", None),
    ("bad-json-with-valid-sig-400", b"{not json", _sign(b"{not json"), None, 400,
     "ERR_VALIDATION", None),
    ("bad-envelope-with-valid-sig-400", b'{"object": "whatsapp_business_account"}',
     _sign(b'{"object": "whatsapp_business_account"}'), None, 400, "ERR_VALIDATION", None),
]


@pytest.mark.parametrize(
    ("row", "body", "header", "env", "status", "code", "data"),
    A_CASES,
    ids=[c[0] for c in A_CASES],
)
def test_meta_signature_gate(  # noqa: F811
    wa_hook_client,
    pg_engines,  # noqa: F811
    monkeypatch,
    row,
    body,
    header,
    env,
    status,
    code,
    data,
):
    if env:
        for key, value in env.items():
            monkeypatch.setenv(key, value)
        from app.core.config import get_settings

        get_settings.cache_clear()
    headers = {"X-Hub-Signature-256": header} if header is not None else {}
    resp = wa_hook_client.post("/api/v1/webhooks/whatsapp", content=body, headers=headers)
    assert resp.status_code == status, resp.text
    if code:
        assert resp.json()["error"]["code"] == code
    if data is not None:
        assert resp.json() == {"ok": True, "data": data}

    # post-state: gate rows leave zero rows; the accepted row persists exactly
    # one message + one inbox park, with the CHANNEL's tenant (R-G2 — tenant
    # never comes from the request body).
    admin, _app = pg_engines
    with admin.begin() as conn:
        n_msgs = _count(conn, "SELECT count(*) FROM messages")
        n_inbox = _count(conn, "SELECT count(*) FROM lead_inbox")
        if data and data["processed"] == 1:
            assert (n_msgs, n_inbox) == (1, 1)
            tenants = {
                str(r[0]) for r in conn.execute(text("SELECT DISTINCT tenant_id FROM messages"))
            }
            assert tenants == {TENANT_A}
        else:
            assert (n_msgs, n_inbox) == (0, 0)


# =================================================================================
# Group B — Meta replay/duplicate (4 rows)
# =================================================================================


def test_replay_after_commit_dedupes_on_partial_unique_index(
    wa_hook_client, pg_engines  # noqa: F811
):
    """Same envelope delivered twice AFTER commit → 200 with duplicates=1 and
    still exactly one message row. Mechanism: the service pre-check SELECT on
    wa_message_id, backstopped by `uq_messages_wa_message_id` UNIQUE partial
    index (WHERE wa_message_id IS NOT NULL) — models/whatsapp.py, migration
    0010, docs/05_Schema.md "UNIQUE where not null — webhook idempotency".
    No processed_webhook_events table exists for this path either — the index
    IS the ledger."""
    body = _payload(MSG_A)
    headers = {"X-Hub-Signature-256": _sign(body)}
    first = wa_hook_client.post("/api/v1/webhooks/whatsapp", content=body, headers=headers)
    assert first.status_code == 200
    assert first.json() == {"ok": True, "data": {"processed": 1, "duplicates": 0, "ignored": 0}}
    replay = wa_hook_client.post("/api/v1/webhooks/whatsapp", content=body, headers=headers)
    assert replay.status_code == 200  # Meta retries on non-200 — idempotent ack
    assert replay.json() == {"ok": True, "data": {"processed": 0, "duplicates": 1, "ignored": 0}}
    admin, _app = pg_engines
    with admin.begin() as conn:
        assert int(conn.execute(text("SELECT count(*) FROM messages")).scalar()) == 1
        assert int(conn.execute(text("SELECT count(*) FROM lead_inbox")).scalar()) == 1


def test_concurrent_same_envelope_exactly_one_stored_race_branch(
    monkeypatch, wa_service_seed, pg_engines  # noqa: F811
):
    """Net-new coverage: duplicate delivery mid-processing — both tasks pass
    the pre-check before either commits, so the loser's INSERT hits
    `uq_messages_wa_message_id` and exits via the IntegrityError race branch
    (whatsapp_service: "the winner committed" → idempotent duplicate, R-G4).
    The gate guarantees the overlap; PG arbitration decides the winner.

    The contact is pre-seeded so BOTH tasks match the same committed row —
    otherwise the loser can exit earlier via the contact unique index
    (`uq_contacts_tenant_phone`, frozen constraint-specific branch → 409 and
    a Meta retry that lands on the committed duplicate)."""
    from app.services import whatsapp_service as ws

    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO contacts (id, tenant_id, name, primary_phone, created_by) "
                "VALUES (:i, :t, 'Rahim', '+8801700000001', :u)"
            ),
            {"i": str(uuid.uuid4()), "t": TENANT_A, "u": USER_A},
        )
    orig = ws._match_contact
    release = asyncio.Event()
    arrived = {"n": 0}

    async def gated(session, channel, msg):
        # both callers are past their pre-check SELECT by the time
        # _match_contact runs — hold the first until the second arrives
        arrived["n"] += 1
        if arrived["n"] == 2:
            release.set()
        else:
            await asyncio.wait_for(release.wait(), 30)
        return await orig(session, channel, msg)

    monkeypatch.setattr(ws, "_match_contact", gated)

    async def scenario():
        channel = await ws.resolve_channel(PNID)
        return await asyncio.gather(
            ws.process_inbound_message(channel, _inbound("wamid.p45-race", T_NEW)),
            ws.process_inbound_message(channel, _inbound("wamid.p45-race", T_NEW)),
        )

    results = sorted(_run(scenario))
    assert results == ["duplicate", "stored"]
    with admin.begin() as conn:
        assert int(conn.execute(text("SELECT count(*) FROM messages")).scalar()) == 1
        assert int(conn.execute(text("SELECT count(*) FROM lead_inbox")).scalar()) == 1
        # the loser's whole transaction rolled back with the IntegrityError
        assert int(conn.execute(text("SELECT count(*) FROM contacts")).scalar()) == 1


def test_message_without_id_skipped_counts_unchanged(wa_hook_client, pg_engines):  # noqa: F811
    """parse_inbound: a message with no `id` cannot be deduped → skipped, not
    counted in any bucket; nothing is written."""
    noid = {k: v for k, v in MSG_A.items() if k != "id"}
    body = _payload(noid)
    resp = wa_hook_client.post(
        "/api/v1/webhooks/whatsapp", content=body, headers={"X-Hub-Signature-256": _sign(body)}
    )
    assert resp.status_code == 200
    assert resp.json() == {"ok": True, "data": {"processed": 0, "duplicates": 0, "ignored": 0}}
    admin, _app = pg_engines
    with admin.begin() as conn:
        assert int(conn.execute(text("SELECT count(*) FROM messages")).scalar()) == 0
        assert int(conn.execute(text("SELECT count(*) FROM contacts")).scalar()) == 0
        assert int(conn.execute(text("SELECT count(*) FROM lead_inbox")).scalar()) == 0


def test_non_wamid_integrity_error_conflicts_409(
    monkeypatch, wa_service_seed  # noqa: F811
):
    """The race branch is constraint-specific: an IntegrityError from any
    OTHER constraint must NOT be swallowed as a duplicate — it surfaces as
    ERR_CONFLICT 409 (synthesized unit-level on the frozen seam)."""
    from sqlalchemy.exc import IntegrityError

    from app.core.responses import ApiError
    from app.services import whatsapp_service as ws

    async def exploding_match(session, channel, msg):
        raise IntegrityError(
            'duplicate key value violates unique constraint "uq_lead_inbox_message_id"',
            None,
            None,
        )

    monkeypatch.setattr(ws, "_match_contact", exploding_match)

    async def scenario():
        channel = await ws.resolve_channel(PNID)
        return await ws.process_inbound_message(channel, _inbound("wamid.p45-conflict", T_NEW))

    with pytest.raises(ApiError) as ei:
        _run(scenario)
    assert (ei.value.code, ei.value.status) == ("ERR_CONFLICT", 409)


# =================================================================================
# Group C — Meta out-of-order (3 rows): Message.sent_at stores the PROVIDER event
# timestamp; thread reads order by coalesce(sent_at, created_at) DESC. Frozen
# semantics pinned below: unparseable provider timestamps fall back to server
# now(), and the inbox park decision (has_open) is evaluated at processing time.
# =================================================================================


def test_out_of_order_thread_orders_by_provider_sent_at(wa_service_seed, pg_engines):  # noqa: F811
    """Older provider event delivered after a newer one — no replay hazard:
    get_thread returns the NEWEST sent_at first, arrival order irrelevant."""
    from app.db.repository import TenantRepository
    from app.services import whatsapp_service as ws

    admin, app_engine = pg_engines

    async def deliver():
        channel = await ws.resolve_channel(PNID)
        assert await ws.process_inbound_message(
            channel, _inbound("wamid.p45-c1-new", T_NEW, body="newer")
        ) == "stored"
        assert await ws.process_inbound_message(
            channel, _inbound("wamid.p45-c1-old", T_OLD, body="older")
        ) == "stored"

    _run(deliver())
    with admin.begin() as conn:
        # sent_at carries the provider event time, not arrival time
        assert conn.execute(
            text("SELECT sent_at FROM messages WHERE wa_message_id = 'wamid.p45-c1-old'")
        ).scalar() == T_OLD

    async def read(session):
        repo = TenantRepository(session, uuid.UUID(TENANT_A))
        entry_id = (
            await session.execute(text("SELECT id FROM lead_inbox ORDER BY created_at LIMIT 1"))
        ).scalar()
        from app.services import whatsapp_service

        return await whatsapp_service.get_thread(session, repo, entry_id)

    thread = _scoped(app_engine, TENANT_A, read)
    assert [m["body"] for m in thread["items"]] == ["newer", "older"]
    assert [m["sent_at"] for m in thread["items"]] == [T_NEW.isoformat(), T_OLD.isoformat()]


def test_late_old_message_after_deal_stored_but_parks_nothing(
    wa_service_seed, pg_engines  # noqa: F811
):
    """Frozen arrival-time semantics (pin, never change): the inbox park
    decision `has_open` is evaluated at PROCESSING time, not provider event
    time — an old message arriving after the contact has an open deal is
    stored with its provider sent_at but parks nothing."""
    from app.services import whatsapp_service as ws

    admin, _app = pg_engines

    async def deliver_new():
        channel = await ws.resolve_channel(PNID)
        assert await ws.process_inbound_message(
            channel, _inbound("wamid.p45-c2-new", T_NEW)
        ) == "stored"

    _run(deliver_new())
    with admin.begin() as conn:
        cid = conn.execute(text("SELECT contact_id FROM messages LIMIT 1")).scalar()
        conn.execute(
            text(
                "INSERT INTO deals (id, tenant_id, title, value, pipeline_id, stage_id, "
                "status, owner_id, contact_id, created_by) VALUES "
                "(:d, :t, 'Open deal', 500, :p, :s, 'open', :u, :c, :u)"
            ),
            {
                "d": str(uuid.uuid4()),
                "t": TENANT_A,
                "p": wa_service_seed["pipeline"],
                "s": wa_service_seed["stage"],
                "u": USER_A,
                "c": str(cid),
            },
        )

    async def deliver_ancient():
        channel = await ws.resolve_channel(PNID)
        assert await ws.process_inbound_message(
            channel, _inbound("wamid.p45-c2-ancient", T_ANCIENT)
        ) == "stored"

    _run(deliver_ancient())
    with admin.begin() as conn:
        # stored — but the open deal (evaluated NOW, not at T_ANCIENT) parks nothing
        assert int(conn.execute(text("SELECT count(*) FROM lead_inbox")).scalar()) == 1
        assert conn.execute(
            text("SELECT sent_at FROM messages WHERE wa_message_id = 'wamid.p45-c2-ancient'")
        ).scalar() == T_ANCIENT


def test_replayed_old_message_no_second_inbox_row(wa_service_seed, pg_engines):  # noqa: F811
    """Replaying an old event → duplicate via the wa_message_id dedupe, and
    `uq_lead_inbox_message_id` (UNIQUE where message_id IS NOT NULL) backs the
    stop so no second park can ever exist for one message."""
    from app.services import whatsapp_service as ws

    admin, _app = pg_engines

    async def deliver_twice():
        channel = await ws.resolve_channel(PNID)
        assert await ws.process_inbound_message(
            channel, _inbound("wamid.p45-c3", T_OLD)
        ) == "stored"
        assert await ws.process_inbound_message(
            channel, _inbound("wamid.p45-c3", T_OLD)
        ) == "duplicate"

    _run(deliver_twice())
    with admin.begin() as conn:
        assert int(conn.execute(text("SELECT count(*) FROM messages")).scalar()) == 1
        assert int(conn.execute(text("SELECT count(*) FROM lead_inbox")).scalar()) == 1


# =================================================================================
# Group D — Stripe idempotent storm (4 rows): NO event-id ledger (R-I2) — the
# paid-once status guards in _apply_payment_event are the whole mechanism.
# =================================================================================


def test_stripe_concurrent_storm_exactly_one_processed(
    monkeypatch, billing_storm_seed, pg_engines  # noqa: F811
):
    """N concurrent valid checkout.session.completed callbacks for ONE invoice
    → exactly 1 processed / N−1 duplicates. The gate holds every session just
    before its UPDATE until all N sessions completed the status read — every
    loser deterministically exits via the rowcount==0 guard (branch c); the
    status=='paid' pre-check (branch b) is the sequential-replay row below.
    Invoice paid once, subscription activated once (period_start set once)."""
    from app.services import billing_service

    admin, app_engine = pg_engines
    external = _checkout(app_engine)["external_id"]
    body = _stripe_event(external, 99800)
    sig = _signed(body)
    n = 4
    real_local = billing_service.SessionLocal
    release = asyncio.Event()
    done = {"reads": 0}

    class GatedSession:
        """Proxy holding each session's 3rd execute (the UPDATE) until all n
        sessions completed their 2nd (the status read)."""

        def __init__(self):
            self._real = real_local()
            self._execs = 0
            self._held = False

        async def execute(self, *args, **kwargs):
            self._execs += 1
            if self._execs == 3 and not self._held:
                self._held = True
                done["reads"] += 1
                if done["reads"] == n:
                    release.set()
                else:
                    await asyncio.wait_for(release.wait(), 60)
            return await self._real.execute(*args, **kwargs)

        def __getattr__(self, name):
            return getattr(self._real, name)

        async def __aenter__(self):
            await self._real.__aenter__()
            return self

        async def __aexit__(self, *exc):
            return await self._real.__aexit__(*exc)

    monkeypatch.setattr(billing_service, "SessionLocal", GatedSession)

    async def one():
        return await billing_service.process_stripe_event(body, sig, provider=_stripe_provider())

    async def scenario():
        return await asyncio.gather(*(one() for _ in range(n)))

    results = _run(scenario)
    processed = sum(r["processed"] for r in results)
    duplicates = sum(r["duplicates"] for r in results)
    assert (processed, duplicates) == (1, n - 1)
    with admin.begin() as conn:
        assert _count(conn, "SELECT count(*) FROM invoices WHERE status = 'paid'") == 1
        status, period_start = conn.execute(
            text("SELECT status, period_start FROM subscriptions")
        ).one()
        assert status == "active" and period_start is not None


def test_stripe_sequential_replay_duplicate_noop(billing_storm_seed, pg_engines):  # noqa: F811
    """Replay after the fact → {"processed": 0, "duplicates": 1, "ignored": 0}
    via the status=='paid' pre-check (branch b); paid exactly once."""
    from app.services import billing_service

    admin, app_engine = pg_engines
    external = _checkout(app_engine)["external_id"]
    body = _stripe_event(external, 99800)
    first = _run(
        billing_service.process_stripe_event(body, _signed(body), provider=_stripe_provider())
    )
    assert first == {"processed": 1, "duplicates": 0, "ignored": 0}
    replay = _run(
        billing_service.process_stripe_event(body, _signed(body), provider=_stripe_provider())
    )
    assert replay == {"processed": 0, "duplicates": 1, "ignored": 0}
    with admin.begin() as conn:
        assert _count(conn, "SELECT count(*) FROM invoices WHERE status = 'paid'") == 1
        assert _count(conn, "SELECT count(*) FROM subscriptions WHERE status = 'active'") == 1


def test_stripe_amount_mismatch_rejected_invoice_untouched(
    billing_storm_seed, pg_engines  # noqa: F811
):
    """04_TRD §4.4: provider signature AND amount re-verification against our
    record — a webhook for the wrong amount raises ERR_AMOUNT_MISMATCH 400 and
    leaves the invoice (money as fixed-point string) untouched."""
    from app.core.responses import ApiError
    from app.services import billing_service

    admin, app_engine = pg_engines
    external = _checkout(app_engine)["external_id"]
    body = _stripe_event(external, 100)  # 1.00 vs our 998.00
    with pytest.raises(ApiError) as ei:
        _run(
            billing_service.process_stripe_event(body, _signed(body), provider=_stripe_provider())
        )
    assert (ei.value.code, ei.value.status) == ("ERR_AMOUNT_MISMATCH", 400)
    with admin.begin() as conn:
        status, amount = conn.execute(
            text("SELECT status, amount::text FROM invoices")
        ).one()
        assert status == "pending" and amount == "998.00"
        assert _count(conn, "SELECT count(*) FROM subscriptions WHERE status = 'active'") == 0


def test_stripe_paid_event_on_refunded_invoice_ignored(billing_storm_seed, pg_engines):  # noqa: F811
    """PAIDABLE_STATUSES ('pending','failed'): a paid event for a refunded
    invoice is 'ignored' — refunded never resurrects."""
    from app.services import billing_service

    admin, app_engine = pg_engines
    external = _checkout(app_engine)["external_id"]
    with admin.begin() as conn:
        conn.execute(
            text("UPDATE invoices SET status = 'refunded' WHERE tenant_id = :t"), {"t": BTID}
        )
    body = _stripe_event(external, 99800)
    counts = _run(
        billing_service.process_stripe_event(body, _signed(body), provider=_stripe_provider())
    )
    assert counts == {"processed": 0, "duplicates": 0, "ignored": 1}
    with admin.begin() as conn:
        status, paid_at = conn.execute(text("SELECT status, paid_at FROM invoices")).one()
        assert status == "refunded" and paid_at is None
        assert _count(conn, "SELECT count(*) FROM subscriptions WHERE status = 'active'") == 0


# =================================================================================
# Group E — bKash/Nagad/manual 501 storm honesty (5 rows). The 501 IS the
# shipped contract (no live sandbox until merchant onboarding) — no test may
# fabricate a successful bKash callback (no unshipped behavior implied).
# =================================================================================


STORM_N = 8


def test_bkash_callback_storm_all_501_db_byte_identical(billing_storm_seed, pg_engines):  # noqa: F811
    """N concurrent POST /billing/webhooks/bkash (garbage payloads) → every
    request 501 ERR_NOT_IMPLEMENTED — the route raises before any signature
    check, lookup, or parse — and invoices/subscriptions byte-identical."""
    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO subscriptions (id, tenant_id, plan, provider, status) "
                "VALUES (:i, :t, 'starter', 'manual', 'past_due')"
            ),
            {"i": str(uuid.uuid4()), "t": BTID},
        )
        conn.execute(
            text(
                "INSERT INTO invoices (id, tenant_id, provider, amount, status) "
                "VALUES (:i, :t, 'manual', '998.00', 'pending')"
            ),
            {"i": str(uuid.uuid4()), "t": BTID},
        )
    before = _billing_dump(admin)

    from app.api.v1 import billing as billing_mod
    from app.core.responses import install_exception_handlers

    app = FastAPI()
    install_exception_handlers(app)
    app.include_router(billing_mod.router, prefix="/api/v1")
    outcomes: list = []

    def _post(out: list) -> None:
        client = TestClient(app)
        r = client.post("/api/v1/billing/webhooks/bkash", content=b"\xff garbage-not-json \x00")
        out.append((r.status_code, r.json()["error"]["code"]))

    threads = [threading.Thread(target=_post, args=(outcomes,)) for _ in range(STORM_N)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(60)
    assert outcomes == [(501, "ERR_NOT_IMPLEMENTED")] * STORM_N
    assert _billing_dump(admin) == before


@pytest.mark.parametrize("provider", ["bkash", "nagad", "manual"])
def test_non_stripe_webhook_sequential_501(billing_hook_client, provider: str) -> None:
    resp = billing_hook_client.post(f"/api/v1/billing/webhooks/{provider}", content=b"{}")
    assert resp.status_code == 501
    assert resp.json()["error"]["code"] == "ERR_NOT_IMPLEMENTED"


def test_unknown_provider_literal_422(billing_hook_client) -> None:
    """Path literal outside the route's Literal type → RequestValidationError
    handler → 422 ERR_VALIDATION envelope."""
    resp = billing_hook_client.post("/api/v1/billing/webhooks/rocket", content=b"{}")
    assert resp.status_code == 422
    assert resp.json()["error"]["code"] == "ERR_VALIDATION"


def test_bkash_501_fires_before_lookup_garbage_payload(billing_hook_client) -> None:
    """Garbage body still 501: the not-live branch runs after only
    `await request.body()` — no signature check, no invoice lookup, no parse."""
    resp = billing_hook_client.post("/api/v1/billing/webhooks/bkash", content=b"\xff\x00{broken")
    assert resp.status_code == 501
    assert resp.json()["error"]["code"] == "ERR_NOT_IMPLEMENTED"


def test_stripe_garbage_body_with_valid_sig_401(billing_hook_client) -> None:
    """Valid signature over malformed JSON → SDK construct_event fails → the
    fail-closed wrapper raises ERR_UNAUTHORIZED 401 before any lookup."""
    body = b"{definitely not json"
    resp = billing_hook_client.post(
        "/api/v1/billing/webhooks/stripe",
        content=body,
        headers={"Stripe-Signature": _signed(body, "whsec_api")},
    )
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "ERR_UNAUTHORIZED"
