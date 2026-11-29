"""P2.14 WhatsApp service spec — inbound (verify→dedupe→contact match/create→
lead-inbox park→persist, E1 <10s synchronous), outbound + template via the
stub Meta client, capture-to-deal heuristic name (FR-501/502/503)."""

import os
import uuid
from datetime import datetime, timezone

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError, ProgrammingError

from app.core.responses import ApiError
from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

TENANT_A = "11111111-1111-4111-8111-111111111111"
TENANT_B = "22222222-2222-4222-8222-222222222222"
USER_A = "33333333-3333-4333-8333-333333333333"
CHANNEL_A = "44444444-4444-4444-8444-444444444444"
PNID = "pnid-100"  # Meta phone_number_id — the webhook routing key

WAMID_1 = "wamid.test-0001"
WAMID_2 = "wamid.test-0002"
MSG_TS = datetime(2026, 11, 29, 12, 0, 0, tzinfo=timezone.utc)


def _inbound(wamid: str = WAMID_1, frm: str = "8801700000001", body: str | None = "Hi"):
    from app.services.whatsapp_service import InboundMessage

    return InboundMessage(
        phone_number_id=PNID,
        wa_message_id=wamid,
        from_phone=frm,
        profile_name="Rahim",
        body=body,
        timestamp=MSG_TS,
        mtype="text",
    )


# ---------------------------------------------------------------------------
# Model/migration spec (pure — metadata + TENANT_TABLES coverage)
# ---------------------------------------------------------------------------


def test_whatsapp_tables_in_metadata() -> None:
    import app.models.whatsapp  # noqa: F401 — registers on Base.metadata
    from app.db.base import Base

    for t in ("channel_accounts", "messages", "lead_inbox"):
        assert t in Base.metadata.tables, t


def test_messages_wa_message_id_unique_where_not_null() -> None:
    import app.models.whatsapp  # noqa: F401
    from app.db.base import Base

    table = Base.metadata.tables["messages"]
    assert table.columns["wa_message_id"].nullable is True
    partial = [ix for ix in table.indexes if ix.columns.keys() == ["wa_message_id"] and ix.unique]
    assert partial, "partial unique index on wa_message_id required (idempotency)"


def test_tenant_tables_cover_whatsapp_tables() -> None:
    import app.models.whatsapp  # noqa: F401
    from app.db.rls import DRAFT_POLICY_TABLES, TENANT_TABLES

    for t in ("channel_accounts", "messages", "lead_inbox"):
        assert t in TENANT_TABLES or t in DRAFT_POLICY_TABLES, t


# ---------------------------------------------------------------------------
# Pure helpers: envelope parse + capture-to-deal heuristic name (FR-503)
# ---------------------------------------------------------------------------


def _payload(messages: list[dict]) -> dict:
    return {
        "object": "whatsapp_business_account",
        "entry": [
            {
                "id": "waba-1",
                "changes": [
                    {
                        "field": "messages",
                        "value": {
                            "messaging_product": "whatsapp",
                            "metadata": {"phone_number_id": PNID},
                            "contacts": [{"profile": {"name": "Rahim"}, "wa_id": "8801700000001"}],
                            "messages": messages,
                        },
                    }
                ],
            }
        ],
    }


def test_parse_inbound_extracts_text_message() -> None:
    from app.services.whatsapp_service import parse_inbound

    out = parse_inbound(
        _payload(
            [
                {
                    "from": "8801700000001",
                    "id": WAMID_1,
                    "timestamp": "1764411600",
                    "type": "text",
                    "text": {"body": "Hi"},
                }
            ]
        )
    )
    assert len(out) == 1
    m = out[0]
    assert m.phone_number_id == PNID
    assert m.wa_message_id == WAMID_1
    assert m.from_phone == "8801700000001"
    assert m.body == "Hi"
    assert m.timestamp.tzinfo is not None


def test_parse_inbound_ignores_statuses_and_other_fields() -> None:
    from app.services.whatsapp_service import parse_inbound

    payload = _payload([])
    payload["entry"][0]["changes"].append(
        {
            "field": "message_template_status_update",
            "value": {"message_template_id": "x"},
        }
    )
    payload["entry"][0]["changes"][0]["value"]["statuses"] = [
        {"id": WAMID_1, "status": "delivered"}
    ]
    assert parse_inbound(payload) == []


def test_parse_inbound_non_text_has_no_body() -> None:
    from app.services.whatsapp_service import parse_inbound

    out = parse_inbound(
        _payload(
            [
                {
                    "from": "8801700000001",
                    "id": WAMID_1,
                    "timestamp": "1764411600",
                    "type": "image",
                    "image": {"id": "media-1"},
                }
            ]
        )
    )
    assert out[0].body is None
    assert out[0].mtype == "image"


def test_parse_inbound_bad_envelope_raises() -> None:
    from app.services.whatsapp_service import parse_inbound

    for bad in (None, {}, {"entry": "nope"}, {"entry": [42]}):
        with pytest.raises(ApiError) as e:
            parse_inbound(bad)
        assert e.value.code == "ERR_VALIDATION"


NAME_CASES = [
    # (body, phone, expected) — first line of text; truncation at 80; phone fallback
    ("ছাতা কত দাম", None, "ছাতা কত দাম"),
    ("ছাতা কত দাম\n\nআর বোতল?", None, "ছাতা কত দাম"),
    ("  ", "8801700000000", "+8801700000000"),
    (None, "8801700000000", "+8801700000000"),
    ("", None, "New lead"),
    ("x" * 200, None, "x" * 80),
]


@pytest.mark.parametrize(("body", "phone", "expected"), NAME_CASES)
def test_suggest_deal_name(body: str | None, phone: str | None, expected: str) -> None:
    from app.services.whatsapp_service import suggest_deal_name

    assert suggest_deal_name(body, phone) == expected


def test_wa_phone_match_candidates_strip_country_code() -> None:
    from app.services.whatsapp_service import wa_phone_candidates

    assert wa_phone_candidates("8801700000000") == ["8801700000000", "01700000000"]
    assert wa_phone_candidates("12025550123") == ["12025550123"]


# ---------------------------------------------------------------------------
# DB-bound behaviors (real PG18 via migrated_db; bikri_app role = RLS)
# ---------------------------------------------------------------------------


def _db_env() -> None:
    os.environ["DATABASE_URL"] = os.environ["TEST_DATABASE_URL"]
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    from app.core.config import get_settings
    from app.db.session import reset_engines
    from app.services import whatsapp_service

    get_settings.cache_clear()
    reset_engines()
    whatsapp_service.reset_webhook_engines()


def _db_teardown() -> None:
    os.environ.pop("DATABASE_URL", None)
    os.environ.pop("APP_DATABASE_URL", None)
    from app.core.config import get_settings
    from app.db.session import reset_engines
    from app.services import whatsapp_service

    get_settings.cache_clear()
    reset_engines()
    whatsapp_service.reset_webhook_engines()


@pytest.fixture()
def wa_seed(migrated_db, pg_engines):  # noqa: F811
    admin, _app = pg_engines
    _db_env()
    pipe = str(uuid.uuid4())
    stage = str(uuid.uuid4())
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO workspaces (id, name) VALUES (:a, 'A'), (:b, 'B') "
                "ON CONFLICT (id) DO NOTHING"
            ),
            {"a": TENANT_A, "b": TENANT_B},
        )
        conn.execute(
            text(
                "INSERT INTO users (id, phone) VALUES (:u, '+8801700000099') "
                "ON CONFLICT (id) DO NOTHING"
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
                "INSERT INTO stages (id, tenant_id, pipeline_id, name, position, "
                "probability) VALUES (:s, :a, :p, 'New', 1, 10)"
            ),
            {"s": stage, "a": TENANT_A, "p": pipe},
        )
    yield {"pipeline": pipe, "stage": stage}
    with admin.begin() as conn:
        for stmt, params in (
            ("DELETE FROM lead_inbox", {}),
            ("DELETE FROM messages", {}),
            ("DELETE FROM deals", {}),
            ("DELETE FROM contacts", {}),
            ("DELETE FROM stages", {}),
            ("DELETE FROM pipelines", {}),
            ("DELETE FROM channel_accounts", {}),
            ("DELETE FROM user_memberships", {}),
            ("DELETE FROM users", {}),
            ("DELETE FROM workspaces", {}),
        ):
            conn.execute(text(stmt), params)
    _db_teardown()


def _run(coro_fn):
    import asyncio

    return asyncio.run(coro_fn())


def test_unknown_number_creates_contact_message_and_lead_inbox(wa_seed, pg_engines):  # noqa: F811
    """E1: unknown number auto-creates a contact + parks a lead-inbox entry
    with the capture-to-deal suggested name (<10s: one synchronous transaction)."""
    from app.services import whatsapp_service as ws

    async def scenario():
        channel = await ws.resolve_channel(PNID)
        assert channel is not None
        result = await ws.process_inbound_message(channel, _inbound())
        assert result == "stored"

    _run(scenario)
    admin, app_engine = pg_engines
    with admin.begin() as conn:
        contact = (
            conn.execute(
                text(
                    "SELECT name, primary_phone, tenant_id, created_by FROM contacts "
                    "WHERE tenant_id = :t"
                ),
                {"t": TENANT_A},
            )
            .mappings()
            .one()
        )
        assert contact["name"] == "Rahim"  # profile name, not fallback
        assert contact["primary_phone"] == "+8801700000001"
        assert str(contact["created_by"]) == USER_A
        msg = (
            conn.execute(
                text(
                    "SELECT direction, status, body, wa_message_id FROM messages "
                    "WHERE wa_message_id = :w"
                ),
                {"w": WAMID_1},
            )
            .mappings()
            .one()
        )
        assert msg["direction"] == "in"
        assert msg["status"] == "received"
        assert msg["body"] == "Hi"
        inbox = (
            conn.execute(text("SELECT status, suggested_name, snippet FROM lead_inbox"))
            .mappings()
            .one()
        )
        assert inbox["status"] == "new"
        assert inbox["suggested_name"] == "Hi"


def test_name_falls_back_to_phone_when_no_profile_name(wa_seed, pg_engines):  # noqa: F811
    from app.services import whatsapp_service as ws

    msg = _inbound()
    object.__setattr__(msg, "profile_name", None)
    object.__setattr__(msg, "body", None)

    async def scenario():
        channel = await ws.resolve_channel(PNID)
        assert await ws.process_inbound_message(channel, msg) == "stored"

    _run(scenario)
    admin, _app = pg_engines
    with admin.begin() as conn:
        name = conn.execute(text("SELECT name FROM contacts")).scalar()
        assert name == "+8801700000001"  # FR-503 fallback = phone


def test_known_number_matches_contact_and_upgrades_fallback_name(wa_seed, pg_engines):  # noqa: F811
    from app.services import whatsapp_service as ws

    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO contacts (id, tenant_id, name, primary_phone, created_by) "
                "VALUES (:i, :t, :n, :p, :u)"
            ),
            {
                "i": str(uuid.uuid4()),
                "t": TENANT_A,
                "n": "+8801700000001",  # previous phone-fallback name
                "p": "+8801700000001",
                "u": USER_A,
            },
        )

    async def scenario():
        channel = await ws.resolve_channel(PNID)
        assert await ws.process_inbound_message(channel, _inbound()) == "stored"

    _run(scenario)
    with admin.begin() as conn:
        assert conn.execute(text("SELECT count(*) FROM contacts")).scalar() == 1
        assert conn.execute(text("SELECT name FROM contacts")).scalar() == "Rahim"


def test_replayed_wa_message_id_is_duplicate(wa_seed, pg_engines):  # noqa: F811
    from app.services import whatsapp_service as ws

    async def scenario():
        channel = await ws.resolve_channel(PNID)
        assert await ws.process_inbound_message(channel, _inbound()) == "stored"
        assert await ws.process_inbound_message(channel, _inbound()) == "duplicate"
        assert await ws.process_inbound_message(channel, _inbound(WAMID_1)) == "duplicate"

    _run(scenario)
    admin, _app = pg_engines
    with admin.begin() as conn:
        assert conn.execute(text("SELECT count(*) FROM messages")).scalar() == 1
        assert conn.execute(text("SELECT count(*) FROM contacts")).scalar() == 1
        assert conn.execute(text("SELECT count(*) FROM lead_inbox")).scalar() == 1


def test_wa_message_id_unique_constraint_backstop(wa_seed, pg_engines):  # noqa: F811
    """DB-level idempotency: even without the service pre-check, the partial
    unique index rejects a second row for the same wa_message_id."""
    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO contacts (id, tenant_id, name, primary_phone, created_by) "
                "VALUES (:i, :t, 'C', '+8801700000001', :u)"
            ),
            {"i": str(uuid.uuid4()), "t": TENANT_A, "u": USER_A},
        )
        cid = conn.execute(text("SELECT id FROM contacts")).scalar()
        row = {
            "i": str(uuid.uuid4()),
            "t": TENANT_A,
            "c": str(cid),
            "ch": CHANNEL_A,
            "w": WAMID_1,
            "u": USER_A,
        }
        insert = text(
            "INSERT INTO messages (id, tenant_id, channel_account_id, contact_id, "
            "direction, wa_message_id, body, status) VALUES "
            "(:i, :t, :ch, :c, 'in', :w, 'x', 'received')"
        )
        conn.execute(insert, row)
        with pytest.raises(IntegrityError):
            conn.execute(
                insert,
                {**row, "i": str(uuid.uuid4())},
            )


def test_no_open_deal_parks_inbox_open_deal_suppresses_it(wa_seed, pg_engines):  # noqa: F811
    """AppFlow §3: the capture chip fires when the contact has no open deal."""
    from app.services import whatsapp_service as ws

    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO contacts (id, tenant_id, name, primary_phone, created_by) "
                "VALUES (:i, :t, 'Rahim Store', '+8801700000001', :u)"
            ),
            {"i": str(uuid.uuid4()), "t": TENANT_A, "u": USER_A},
        )
        cid = conn.execute(text("SELECT id FROM contacts")).scalar()
        conn.execute(
            text(
                "INSERT INTO deals (id, tenant_id, title, value, pipeline_id, stage_id, "
                "status, owner_id, contact_id, created_by) VALUES "
                "(:d, :t, 'Open deal', 500, :p, :s, 'open', :u, :c, :u)"
            ),
            {
                "d": str(uuid.uuid4()),
                "t": TENANT_A,
                "p": wa_seed["pipeline"],
                "s": wa_seed["stage"],
                "u": USER_A,
                "c": str(cid),
            },
        )

    async def scenario():
        channel = await ws.resolve_channel(PNID)
        assert await ws.process_inbound_message(channel, _inbound()) == "stored"

    _run(scenario)
    with admin.begin() as conn:
        assert conn.execute(text("SELECT count(*) FROM lead_inbox")).scalar() == 0


def test_inbound_routes_to_channel_tenant_only(wa_seed, pg_engines):  # noqa: F811
    """R-G2: tenant comes from the channel account row, never the payload."""
    from app.services import whatsapp_service as ws

    async def scenario():
        channel = await ws.resolve_channel(PNID)
        assert str(channel.tenant_id) == TENANT_A
        await ws.process_inbound_message(channel, _inbound())

    _run(scenario)
    admin, app_engine = pg_engines
    with admin.begin() as conn:
        tenants = {str(r[0]) for r in conn.execute(text("SELECT DISTINCT tenant_id FROM contacts"))}
        assert tenants == {TENANT_A}
    # CI-gate pattern: bikri_app with no GUC sees zero tenant rows
    with app_engine.connect() as conn:
        assert conn.execute(text("SELECT count(*) FROM messages")).scalar() == 0
        assert conn.execute(text("SELECT count(*) FROM lead_inbox")).scalar() == 0
        assert conn.execute(text("SELECT count(*) FROM channel_accounts")).scalar() == 0


def test_cross_tenant_message_insert_violates_policy(wa_seed, pg_engines):  # noqa: F811
    admin, app_engine = pg_engines
    with app_engine.connect() as conn:
        with conn.begin():
            conn.execute(text(f"SET LOCAL app.tenant_id = '{TENANT_A}'"))
            with pytest.raises(ProgrammingError):
                conn.execute(
                    text(
                        "INSERT INTO messages (id, tenant_id, channel_account_id, "
                        "contact_id, direction, body, status) VALUES "
                        "(gen_random_uuid(), :b, :ch, gen_random_uuid(), 'in', 'x', "
                        "'received')"
                    ),
                    {"b": TENANT_B, "ch": CHANNEL_A},
                )


def test_process_webhook_counts_and_unknown_channel_ignored(wa_seed, pg_engines):  # noqa: F811
    from app.services import whatsapp_service as ws

    payload = _payload(
        [
            {
                "from": "8801700000001",
                "id": WAMID_1,
                "timestamp": "1764411600",
                "type": "text",
                "text": {"body": "Hi"},
            },
            {
                "from": "8801700000002",
                "id": WAMID_2,
                "timestamp": "1764411601",
                "type": "text",
                "text": {"body": "yo"},
            },
        ]
    )
    payload["entry"][0]["changes"][0]["value"]["metadata"]["phone_number_id"] = "pnid-unknown"

    async def scenario():
        return await ws.process_webhook(payload)

    result = _run(scenario)
    assert result == {"processed": 0, "duplicates": 0, "ignored": 2}
    admin, _app = pg_engines
    with admin.begin() as conn:
        assert conn.execute(text("SELECT count(*) FROM messages")).scalar() == 0


def test_resolve_channel_misses_returns_none(wa_seed):  # noqa: F811
    from app.services import whatsapp_service as ws

    async def scenario():
        return await ws.resolve_channel("pnid-does-not-exist")

    assert _run(scenario) is None


# ---------------------------------------------------------------------------
# Outbound + template (stub provider) + channel connect
# ---------------------------------------------------------------------------


class RecordingMetaClient:
    def __init__(self) -> None:
        self.calls: list[tuple] = []

    def send_text(self, phone_number_id: str, to: str, body: str) -> str:
        self.calls.append(("text", phone_number_id, to, body))
        return "wamid.out-1"

    def send_template(
        self,
        phone_number_id: str,
        to: str,
        template_name: str,
        language: str,
        params: list[str],
    ) -> str:
        self.calls.append(("template", phone_number_id, to, template_name, language, params))
        return "wamid.out-2"


@pytest.fixture()
def recording_client():
    from app.integrations import whatsapp as integration

    fake = RecordingMetaClient()
    integration.set_meta_client(fake)
    yield fake
    integration.set_meta_client(integration.StubMetaClient())


def _seed_contact(admin) -> str:
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO contacts (id, tenant_id, name, primary_phone, created_by) "
                "VALUES (:i, :t, 'Rahim', '+8801700000001', :u)"
            ),
            {"i": str(uuid.uuid4()), "t": TENANT_A, "u": USER_A},
        )
        return str(conn.execute(text("SELECT id FROM contacts")).scalar())


def test_send_message_persists_sent_row_and_calls_provider(wa_seed, recording_client, pg_engines):  # noqa: F811
    from app.db.repository import TenantRepository
    from app.services import whatsapp_service as ws

    admin, _app = pg_engines
    contact_id = _seed_contact(admin)

    async def scenario():
        from app.db.session import SessionLocal

        async with SessionLocal() as session:
            async with session.begin():
                await session.execute(text(f"SET LOCAL app.tenant_id = '{TENANT_A}'"))
                repo = TenantRepository(session, uuid.UUID(TENANT_A))
                data = await ws.send_message(
                    session,
                    repo,
                    uuid.UUID(USER_A),
                    uuid.UUID(contact_id),
                    body="আপনাকে স্বাগতম",
                )
                assert data["status"] == "sent"
                assert data["wa_message_id"] == "wamid.out-1"

    _run(scenario)
    assert recording_client.calls == [("text", PNID, "+8801700000001", "আপনাকে স্বাগতম")]
    with admin.begin() as conn:
        row = (
            conn.execute(
                text(
                    "SELECT direction, status, body, template_name FROM messages "
                    "WHERE wa_message_id = 'wamid.out-1'"
                )
            )
            .mappings()
            .one()
        )
        assert row["direction"] == "out"
        assert row["status"] == "sent"
        assert row["body"] == "আপনাকে স্বাগতম"
        assert row["template_name"] is None


def test_send_template_sets_template_name(wa_seed, recording_client, pg_engines):  # noqa: F811
    from app.db.repository import TenantRepository
    from app.services import whatsapp_service as ws

    admin, _app = pg_engines
    contact_id = _seed_contact(admin)

    async def scenario():
        from app.db.session import SessionLocal

        async with SessionLocal() as session:
            async with session.begin():
                await session.execute(text(f"SET LOCAL app.tenant_id = '{TENANT_A}'"))
                repo = TenantRepository(session, uuid.UUID(TENANT_A))
                data = await ws.send_template(
                    session,
                    repo,
                    uuid.UUID(USER_A),
                    uuid.UUID(contact_id),
                    template_name="order_confirm",
                    params=["Rahim", "500"],
                    language="bn",
                )
                assert data["template_name"] == "order_confirm"

    _run(scenario)
    assert recording_client.calls == [
        ("template", PNID, "+8801700000001", "order_confirm", "bn", ["Rahim", "500"])
    ]
    with admin.begin() as conn:
        row = (
            conn.execute(
                text(
                    "SELECT template_name, body, status FROM messages "
                    "WHERE template_name IS NOT NULL"
                )
            )
            .mappings()
            .one()
        )
        assert row["template_name"] == "order_confirm"
        assert row["body"] == "Rahim 500"
        assert row["status"] == "sent"


def test_send_message_empty_body_rejected(wa_seed, pg_engines):  # noqa: F811
    from app.db.repository import TenantRepository
    from app.services import whatsapp_service as ws

    admin, _app = pg_engines
    contact_id = _seed_contact(admin)

    async def scenario():
        from app.db.session import SessionLocal

        async with SessionLocal() as session:
            async with session.begin():
                await session.execute(text(f"SET LOCAL app.tenant_id = '{TENANT_A}'"))
                repo = TenantRepository(session, uuid.UUID(TENANT_A))
                with pytest.raises(ApiError) as e:
                    await ws.send_message(
                        session, repo, uuid.UUID(USER_A), uuid.UUID(contact_id), body="  "
                    )
                assert e.value.code == "ERR_VALIDATION"

    _run(scenario)


def test_send_message_unknown_contact_404(wa_seed):  # noqa: F811
    from app.core.responses import ApiError
    from app.db.repository import TenantRepository
    from app.services import whatsapp_service as ws

    async def scenario():
        from app.db.session import SessionLocal

        async with SessionLocal() as session:
            async with session.begin():
                await session.execute(text(f"SET LOCAL app.tenant_id = '{TENANT_A}'"))
                repo = TenantRepository(session, uuid.UUID(TENANT_A))
                with pytest.raises(ApiError) as e:
                    await ws.send_message(session, repo, uuid.UUID(USER_A), uuid.uuid4(), body="hi")
                assert e.value.status == 404

    _run(scenario)


def test_connect_channel_creates_connected_stub(wa_seed, pg_engines):  # noqa: F811
    """Embedded-signup stub: creates the channel row; credentials stay NULL
    until the real signup flow lands (CONCERN)."""
    from app.db.repository import TenantRepository
    from app.services import whatsapp_service as ws

    async def scenario():
        from app.db.session import SessionLocal

        async with SessionLocal() as session:
            async with session.begin():
                await session.execute(text(f"SET LOCAL app.tenant_id = '{TENANT_A}'"))
                repo = TenantRepository(session, uuid.UUID(TENANT_A))
                data = await ws.connect_channel(
                    session,
                    repo,
                    uuid.UUID(USER_A),
                    provider="whatsapp",
                    external_id="pnid-200",
                    display_name="Second Shop",
                )
                assert data["status"] == "connected"
                assert data["provider"] == "whatsapp"

    _run(scenario)
    admin, _app = pg_engines
    with admin.begin() as conn:
        row = (
            conn.execute(
                text(
                    "SELECT tenant_id, status, credentials_encrypted FROM channel_accounts "
                    "WHERE external_id = 'pnid-200'"
                )
            )
            .mappings()
            .one()
        )
        assert str(row["tenant_id"]) == TENANT_A
        assert row["status"] == "connected"
        assert row["credentials_encrypted"] is None


def test_duplicate_external_id_connect_conflicts(wa_seed):  # noqa: F811
    from app.db.repository import TenantRepository
    from app.services import whatsapp_service as ws

    async def scenario():
        from app.db.session import SessionLocal

        async with SessionLocal() as session:
            async with session.begin():
                await session.execute(text(f"SET LOCAL app.tenant_id = '{TENANT_A}'"))
                repo = TenantRepository(session, uuid.UUID(TENANT_A))
                with pytest.raises(ApiError) as e:
                    await ws.connect_channel(
                        session,
                        repo,
                        uuid.UUID(USER_A),
                        provider="whatsapp",
                        external_id=PNID,
                        display_name="Dup",
                    )
                assert e.value.status == 409

    _run(scenario)


def test_stub_default_provider_makes_no_network_calls(wa_seed):  # noqa: F811
    """The default client is the stub — P2.14 ships with NO live Meta calls."""
    from app.integrations import whatsapp as integration

    client = integration.get_meta_client()
    assert isinstance(client, integration.StubMetaClient)
    wamid = client.send_text(PNID, "+8801700000001", "hello")
    assert wamid.startswith("wamid.stub.")
