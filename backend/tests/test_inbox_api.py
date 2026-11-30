"""Wave A2: inbox triage + outbound reply (FR-501–503, 02_AppFlow P3.13).

Local: router contract over fakes — the permission matrix table (reads =
contacts.read for every role; triage/reply = write actions, viewer 403).
CI (R-P06): tenant scoping + leak → 404, status filter, thread keyset walk,
convert (default pipeline stage 1, editable suggested name, entry done),
dismiss/resolve transitions, and the reply route against the stub provider.
"""

import os
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.core.tenant import TenantClaims, get_claims
from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

TENANT_A = "81111111-1111-4111-8111-111111111111"
TENANT_B = "81111111-1111-4111-8111-222222222222"
TENANT_C = "81111111-1111-4111-8111-333333333333"
USER_A = "83333333-3333-4333-8333-333333333331"
USER_B = "83333333-3333-4333-8333-333333333332"
CONTACT_A = "85555555-5555-4555-8555-555555555555"
CONTACT_B = "85555555-5555-4555-8555-555555555556"
CONTACT_C = "85555555-5555-4555-8555-555555555557"
PIPE_A = "86666666-6666-4666-8666-666666666666"
PIPE_B = "86666666-6666-4666-8666-666666666667"
ENTRY_A1 = "87777777-7777-4777-8777-777777777771"  # new, has message + suggestion
ENTRY_A2 = "87777777-7777-4777-8777-777777777772"  # new (editable-name test)
ENTRY_A3 = "87777777-7777-4777-8777-777777777773"  # new (resolve test)
ENTRY_A_DONE = "87777777-7777-4777-8777-777777777774"
ENTRY_A_GONE = "87777777-7777-4777-8777-777777777775"
ENTRY_B1 = "87777777-7777-4777-8777-777777777776"
ENTRY_C1 = "87777777-7777-4777-8777-777777777777"

# inbox entries, oldest → newest (list order test)
ENTRY_TIMES = {
    ENTRY_C1: "2026-11-19 09:00:00+00",
    ENTRY_A_GONE: "2026-11-20 09:00:00+00",
    ENTRY_A_DONE: "2026-11-21 09:00:00+00",
    ENTRY_A3: "2026-11-22 09:00:00+00",
    ENTRY_A2: "2026-11-23 09:00:00+00",
    ENTRY_A1: "2026-11-24 09:00:00+00",
    ENTRY_B1: "2026-11-25 09:00:00+00",
}
MSG_TIMES = ["2026-11-24 10:00:00+00", "2026-11-24 11:00:00+00", "2026-11-24 12:00:00+00"]

TABLES = (
    "lead_inbox",
    "messages",
    "payments",
    "dues_accounts",
    "activities",
    "deals",
    "stages",
    "pipelines",
    "contacts",
    "channel_accounts",
    "user_memberships",
    "users",
    "workspaces",
)


# ---------------------------------------------------------------------------
# Router contract (fakes)
# ---------------------------------------------------------------------------


def _app_for(role: str) -> TestClient:
    from fastapi import FastAPI

    from app.api.v1.inbox import inbox_router, messages_router
    from app.core.responses import install_exception_handlers
    from app.core.tenant import tenant_session

    app = FastAPI()
    install_exception_handlers(app)
    app.include_router(inbox_router, prefix="/api/v1")
    app.include_router(messages_router, prefix="/api/v1")

    async def fake_session():
        yield object()  # service faked; session never touched

    app.dependency_overrides[get_claims] = lambda: TenantClaims(
        sub=uuid.UUID(USER_A), tid=uuid.UUID(TENANT_A), role=role
    )
    app.dependency_overrides[tenant_session] = fake_session
    return TestClient(app)


def _fake(monkeypatch, name, payload=None):
    from app.services import whatsapp_service

    calls: list = []

    async def spy(*a, **kw):
        calls.append({"args": a, "kw": kw})
        return payload if payload is not None else {}

    monkeypatch.setattr(whatsapp_service, name, spy)
    return calls


@pytest.mark.parametrize(
    "role,expected",
    [("owner", 200), ("admin", 200), ("member", 200), ("viewer", 200)],
)
def test_inbox_reads_open_to_every_role(monkeypatch, role, expected):
    _fake(monkeypatch, "list_inbox", {"items": [], "next_cursor": None})
    resp = _app_for(role).get("/api/v1/inbox")
    assert resp.status_code == expected
    assert resp.json() == {"ok": True, "data": {"items": [], "next_cursor": None}}


def test_inbox_list_forwards_status_filter(monkeypatch):
    calls = _fake(monkeypatch, "list_inbox", {"items": [], "next_cursor": None})
    _app_for("viewer").get("/api/v1/inbox", params={"status": "new", "limit": 5, "cursor": "t"})
    assert calls[0]["kw"]["status"] == "new"
    assert calls[0]["kw"]["limit"] == 5 and calls[0]["kw"]["cursor"] == "t"
    # tenant comes from the JWT, never the client
    assert calls[0]["args"][1].tenant_id == uuid.UUID(TENANT_A)


@pytest.mark.parametrize(
    "role,expected",
    [("owner", 200), ("admin", 200), ("member", 200), ("viewer", 403)],
)
def test_convert_is_a_write_action(monkeypatch, role, expected):
    calls = _fake(monkeypatch, "convert_entry", {"deal_id": "d", "entry_id": "e", "status": "done"})
    resp = _app_for(role).post(f"/api/v1/inbox/{ENTRY_A1}/convert", json={"name": "Fixed"})
    assert resp.status_code == expected
    if expected == 200:
        assert calls[0]["kw"]["name"] == "Fixed"
    else:
        assert resp.json()["error"]["code"] == "ERR_FORBIDDEN" and not calls


@pytest.mark.parametrize(
    "route,service", [("dismiss", "resolve_entry"), ("resolve", "resolve_entry")]
)
@pytest.mark.parametrize("role,expected", [("owner", 200), ("member", 200), ("viewer", 403)])
def test_dismiss_resolve_matrix(monkeypatch, route, service, role, expected):
    calls = _fake(monkeypatch, service, {"id": "e", "status": "done"})
    resp = _app_for(role).post(f"/api/v1/inbox/{ENTRY_A1}/{route}")
    assert resp.status_code == expected
    if expected != 200:
        assert not calls


def test_thread_read_open_to_viewer(monkeypatch):
    _fake(monkeypatch, "get_thread", {"items": [], "next_cursor": None})
    resp = _app_for("viewer").get(f"/api/v1/inbox/{ENTRY_A1}/thread")
    assert resp.status_code == 200


@pytest.mark.parametrize("role,expected", [("owner", 200), ("member", 200), ("viewer", 403)])
def test_send_reply_matrix(monkeypatch, role, expected):
    _fake(monkeypatch, "send_message", {"id": "m"})
    resp = _app_for(role).post(
        "/api/v1/messages/send", json={"contact_id": CONTACT_A, "body": "ধন্যবাদ"}
    )
    assert resp.status_code == expected


# ---------------------------------------------------------------------------
# DB round-trips (R-P06: skipped locally, CI-blocking on pg)
# ---------------------------------------------------------------------------


@pytest.fixture()
def inbox_env(migrated_db, pg_engines):  # noqa: F811
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    from app.core.config import get_settings
    from app.db.session import reset_engines

    get_settings.cache_clear()
    reset_engines()
    admin, _app = pg_engines
    _wipe(admin)
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO workspaces (id, name) VALUES (:a, 'A'), (:b, 'B'), (:c, 'C')"
            ),
            {"a": TENANT_A, "b": TENANT_B, "c": TENANT_C},
        )
        conn.execute(
            text("INSERT INTO users (id, phone) VALUES (:ua, :p1), (:ub, :p2)"),
            {"ua": USER_A, "p1": "+8801700021001", "ub": USER_B, "p2": "+8801700021002"},
        )
        conn.execute(
            text(
                "INSERT INTO user_memberships (tenant_id, user_id, role) VALUES "
                "(:a, :ua, 'owner'), (:b, :ub, 'owner'), (:c, :ub, 'owner')"
            ),
            {"a": TENANT_A, "ua": USER_A, "b": TENANT_B, "ub": USER_B, "c": TENANT_C},
        )
        for tid, ch, pn, uid in (
            (TENANT_A, "84444444-4444-4444-8444-444444444441", "pnid-inbox-a", USER_A),
            (TENANT_B, "84444444-4444-4444-8444-444444444442", "pnid-inbox-b", USER_B),
            (TENANT_C, "84444444-4444-4444-8444-444444444443", "pnid-inbox-c", USER_B),
        ):
            conn.execute(
                text(
                    "INSERT INTO channel_accounts (id, tenant_id, provider, external_id, "
                    "status, connected_by) VALUES (:ch, :t, 'whatsapp', :pn, 'connected', :u)"
                ),
                {"ch": ch, "t": tid, "pn": pn, "u": uid},
            )
        conn.execute(
            text(
                "INSERT INTO contacts (id, tenant_id, name, primary_phone, owner_id, created_by) "
                "VALUES (:ca, :a, 'Rahim', '+8801700022010', :ua, :ua), "
                "(:cb, :b, 'Karim B', '+8801700022011', :ub, :ub), "
                "(:cc, :c, 'No Pipeline', '+8801700022012', :ub, :ub)"
            ),
            {
                "ca": CONTACT_A, "a": TENANT_A, "ua": USER_A,
                "cb": CONTACT_B, "b": TENANT_B, "ub": USER_B,
                "cc": CONTACT_C, "c": TENANT_C,
            },
        )
        for pipe, tid in ((PIPE_A, TENANT_A), (PIPE_B, TENANT_B)):
            conn.execute(
                text(
                    "INSERT INTO pipelines (id, tenant_id, name, position) "
                    "VALUES (:p, :t, 'P', 0)"
                ),
                {"p": pipe, "t": tid},
            )
            conn.execute(
                text(
                    "INSERT INTO stages (id, tenant_id, pipeline_id, name, position) VALUES "
                    "(gen_random_uuid(), :t, :p, 'S1', 1), "
                    "(gen_random_uuid(), :t, :p, 'S2', 2), "
                    "(gen_random_uuid(), :t, :p, 'S3', 3)"
                ),
                {"t": tid, "p": pipe},
            )
        msg1 = "88888888-8888-4888-8888-888888888881"
        for i, ts in enumerate(MSG_TIMES):
            conn.execute(
                text(
                    "INSERT INTO messages (id, tenant_id, channel_account_id, contact_id, "
                    "direction, body, status, sent_at, created_at) VALUES "
                    "(:m, :a, :ch, :c, 'in', :b, 'received', :ts, :ts)"
                ),
                {
                    "m": f"88888888-8888-4888-8888-88888888888{i + 1}",
                    "a": TENANT_A,
                    "ch": "84444444-4444-4444-8444-444444444441",
                    "c": CONTACT_A,
                    "b": f"msg {i}",
                    "ts": ts,
                },
            )
        # a message on ANOTHER contact — must never leak into A1's thread
        conn.execute(
            text(
                "INSERT INTO messages (id, tenant_id, channel_account_id, contact_id, "
                "direction, body, status, sent_at, created_at) VALUES "
                "(:m, :a, :ch, :cb, 'in', 'other thread', 'received', :ts, :ts)"
            ),
            {
                "m": "88888888-8888-4888-8888-888888888889",
                "a": TENANT_A,
                "ch": "84444444-4444-4444-8444-444444444441",
                "cb": CONTACT_B,
                "ts": "2026-11-24 13:00:00+00",
            },
        )
        for eid, ts in ENTRY_TIMES.items():
            if eid == ENTRY_B1:
                contact, ch = CONTACT_B, "84444444-4444-4444-8444-444444444442"
            elif eid == ENTRY_C1:
                contact, ch = CONTACT_C, "84444444-4444-4444-8444-444444444443"
            else:
                contact, ch = CONTACT_A, "84444444-4444-4444-8444-444444444441"
            status = (
                "done" if eid == ENTRY_A_DONE
                else "dismissed" if eid == ENTRY_A_GONE
                else "new"
            )
            conn.execute(
                text(
                    "INSERT INTO lead_inbox (id, tenant_id, channel_account_id, contact_id, "
                    "message_id, status, suggested_name, snippet, created_at) VALUES "
                    "(:e, :t, :ch, :c, :m, :st, :sn, :sp, :ts)"
                ),
                {
                    "e": eid,
                    "t": TENANT_C if eid == ENTRY_C1 else TENANT_B if eid == ENTRY_B1 else TENANT_A,
                    "ch": ch,
                    "c": contact,
                    "m": msg1 if eid == ENTRY_A1 else None,
                    "st": status,
                    "sn": "ছাতা কত দাম" if eid in (ENTRY_A1, ENTRY_B1, ENTRY_C1) else "Old lead",
                    "sp": "ছাতা কত দাম" if eid in (ENTRY_A1, ENTRY_B1, ENTRY_C1) else None,
                    "ts": ts,
                },
            )
    yield pg_engines
    _wipe(admin)
    os.environ.pop("APP_DATABASE_URL", None)
    get_settings.cache_clear()
    reset_engines()


def _wipe(admin) -> None:
    with admin.begin() as conn:
        for table in TABLES:
            conn.execute(text(f"DELETE FROM {table}"))


@pytest.fixture()
def _reset_overrides():
    yield
    from app.main import app

    app.dependency_overrides.pop(get_claims, None)


def _client_for(tid: str, user: str, role: str) -> TestClient:
    from app.main import app

    claims = TenantClaims(sub=uuid.UUID(user), tid=uuid.UUID(tid), role=role)
    app.dependency_overrides[get_claims] = lambda: claims
    return TestClient(app)


def test_list_inbox_scoped_ordered_with_payload(inbox_env, _reset_overrides):  # noqa: F811
    resp = _client_for(TENANT_A, USER_A, "owner").get("/api/v1/inbox")
    assert resp.status_code == 200
    data = resp.json()["data"]
    ids = [i["id"] for i in data["items"]]
    assert set(ids) == {ENTRY_A1, ENTRY_A2, ENTRY_A3, ENTRY_A_DONE, ENTRY_A_GONE}
    assert ids == [
        ENTRY_A1, ENTRY_A2, ENTRY_A3, ENTRY_A_DONE, ENTRY_A_GONE,
    ]  # newest first
    top = data["items"][0]
    assert top["status"] == "new"
    assert top["suggested_name"] == "ছাতা কত দাম"  # FR-503 heuristic output parked at capture
    assert top["contact_name"] == "Rahim" and top["contact_phone"] == "+8801700022010"
    assert top["message_id"] == "88888888-8888-4888-8888-888888888881"
    assert data["next_cursor"] is None


@pytest.mark.parametrize(
    "status,expected",
    [
        ("new", {ENTRY_A1, ENTRY_A2, ENTRY_A3}),
        ("done", {ENTRY_A_DONE}),
        ("dismissed", {ENTRY_A_GONE}),
    ],
)
def test_list_inbox_status_filter(inbox_env, _reset_overrides, status, expected):  # noqa: F811
    resp = _client_for(TENANT_A, USER_A, "member").get("/api/v1/inbox", params={"status": status})
    assert resp.status_code == 200
    assert {i["id"] for i in resp.json()["data"]["items"]} == expected


def test_list_inbox_other_tenants_only_theirs(inbox_env, _reset_overrides):  # noqa: F811
    b_items = _client_for(TENANT_B, USER_B, "owner").get("/api/v1/inbox").json()["data"]["items"]
    assert [i["id"] for i in b_items] == [ENTRY_B1]
    c_items = _client_for(TENANT_C, USER_B, "owner").get("/api/v1/inbox").json()["data"]["items"]
    assert [i["id"] for i in c_items] == [ENTRY_C1]


def test_inbox_actions_on_other_tenants_entry_are_404(inbox_env, _reset_overrides):  # noqa: F811
    for tid, user in ((TENANT_B, USER_B), (TENANT_C, USER_B)):
        client = _client_for(tid, user, "owner")
        for method, path in (
            ("get", f"/api/v1/inbox/{ENTRY_A1}/thread"),
            ("post", f"/api/v1/inbox/{ENTRY_A1}/convert"),
            ("post", f"/api/v1/inbox/{ENTRY_A1}/dismiss"),
            ("post", f"/api/v1/inbox/{ENTRY_A1}/resolve"),
        ):
            kwargs = {"json": {}} if method == "post" else {}
            resp = getattr(client, method)(path, **kwargs)
            assert resp.status_code == 404, (tid, path, resp.status_code)
            assert resp.json()["error"]["code"] == "ERR_NOT_FOUND"


def test_list_inbox_cursor_walk_with_mid_pagination_insert(inbox_env, _reset_overrides):  # noqa: F811
    seeded = [ENTRY_A1, ENTRY_A2, ENTRY_A3, ENTRY_A_DONE, ENTRY_A_GONE]
    client = _client_for(TENANT_A, USER_A, "owner")
    page1 = client.get("/api/v1/inbox", params={"limit": 2}).json()["data"]
    assert len(page1["items"]) == 2 and page1["next_cursor"]
    # a new lead parks mid-walk (newest event_at — belongs to a FRESH page 1)
    with inbox_env[0].begin() as conn:
        conn.execute(
            text(
                "INSERT INTO lead_inbox (id, tenant_id, channel_account_id, contact_id, "
                "status, suggested_name, created_at) VALUES "
                "(gen_random_uuid(), :t, :ch, :c, 'new', 'Late lead', now())"
            ),
            {"t": TENANT_A, "ch": "84444444-4444-4444-8444-444444444441", "c": CONTACT_A},
        )
    ids: list[str] = [i["id"] for i in page1["items"]]
    cursor = page1["next_cursor"]
    while cursor:
        page = client.get("/api/v1/inbox", params={"limit": 2, "cursor": cursor}).json()["data"]
        ids.extend(i["id"] for i in page["items"])
        cursor = page["next_cursor"]
    assert len(ids) == len(set(ids)) == 5  # originals exactly once, no skips
    assert set(ids) == set(seeded)  # the mid-walk insert is NOT duplicated into walked pages


def test_thread_scoped_ordered_and_cursor_walk(inbox_env, _reset_overrides):  # noqa: F811
    client = _client_for(TENANT_A, USER_A, "owner")
    page1 = client.get(f"/api/v1/inbox/{ENTRY_A1}/thread", params={"limit": 2})
    assert page1.status_code == 200
    p1 = page1.json()["data"]
    assert [m["body"] for m in p1["items"]] == ["msg 2", "msg 1"]  # newest first
    assert p1["next_cursor"]
    page2 = client.get(
        f"/api/v1/inbox/{ENTRY_A1}/thread",
        params={"limit": 2, "cursor": p1["next_cursor"]},
    )
    p2 = page2.json()["data"]
    got = [m["body"] for m in p1["items"] + p2["items"]]
    assert got == ["msg 2", "msg 1", "msg 0"]  # no dupes, no skips, other contact excluded
    assert p2["next_cursor"] is None


def test_convert_creates_deal_in_default_pipeline_stage1(inbox_env, _reset_overrides):  # noqa: F811
    admin, _app = inbox_env
    client = _client_for(TENANT_A, USER_A, "owner")
    resp = client.post(f"/api/v1/inbox/{ENTRY_A1}/convert", json={})
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["status"] == "done" and data["entry_id"] == ENTRY_A1
    with admin.begin() as conn:
        deal = conn.execute(
            text(
                "SELECT d.title, d.status, d.contact_id, d.owner_id, d.created_by, "
                "s.position, p.id AS pipeline_id FROM deals d "
                "JOIN stages s ON s.id = d.stage_id JOIN pipelines p ON p.id = d.pipeline_id "
                "WHERE d.id = :d"
            ),
            {"d": uuid.UUID(data["deal_id"])},
        ).mappings().one()
        assert deal["title"] == "ছাতা কত দাম"  # the parked suggestion, unedited
        assert deal["status"] == "open" and deal["position"] == 1
        assert deal["pipeline_id"] == uuid.UUID(PIPE_A)
        assert deal["contact_id"] == uuid.UUID(CONTACT_A)
        assert deal["owner_id"] == uuid.UUID(USER_A)  # the contact's owner
        assert deal["created_by"] == uuid.UUID(USER_A)
        assert conn.execute(
            text("SELECT status FROM lead_inbox WHERE id = :e"), {"e": uuid.UUID(ENTRY_A1)}
        ).scalar() == "done"
    # second triage of a handled entry conflicts
    again = client.post(f"/api/v1/inbox/{ENTRY_A1}/convert", json={})
    assert again.status_code == 409 and again.json()["error"]["code"] == "ERR_CONFLICT"


def test_convert_uses_editable_name(inbox_env, _reset_overrides):  # noqa: F811
    admin, _app = inbox_env
    resp = _client_for(TENANT_A, USER_A, "owner").post(
        f"/api/v1/inbox/{ENTRY_A2}/convert", json={"name": "Corrected নাম"}
    )
    assert resp.status_code == 200
    with admin.begin() as conn:
        assert conn.execute(
            text("SELECT title FROM deals WHERE contact_id = :c"), {"c": uuid.UUID(CONTACT_A)}
        ).scalar() == "Corrected নাম"


def test_convert_without_pipeline_is_400(inbox_env, _reset_overrides):  # noqa: F811
    resp = _client_for(TENANT_C, USER_B, "owner").post(f"/api/v1/inbox/{ENTRY_C1}/convert", json={})
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "ERR_NO_PIPELINE"
    with inbox_env[0].begin() as conn:
        assert conn.execute(
            text("SELECT status FROM lead_inbox WHERE id = :e"), {"e": uuid.UUID(ENTRY_C1)}
        ).scalar() == "new"  # untouched on failure


def test_dismiss_and_resolve_transitions(inbox_env, _reset_overrides):  # noqa: F811
    admin, _app = inbox_env
    client = _client_for(TENANT_A, USER_A, "admin")
    gone = client.post(f"/api/v1/inbox/{ENTRY_A_GONE}/dismiss")
    assert gone.status_code == 409  # already dismissed at seed → conflict
    resolved = client.post(f"/api/v1/inbox/{ENTRY_A3}/resolve")
    assert resolved.status_code == 200 and resolved.json()["data"]["status"] == "done"
    dismissed = _client_for(TENANT_B, USER_B, "owner").post(f"/api/v1/inbox/{ENTRY_B1}/dismiss")
    assert dismissed.status_code == 200 and dismissed.json()["data"]["status"] == "dismissed"
    with admin.begin() as conn:
        assert conn.execute(
            text("SELECT status FROM lead_inbox WHERE id = :e"), {"e": uuid.UUID(ENTRY_A3)}
        ).scalar() == "done"
        assert conn.execute(
            text("SELECT count(*) FROM deals WHERE contact_id = :c"), {"c": uuid.UUID(CONTACT_A)}
        ).scalar() == 0  # resolve is triage only — no deal side effect


def test_send_reply_via_stub_provider(inbox_env, _reset_overrides, monkeypatch):  # noqa: F811
    from app.services import whatsapp_service

    sent: list[tuple[str, str, str]] = []

    class _Stub:
        def send_text(self, phone_number_id: str, to: str, body: str) -> str:
            sent.append((phone_number_id, to, body))
            return "wamid.test-reply-1"

    monkeypatch.setattr(whatsapp_service, "get_meta_client", lambda: _Stub())
    admin, _app = inbox_env
    resp = _client_for(TENANT_A, USER_A, "member").post(
        "/api/v1/messages/send", json={"contact_id": CONTACT_A, "body": "১২০০ টাকা"}
    )
    assert resp.status_code == 200
    assert resp.json()["data"]["direction"] == "out"
    with admin.begin() as conn:
        row = conn.execute(
            text(
                "SELECT direction, body, status, wa_message_id FROM messages "
                "WHERE wa_message_id = 'wamid.test-reply-1'"
            )
        ).mappings().one()
        assert row["direction"] == "out" and row["status"] == "sent"
        assert row["body"] == "১২০০ টাকা"
    assert sent and sent[0][2] == "১২০০ টাকা"


def test_send_reply_other_tenants_contact_is_404(inbox_env, _reset_overrides, monkeypatch):  # noqa: F811
    from app.services import whatsapp_service

    monkeypatch.setattr(whatsapp_service, "get_meta_client", lambda: None)
    resp = _client_for(TENANT_A, USER_A, "owner").post(
        "/api/v1/messages/send", json={"contact_id": CONTACT_B, "body": "leak?"}
    )
    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "ERR_NOT_FOUND"
