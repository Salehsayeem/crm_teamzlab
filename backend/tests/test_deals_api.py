"""P2.7/P2.8 API contract — role gates, envelope, money boundaries.

Local tests use fakes (no DB). DB round-trips, the duplicate-move idempotency
proof and the deals tenant-leak test run against real pg16 in CI (R-P06).
"""

import importlib
import os
import uuid
from contextlib import asynccontextmanager
from decimal import Decimal
from typing import Any, AsyncIterator

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.core.responses import ApiError, install_exception_handlers
from app.core.tenant import TenantClaims, get_claims, tenant_session

TID = uuid.uuid4()
SUB = uuid.uuid4()
PID = uuid.uuid4()

# --- local contract tests (fakes; DB in CI) -----------------------------------


async def _fake_session_dep() -> AsyncIterator[object]:
    yield object()


def _app_for(role: str) -> FastAPI:
    from app.api.v1.pipelines import deals_router, pipelines_router

    app = FastAPI()
    install_exception_handlers(app)
    app.include_router(pipelines_router, prefix="/api/v1")
    app.include_router(deals_router, prefix="/api/v1")
    claims = TenantClaims(sub=SUB, tid=TID, role=role)
    app.dependency_overrides[get_claims] = lambda: claims
    app.dependency_overrides[tenant_session] = _fake_session_dep
    return app


def _capture(fake: Any, store: list[dict[str, Any]]) -> Any:
    async def wrapper(*args: Any, **kw: Any) -> Any:
        store.append({"args": args, "kw": kw})
        return {"id": str(PID)}

    return wrapper


@pytest.fixture()
def calls(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    return []


def _patch_service(monkeypatch: pytest.MonkeyPatch, name: str, fake: Any) -> None:
    from app.services import deals_service

    monkeypatch.setattr(deals_service, name, fake)


def test_pipeline_create_is_owner_admin_only(calls, monkeypatch):
    _patch_service(monkeypatch, "create_pipeline", _capture(None, calls))
    client = TestClient(_app_for("member"))
    body = {"name": "P", "stages": [{"name": "A"}, {"name": "B"}, {"name": "C"}]}
    resp = client.post("/api/v1/pipelines", json=body)
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "ERR_FORBIDDEN"
    assert calls == []


def test_admin_creates_pipeline_envelope_and_tenant(calls, monkeypatch):
    _patch_service(monkeypatch, "create_pipeline", _capture(None, calls))
    client = TestClient(_app_for("admin"))
    body = {"name": "P", "stages": [{"name": "A"}, {"name": "B"}, {"name": "C"}]}
    resp = client.post("/api/v1/pipelines", json=body)
    assert resp.status_code == 200
    assert resp.json() == {"ok": True, "data": {"id": str(PID)}}
    assert calls[0]["args"][1] == TID  # tenant from JWT, never client input


def test_viewer_cannot_reorder(monkeypatch):
    _patch_service(monkeypatch, "reorder_stages", _capture(None, []))
    client = TestClient(_app_for("viewer"))
    resp = client.patch(f"/api/v1/pipelines/{PID}/stages/reorder", json={"stage_ids": [str(PID)]})
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "ERR_FORBIDDEN"


def test_owner_creates_deal_envelope(calls, monkeypatch):
    _patch_service(monkeypatch, "create_deal", _capture(None, calls))
    client = TestClient(_app_for("owner"))
    resp = client.post(
        "/api/v1/deals",
        json={"title": "D", "value": "1500.75", "pipeline_id": str(PID), "stage_id": str(PID)},
    )
    assert resp.status_code == 200
    assert resp.json() == {"ok": True, "data": {"id": str(PID)}}
    body = calls[0]["args"][4]
    assert body.value == Decimal("1500.75")  # pydantic Decimal, no float in between


def test_viewer_cannot_create_deal(monkeypatch):
    _patch_service(monkeypatch, "create_deal", _capture(None, []))
    client = TestClient(_app_for("viewer"))
    resp = client.post(
        "/api/v1/deals",
        json={"title": "D", "pipeline_id": str(PID), "stage_id": str(PID)},
    )
    assert resp.status_code == 403


def test_viewer_can_list_deals(monkeypatch):
    async def fake_list(*args: Any, **kw: Any) -> dict[str, Any]:
        return {"items": [], "next_cursor": None}

    _patch_service(monkeypatch, "list_deals", fake_list)
    client = TestClient(_app_for("viewer"))
    resp = client.get("/api/v1/deals")
    assert resp.status_code == 200
    assert resp.json() == {"ok": True, "data": {"items": [], "next_cursor": None}}


def test_member_list_passes_role_and_sub(calls, monkeypatch):
    async def fake_list(session, tid, role, sub, **kw):  # type: ignore[no-untyped-def]
        calls.append({"role": role, "sub": sub})
        return {"items": [], "next_cursor": None}

    _patch_service(monkeypatch, "list_deals", fake_list)
    client = TestClient(_app_for("member"))
    resp = client.get("/api/v1/deals")
    assert resp.status_code == 200
    assert calls[0]["role"] == "member"
    assert calls[0]["sub"] == SUB


@pytest.mark.parametrize(
    "payload",
    [
        {"value": "-1"},
        {"value": "0.005"},
        {"value": "100000000000000.0"},
        {"status": "bogus"},
        {"value": "abc"},
    ],
)
def test_deal_patch_money_and_status_boundaries_422(payload, monkeypatch):
    _patch_service(monkeypatch, "update_deal", _capture(None, []))
    client = TestClient(_app_for("owner"))
    resp = client.patch(f"/api/v1/deals/{PID}", json=payload)
    assert resp.status_code == 422
    assert resp.json() == {
        "ok": False,
        "error": {"code": "ERR_VALIDATION", "message": "invalid request"},
    }


def test_deal_patch_accepts_exact_money(monkeypatch):
    captured: list[Any] = []

    async def fake_update(session, tid, role, sub, deal_id, patch):  # type: ignore[no-untyped-def]
        captured.append(patch)
        return {"id": str(deal_id)}

    _patch_service(monkeypatch, "update_deal", fake_update)
    client = TestClient(_app_for("owner"))
    resp = client.patch(f"/api/v1/deals/{PID}", json={"value": "999999999999.99"})
    assert resp.status_code == 200
    assert captured[0].value == Decimal("999999999999.99")


def test_lost_reason_error_maps_through_envelope(monkeypatch):
    async def fake_update(*args: Any, **kw: Any) -> Any:
        raise ApiError("ERR_LOST_REASON_REQUIRED", "reason required", 400)

    _patch_service(monkeypatch, "update_deal", fake_update)
    client = TestClient(_app_for("owner"))
    resp = client.patch(f"/api/v1/deals/{PID}", json={"status": "lost"})
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "ERR_LOST_REASON_REQUIRED"


def test_delete_deal_is_deals_write_gated(calls, monkeypatch):
    _patch_service(monkeypatch, "delete_deal", _capture(None, calls))
    client = TestClient(_app_for("member"))
    resp = client.delete(f"/api/v1/deals/{PID}")
    assert resp.status_code == 200
    assert resp.json() == {"ok": True, "data": {"id": str(PID)}}


# --- CI-bound: real pg16 (skipped locally per R-P06) ---------------------------

from tests.db_fixture import migrated_db, pg_engines  # noqa: E402,F401

TENANT_A = "11111111-1111-4111-8111-111111111111"
TENANT_B = "22222222-2222-4222-8222-222222222222"
USER = "33333333-3333-4333-8333-333333333333"
STAGE1 = "44444444-4444-4444-8444-444444444441"
STAGE2 = "44444444-4444-4444-8444-444444444442"
PIPELINE_A = "55555555-5555-5555-8555-555555555551"
PIPELINE_B = "55555555-5555-5555-8555-555555555552"
DEAL_A = "66666666-6666-6666-8666-666666666661"
DEAL_B = "66666666-6666-6666-8666-666666666662"


@pytest.fixture()
def seeded_ids(migrated_db, pg_engines):  # noqa: F811
    admin, _app = pg_engines
    from sqlalchemy import text

    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO workspaces (id, name) VALUES (:a, 'A'), (:b, 'B') "
                "ON CONFLICT (id) DO NOTHING"
            ),
            {"a": TENANT_A, "b": TENANT_B},
        )
        conn.execute(
            text("INSERT INTO users (id, phone) VALUES (:u, :p) ON CONFLICT (id) DO NOTHING"),
            {"u": USER, "p": "+8801700000000"},
        )
        conn.execute(
            text(
                "INSERT INTO user_memberships (tenant_id, user_id, role) VALUES "
                "(:a, :u, 'owner'), (:b, :u, 'owner') ON CONFLICT DO NOTHING"
            ),
            {"a": TENANT_A, "b": TENANT_B, "u": USER},
        )
        for pid, tid in ((PIPELINE_A, TENANT_A), (PIPELINE_B, TENANT_B)):
            conn.execute(
                text(
                    "INSERT INTO pipelines (id, tenant_id, name, position) "
                    "VALUES (:p, :t, 'P', 0)"
                ),
                {"p": pid, "t": tid},
            )
            for sid, pos in ((STAGE1, 1), (STAGE2, 2)):
                conn.execute(
                    text(
                        "INSERT INTO stages (id, tenant_id, pipeline_id, name, "
                        "position, probability) VALUES (:s, :t, :p, :n, :pos, 50)"
                    ),
                    {"s": sid if tid == TENANT_A else uuid.uuid4(), "t": tid, "p": pid,
                     "n": f"S{pos}", "pos": pos},
                )
        for did, tid, stage in (
            (DEAL_A, TENANT_A, STAGE1),
            (DEAL_B, TENANT_B, None),
        ):
            if stage is None:  # tenant B: use its own stage 1
                stage = conn.execute(
                    text(
                        "SELECT id FROM stages WHERE tenant_id = :t AND position = 1"
                    ),
                    {"t": tid},
                ).scalar()
            conn.execute(
                text(
                    "INSERT INTO deals (id, tenant_id, title, value, pipeline_id, stage_id, "
                    "status, owner_id, created_by) VALUES "
                    "(:d, :t, 'Deal', 500.00, :p, :s, 'open', :u, :u)"
                ),
                {"d": did, "t": tid, "p": PIPELINE_A if tid == TENANT_A else PIPELINE_B,
                 "s": stage, "u": USER},
            )
    yield {"deal_a": DEAL_A, "deal_b": DEAL_B, "stage1": STAGE1, "stage2": STAGE2}
    with admin.begin() as conn:
        conn.execute(text("DELETE FROM deals"))
        conn.execute(text("DELETE FROM stages"))
        conn.execute(text("DELETE FROM pipelines"))
        conn.execute(text("DELETE FROM user_memberships"))
        conn.execute(text("DELETE FROM users"))
        conn.execute(
            text("DELETE FROM workspaces WHERE id IN (:a, :b)"),
            {"a": TENANT_A, "b": TENANT_B},
        )


@asynccontextmanager
async def _scoped_session(url: str, tid: str) -> AsyncIterator[Any]:
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

    from app.core.tenant import tenant_guc_sql

    engine = create_async_engine(url)
    conn = await engine.connect()
    try:
        txn = await conn.begin()
        await conn.execute(text(tenant_guc_sql(tid)))
        session = AsyncSession(conn, join_transaction_mode="create_savepoint")
        try:
            yield session
        finally:
            await session.close()
            await txn.rollback()
    finally:
        await conn.close()
        await engine.dispose()


def _app_url(engines):  # type: ignore[no-untyped-def]
    _admin, app = engines
    return app.url.render_as_string(hide_password=False)


def test_duplicate_move_idempotent_roundtrip(seeded_ids, pg_engines, monkeypatch):  # noqa: F811
    """The P2.8 mandate: duplicate stage move is idempotent; won fires the hook once."""
    from app.services import deals_service
    from app.services.deals_service import DealPatch, update_deal

    fired: list[dict[str, Any]] = []

    async def spy(payload: dict[str, Any]) -> None:
        fired.append(payload)

    monkeypatch.setattr(deals_service, "on_deal_won", spy)
    url = _app_url(pg_engines)

    async def flow() -> None:
        async with _scoped_session(url, TENANT_A) as session:
            deal_id = seeded_ids["deal_a"]
            stage1 = seeded_ids["stage1"]
            r1 = await update_deal(
                session, TENANT_A, "owner", USER, deal_id, DealPatch(stage_id=stage1)
            )
            assert r1["stage_id"] == stage1
            assert fired == []
            r2 = await update_deal(
                session, TENANT_A, "owner", USER, deal_id, DealPatch(status="won")
            )
            assert r2["status"] == "won" and r2["closed_at"] is not None
            closed = r2["closed_at"]
            assert len(fired) == 1
            r3 = await update_deal(
                session, TENANT_A, "owner", USER, deal_id, DealPatch(status="won")
            )
            assert r3["closed_at"] == closed
            assert len(fired) == 1
            r4 = await update_deal(
                session, TENANT_A, "owner", USER, deal_id, DealPatch(stage_id=stage1)
            )
            assert r4["closed_at"] == closed  # duplicate move on won = no-op
            assert len(fired) == 1

    import asyncio

    asyncio.run(flow())


def test_db_check_rejects_lost_without_reason(seeded_ids, pg_engines):  # noqa: F811
    from sqlalchemy import text
    from sqlalchemy.exc import IntegrityError

    url = _app_url(pg_engines)

    async def flow() -> None:
        async with _scoped_session(url, TENANT_A) as session:
            await session.execute(
                text("UPDATE deals SET status = 'lost' WHERE id = :d"),
                {"d": seeded_ids["deal_a"]},
            )

    import asyncio

    with pytest.raises(IntegrityError):
        asyncio.run(flow())


def test_partial_index_exists_in_db(migrated_db, pg_engines):  # noqa: F811
    _admin, _app = pg_engines
    from sqlalchemy import text

    with _admin.connect() as conn:
        idx = conn.execute(
            text(
                "SELECT indexdef FROM pg_indexes "
                "WHERE indexname = 'ix_deals_tenant_pipeline_stage_open'"
            )
        ).scalar()
    assert idx is not None
    # partial: WHERE status = 'open' (rendering may cast ::text)
    assert idx is not None and "open" in idx.lower() and "where" in idx.lower()


@pytest.fixture()
def api_client(migrated_db, pg_engines, seeded_ids):  # noqa: F811
    _admin, app_engine = pg_engines
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    import app.api.v1.pipelines as api_mod
    import app.core.tenant as tenant_mod
    import app.db.session as session_mod

    importlib.reload(session_mod)
    importlib.reload(tenant_mod)
    importlib.reload(api_mod)

    def fake_claims() -> TenantClaims:
        return TenantClaims(sub=uuid.UUID(USER), tid=uuid.UUID(TENANT_A), role="owner")

    app = FastAPI()
    install_exception_handlers(app)
    app.include_router(api_mod.pipelines_router, prefix="/api/v1")
    app.include_router(api_mod.deals_router, prefix="/api/v1")
    app.dependency_overrides[tenant_mod.get_claims] = fake_claims

    with TestClient(app) as client:
        yield client

    app.dependency_overrides.clear()
    os.environ.pop("APP_DATABASE_URL", None)
    importlib.reload(session_mod)
    importlib.reload(tenant_mod)
    importlib.reload(api_mod)


def test_tenant_leak_cross_tenant_deal_is_404(api_client):  # noqa: F811
    resp = api_client.get(f"/api/v1/deals/{DEAL_B}")
    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "ERR_NOT_FOUND"


def test_tenant_leak_own_deal_is_200(api_client):  # noqa: F811
    resp = api_client.get(f"/api/v1/deals/{DEAL_A}")
    assert resp.status_code == 200
    assert resp.json()["data"]["id"] == DEAL_A


def test_create_deal_rejects_unknown_contact(seeded_ids, pg_engines):  # noqa: F811
    """Review Critical 1 fix: contact_id is validated for tenancy + existence."""
    from app.core.responses import ApiError
    from app.services import deals_service
    from app.services.deals_service import DealCreateIn

    async def flow() -> None:
        async with _scoped_session(_app_url(pg_engines), TENANT_A) as session:
            body = DealCreateIn(
                title="X",
                value=Decimal("100.00"),
                pipeline_id=uuid.UUID(PIPELINE_A),
                stage_id=uuid.UUID(STAGE1),
                contact_id=uuid.uuid4(),  # unknown contact
            )
            with pytest.raises(ApiError) as excinfo:
                await deals_service.create_deal(
                    session, uuid.UUID(TENANT_A), uuid.UUID(USER), "owner", body
                )
            assert excinfo.value.code == "ERR_NOT_FOUND"

    import asyncio

    asyncio.run(flow())


def test_deals_list_cursor_walk_with_mid_pagination_insert(api_client):  # noqa: F811
    """Wave A2: GET /deals gained the contacts keyset cursor (board P3.9).
    Keyset continuation: every page boundary stays stable even when a new deal
    lands mid-walk — originals appear exactly once, the late insert belongs to
    a fresh page 1 and is never duplicated into walked pages."""
    created: set[str] = {DEAL_A}
    for i in range(3):
        resp = api_client.post(
            "/api/v1/deals",
            json={
                "title": f"Cursor {i}",
                "value": "100.00",
                "pipeline_id": PIPELINE_A,
                "stage_id": STAGE1,
            },
        )
        assert resp.status_code == 200
        created.add(resp.json()["data"]["id"])

    page1 = api_client.get("/api/v1/deals", params={"limit": 2}).json()["data"]
    assert len(page1["items"]) == 2 and page1["next_cursor"]
    resp = api_client.post(
        "/api/v1/deals",
        json={
            "title": "Late",
            "value": "100.00",
            "pipeline_id": PIPELINE_A,
            "stage_id": STAGE1,
        },
    )
    late_id = resp.json()["data"]["id"]

    seen = [i["id"] for i in page1["items"]]
    cursor = page1["next_cursor"]
    while cursor:
        page = api_client.get(
            "/api/v1/deals", params={"limit": 2, "cursor": cursor}
        ).json()["data"]
        seen.extend(i["id"] for i in page["items"])
        cursor = page["next_cursor"]
    assert len(seen) == len(set(seen)) == 4  # no dupes, no skips
    assert set(seen) == created and late_id not in seen
