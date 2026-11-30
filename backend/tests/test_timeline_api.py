"""Wave A2: contact 360 timeline (FR-207, 05_Schema §3 "Service-level UNION …
ordered by event time, paginated by cursor").

Local: router contract over fakes (permission matrix, envelope, passthrough).
CI (R-P06): mixed-type ordering, keyset cursor stability incl. mid-pagination
insert, tenant leak → 404, and the P2.10-style query-count pin (UNION, no N+1).
"""

import asyncio
import os
import uuid

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import event, text

from app.core.responses import ApiError, install_exception_handlers
from app.core.tenant import TenantClaims, get_claims, tenant_guc_sql, tenant_session
from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

TENANT_A = "71111111-1111-4111-8111-111111111111"
TENANT_B = "71111111-1111-4111-8111-222222222222"
USER_A = "73333333-3333-4333-8333-333333333331"
USER_B = "73333333-3333-4333-8333-333333333332"
CHANNEL_A = "74444444-4444-4444-8444-444444444444"
CONTACT_A = "75555555-5555-4555-8555-555555555555"
CONTACT_B = "75555555-5555-4555-8555-555555555556"
PNID = "pnid-timeline"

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

T0 = "2026-11-20 10:00:00+00"  # seeded event times, oldest → newest
TIMES = [f"2026-11-2{d} 10:0{i}:00+00" for d, i in ((0, 0), (1, 0), (2, 0), (3, 0), (4, 0), (5, 0))]


# ---------------------------------------------------------------------------
# Router contract (fakes)
# ---------------------------------------------------------------------------


def _app_for(role: str) -> FastAPI:
    from app.api.v1.contacts import router

    app = FastAPI()
    install_exception_handlers(app)
    app.include_router(router, prefix="/api/v1")

    async def fake_session():
        yield object()  # service faked; session never touched

    app.dependency_overrides[get_claims] = lambda: TenantClaims(
        sub=uuid.UUID(USER_A), tid=uuid.UUID(TENANT_A), role=role
    )
    app.dependency_overrides[tenant_session] = fake_session
    return app


@pytest.mark.parametrize("role", ["owner", "admin", "member", "viewer"])
def test_timeline_all_roles_can_read(monkeypatch, role):
    from app.services import timeline_service

    async def fake_timeline(session, tid, contact_id, *, limit=25, cursor=None):
        return {"items": [], "next_cursor": None}

    monkeypatch.setattr(timeline_service, "contact_timeline", fake_timeline)
    resp = TestClient(_app_for(role)).get(
        f"/api/v1/contacts/{CONTACT_A}/timeline", params={"limit": 10, "cursor": "abc"}
    )
    assert resp.status_code == 200
    assert resp.json() == {"ok": True, "data": {"items": [], "next_cursor": None}}


def test_timeline_unknown_role_forbidden():
    # no fake installed: the gate fires before any DB work
    resp = TestClient(_app_for("ghost")).get(f"/api/v1/contacts/{CONTACT_A}/timeline")
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "ERR_FORBIDDEN"


def test_timeline_forwards_limit_and_cursor(monkeypatch):
    from app.services import timeline_service

    seen: dict = {}

    async def fake_timeline(session, tid, contact_id, *, limit=25, cursor=None):
        seen["tid"], seen["cid"], seen["limit"], seen["cursor"] = tid, contact_id, limit, cursor
        return {"items": [], "next_cursor": None}

    monkeypatch.setattr(timeline_service, "contact_timeline", fake_timeline)
    TestClient(_app_for("member")).get(
        f"/api/v1/contacts/{CONTACT_A}/timeline", params={"limit": 7, "cursor": "tok"}
    )
    assert seen["tid"] == uuid.UUID(TENANT_A)  # tenant from JWT, never client input
    assert seen["cid"] == uuid.UUID(CONTACT_A)
    assert (seen["limit"], seen["cursor"]) == (7, "tok")


def test_timeline_bad_cursor_is_enveloped(monkeypatch):
    from app.services import timeline_service

    async def fake_timeline(*a, **k):
        raise ApiError("ERR_INVALID_CURSOR", "invalid cursor", 400)

    monkeypatch.setattr(timeline_service, "contact_timeline", fake_timeline)
    resp = TestClient(_app_for("viewer")).get(
        f"/api/v1/contacts/{CONTACT_A}/timeline", params={"cursor": "junk"}
    )
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "ERR_INVALID_CURSOR"


# ---------------------------------------------------------------------------
# DB round-trips (R-P06: skipped locally, CI-blocking on pg)
# ---------------------------------------------------------------------------


@pytest.fixture()
def timeline_env(migrated_db, pg_engines):  # noqa: F811
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    from app.core.config import get_settings
    from app.db.session import reset_engines

    get_settings.cache_clear()
    reset_engines()
    admin, _app = pg_engines
    _wipe(admin)
    with admin.begin() as conn:
        conn.execute(
            text("INSERT INTO workspaces (id, name) VALUES (:a, 'A'), (:b, 'B')"),
            {"a": TENANT_A, "b": TENANT_B},
        )
        conn.execute(
            text("INSERT INTO users (id, phone) VALUES (:ua, :p1), (:ub, :p2)"),
            {"ua": USER_A, "p1": "+8801700011001", "ub": USER_B, "p2": "+8801700011002"},
        )
        conn.execute(
            text(
                "INSERT INTO user_memberships (tenant_id, user_id, role) VALUES "
                "(:a, :ua, 'owner'), (:b, :ub, 'owner')"
            ),
            {"a": TENANT_A, "ua": USER_A, "b": TENANT_B, "ub": USER_B},
        )
        conn.execute(
            text(
                "INSERT INTO channel_accounts (id, tenant_id, provider, external_id, "
                "status, connected_by) VALUES (:c, :a, 'whatsapp', :pn, 'connected', :ua)"
            ),
            {"c": CHANNEL_A, "a": TENANT_A, "pn": PNID, "ua": USER_A},
        )
        conn.execute(
            text(
                "INSERT INTO contacts (id, tenant_id, name, primary_phone, owner_id, "
                "created_by, created_at) VALUES "
                "(:cid, :a, 'Timeline Contact', '+8801700011020', :ua, :ua, :t0), "
                "(:cid_b, :b, 'B Contact', '+8801700011021', :ub, :ub, :t0)"
            ),
            {
                "cid": CONTACT_A,
                "cid_b": CONTACT_B,
                "a": TENANT_A,
                "ua": USER_A,
                "t0": T0,
                "b": TENANT_B,
                "ub": USER_B,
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


def _seed_event(
    engines, kind: str, *, when: str, contact: str = CONTACT_A, tenant: str = TENANT_A
) -> str:
    """One timeline event of the given kind at a forced time; returns its id."""
    admin, _app = engines
    eid = str(uuid.uuid4())
    owner = USER_A if tenant == TENANT_A else USER_B
    with admin.begin() as conn:
        if kind == "activity":
            conn.execute(
                text(
                    "INSERT INTO activities (id, tenant_id, type, subject, assignee_id, "
                    "contact_id, created_by, created_at) VALUES "
                    "(:e, :t, 'call', 'Called', :u, :c, :u, :ts)"
                ),
                {"e": eid, "t": tenant, "u": owner, "c": contact, "ts": when},
            )
        elif kind == "message":
            conn.execute(
                text(
                    "INSERT INTO messages (id, tenant_id, channel_account_id, contact_id, "
                    "direction, body, status, sent_at, created_at) VALUES "
                    "(:e, :t, :ch, :c, 'in', 'আমি অর্ডার করতে চাই', "
                    "'received', :ts, :ts)"
                ),
                {"e": eid, "t": tenant, "ch": CHANNEL_A, "c": contact, "ts": when},
            )
        elif kind == "payment":
            acc = str(uuid.uuid4())
            conn.execute(
                text(
                    "INSERT INTO dues_accounts (id, tenant_id, contact_id, title, total, "
                    "status, created_by, created_at) VALUES "
                    "(:a, :t, :c, 'Khata', 1000.00, 'open', :u, :ts)"
                ),
                {"a": acc, "t": tenant, "c": contact, "u": owner, "ts": when},
            )
            conn.execute(
                text(
                    "INSERT INTO payments (id, tenant_id, dues_account_id, amount, method, "
                    "entered_by, created_at) VALUES (:e, :t, :a, 250.00, 'cash', :u, :ts)"
                ),
                {"e": eid, "t": tenant, "a": acc, "u": owner, "ts": when},
            )
        elif kind == "deal":
            pipe, stage = str(uuid.uuid4()), str(uuid.uuid4())
            conn.execute(
                text(
                    "INSERT INTO pipelines (id, tenant_id, name, position, created_at) "
                    "VALUES (:p, :t, 'Seed', 0, :ts)"
                ),
                {"p": pipe, "t": tenant, "ts": when},
            )
            conn.execute(
                text(
                    "INSERT INTO stages (id, tenant_id, pipeline_id, name, position) "
                    "VALUES (:s, :t, :p, 'Stage 1', 1)"
                ),
                {"s": stage, "t": tenant, "p": pipe},
            )
            conn.execute(
                text(
                    "INSERT INTO deals (id, tenant_id, title, value, pipeline_id, stage_id, "
                    "status, owner_id, contact_id, created_by, created_at) VALUES "
                    "(:e, :t, 'Seed Deal', 500.00, :p, :s, 'open', :u, :c, :u, :ts)"
                ),
                {
                    "e": eid, "t": tenant, "p": pipe, "s": stage,
                    "u": owner, "c": contact, "ts": when,
                },
            )
        else:
            raise AssertionError(f"unknown kind {kind}")
    return eid


def _timeline(engines, tid: str, contact: str, **params):
    """Run the real service in one tenant-GUC transaction (the app contract)."""
    _admin, app_engine = engines
    from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

    from app.services import timeline_service

    engine = create_async_engine(app_engine.url.render_as_string(hide_password=False))
    maker = async_sessionmaker(engine, expire_on_commit=False)

    async def run():
        async with maker() as session:
            async with session.begin():
                await session.execute(text(tenant_guc_sql(uuid.UUID(tid))))
                return await timeline_service.contact_timeline(
                    session, uuid.UUID(tid), uuid.UUID(contact), **params
                )

    try:
        return asyncio.run(run())
    finally:
        asyncio.run(engine.dispose())


def test_timeline_ordering_across_mixed_types(timeline_env):  # noqa: F811
    ids = {
        kind: _seed_event(timeline_env, kind, when=ts)
        for kind, ts in zip(("deal", "activity", "payment", "message"), TIMES[:4])
    }
    out = _timeline(timeline_env, TENANT_A, CONTACT_A)
    assert out["next_cursor"] is None
    got = [(i["type"], i["id"]) for i in out["items"]]
    assert got == [
        ("message", ids["message"]),
        ("payment", ids["payment"]),
        ("activity", ids["activity"]),
        ("deal", ids["deal"]),
    ]  # newest first across types (05_Schema §3)
    by_type = {i["type"]: i for i in out["items"]}
    assert by_type["payment"]["amount"] == "250.00"  # money leaves as text, never float
    assert isinstance(by_type["payment"]["amount"], str)
    assert by_type["deal"]["value"] == "500.00"
    assert by_type["message"]["body"] == "আমি অর্ডার করতে চাই"
    assert by_type["activity"]["subject"] == "Called"


def test_timeline_cursor_walk_no_dupes_no_skips(timeline_env):  # noqa: F811
    seeded = [_seed_event(timeline_env, "activity", when=ts) for ts in TIMES[:6]]
    seen: list[str] = []
    cursor = None
    for _ in range(5):  # 6 items, limit 2 → 3 pages; 5 loops can't loop forever
        page = _timeline(timeline_env, TENANT_A, CONTACT_A, limit=2, cursor=cursor)
        seen.extend(i["id"] for i in page["items"])
        if page["next_cursor"] is None:
            break
        cursor = page["next_cursor"]
    assert len(seen) == len(set(seen)) == 6  # keyset continuation, no dupes/skips
    assert set(seen) == set(seeded)


def test_timeline_cursor_stable_with_mid_pagination_insert(timeline_env):  # noqa: F811
    _seed_event(timeline_env, "activity", when=TIMES[3])  # t3
    _seed_event(timeline_env, "activity", when=TIMES[2])  # t2
    page1 = _timeline(timeline_env, TENANT_A, CONTACT_A, limit=2)
    assert len(page1["items"]) == 2 and page1["next_cursor"]
    # insert between the page-1 tail and the not-yet-fetched rows
    inserted = _seed_event(timeline_env, "activity", when="2026-11-21 12:00:00+00")
    items = list(page1["items"])
    cursor = page1["next_cursor"]
    while cursor:
        page = _timeline(timeline_env, TENANT_A, CONTACT_A, limit=2, cursor=cursor)
        items.extend(page["items"])
        cursor = page["next_cursor"]
    ids = [i["id"] for i in items]
    assert len(ids) == len(set(ids)) == 3  # 2 seeded + 1 inserted, no dupes
    assert ids[0] != inserted and ids[-1] == inserted  # inserted lands on its own page
    stamps = [i["event_at"] for i in items]
    assert stamps == sorted(stamps, reverse=True)  # strictly descending, no re-shuffle


def test_timeline_tenant_leak_is_404(timeline_env):  # noqa: F811
    _seed_event(timeline_env, "activity", when=TIMES[0])
    with pytest.raises(ApiError) as excinfo:
        _timeline(timeline_env, TENANT_B, CONTACT_A)
    assert excinfo.value.code == "ERR_NOT_FOUND" and excinfo.value.status == 404
    # and tenant B's own contact is simply empty, not an error
    b_out = _timeline(timeline_env, TENANT_B, CONTACT_B)
    assert b_out["items"] == [] and b_out["next_cursor"] is None


def test_timeline_soft_deleted_dues_and_contact_hidden(timeline_env):  # noqa: F811
    _seed_event(timeline_env, "payment", when=TIMES[0])
    _seed_event(timeline_env, "activity", when=TIMES[1])
    admin, _app = timeline_env
    with admin.begin() as conn:
        conn.execute(
            text("UPDATE dues_accounts SET deleted_at = now() WHERE contact_id = :c"),
            {"c": CONTACT_A},
        )
    out = _timeline(timeline_env, TENANT_A, CONTACT_A)
    assert [i["type"] for i in out["items"]] == ["activity"]  # deleted khata's payment gone
    with admin.begin() as conn:
        conn.execute(
            text("UPDATE contacts SET deleted_at = now() WHERE id = :c"), {"c": CONTACT_A}
        )
    with pytest.raises(ApiError) as excinfo:
        _timeline(timeline_env, TENANT_A, CONTACT_A)
    assert excinfo.value.status == 404


def test_timeline_query_count_is_two(timeline_env):  # noqa: F811
    """P2.10 precedent: contact check + one UNION ALL — no per-type, no N+1."""
    _seed_event(timeline_env, "payment", when=TIMES[0])
    _seed_event(timeline_env, "activity", when=TIMES[1])
    _admin, app_engine = timeline_env
    from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

    from app.services import timeline_service

    statements: list[str] = []

    def _count(_conn, _cursor, statement, _params, _ctx, _many) -> None:
        statements.append(statement)

    engine = create_async_engine(app_engine.url.render_as_string(hide_password=False))
    event.listen(engine.sync_engine, "before_cursor_execute", _count)

    async def scenario() -> int:
        async with AsyncSession(engine) as session:
            async with session.begin():
                await session.execute(text(tenant_guc_sql(uuid.UUID(TENANT_A))))
                statements.clear()
                await timeline_service.contact_timeline(
                    session, uuid.UUID(TENANT_A), uuid.UUID(CONTACT_A)
                )
                return len(statements)

    try:
        assert asyncio.run(scenario()) == 2
    finally:
        event.remove(engine.sync_engine, "before_cursor_execute", _count)
        asyncio.run(engine.dispose())
