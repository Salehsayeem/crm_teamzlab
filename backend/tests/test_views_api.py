"""Wave A3: saved views — migration 0015 spec, personal-scope CRUD.

Router contract (fakes): views.manage is open to all four roles (a viewer may
save its own presets). DB (R-P06): the KEY case — user-B in the SAME tenant
must not read/patch/delete user-A's views (404, indistinguishable), plus
cross-tenant 404, validation caps, entity filter, owner CRUD round-trip.
"""

import os
import uuid
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.core.tenant import TenantClaims, get_claims
from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

TENANT_A = "31111111-1111-4111-8111-111111111111"
TENANT_B = "31111111-1111-4111-8111-222222222222"
USER_A = "31111111-3333-4333-8333-333333333331"
USER_B = "31111111-3333-4333-8333-333333333332"

QUERY = {"filters": {"tag": "vip"}, "sort": [{"field": "name", "dir": "asc"}], "columns": ["name"]}


# ---------------------------------------------------------------------------
# Migration 0015 spec + chain-head pin (test_migration_spec pattern)
# ---------------------------------------------------------------------------


def test_saved_views_migration_spec():
    src = (Path(__file__).parents[1] / "alembic" / "versions" / "0015_saved_views.py").read_text(
        encoding="utf-8"
    )
    assert 'revision: str = "0015"' in src
    assert 'down_revision: str | None = "0014"' in src
    assert 'add_tenant_policy("saved_views")' in src  # R-P18: inline policy
    assert '"saved_views"' in (Path(__file__).parents[1] / "app" / "db" / "rls.py").read_text(
        encoding="utf-8"
    )
    assert "SET NULL" in src  # audit_logs actor pattern (user_id FK)
    assert 'ondelete="CASCADE"' in src  # tenant teardown
    assert "entity_type IN ('contacts', 'deals')" in src
    assert "ix_saved_views_tenant_user_entity" in src


def test_migration_chain_has_single_head_0015():
    """0015 is the head — pins the chain so the next wave re-pins explicitly."""
    versions = Path(__file__).parents[1] / "alembic" / "versions"
    revs: dict[str, str] = {}
    all_downs: set[str] = set()
    for path in versions.glob("*.py"):
        src = path.read_text(encoding="utf-8")
        rev = down = None
        for line in src.splitlines():
            if line.startswith("revision: str"):
                rev = line.split("=")[1].strip().strip('"')
            elif line.startswith("down_revision: str"):
                down = line.split("=")[1].strip().strip('"')
        if rev is None:
            continue
        all_downs.add(down or "")
        if rev.isdigit():
            revs[rev] = down or ""
    assert revs, "no migrations found"
    children = {d for d in all_downs if d}
    heads = sorted(set(revs) - children)
    assert heads == ["0015"], f"expected single head 0015, got {heads}"


def test_saved_views_model_spec():
    from sqlalchemy import CheckConstraint

    from app.db.base import Base

    table = Base.metadata.tables["saved_views"]
    cols = {c.name for c in table.columns}
    assert cols == {
        "id",
        "tenant_id",
        "user_id",
        "name",
        "entity_type",
        "query",
        "created_at",
        "updated_at",
    }
    assert table.columns["user_id"].nullable is True  # audit_logs actor pattern
    assert table.columns["query"].nullable is False
    assert table.columns["name"].type.length == 120
    checks = [str(c.sqltext) for c in table.constraints if isinstance(c, CheckConstraint)]
    assert any("contacts" in s and "deals" in s for s in checks)


def test_saved_views_registered_in_tenant_tables():
    from app.db.rls import TENANT_TABLES

    assert "saved_views" in TENANT_TABLES


# ---------------------------------------------------------------------------
# Router contract (fakes) — permission matrix
# ---------------------------------------------------------------------------


def _app_for(role: str) -> TestClient:
    from fastapi import FastAPI

    from app.api.v1.views import router
    from app.core.responses import install_exception_handlers
    from app.core.tenant import tenant_session

    app = FastAPI()
    install_exception_handlers(app)
    app.include_router(router, prefix="/api/v1")

    async def fake_session():
        yield object()  # service faked; session never touched

    app.dependency_overrides[get_claims] = lambda: TenantClaims(
        sub=uuid.UUID(USER_A), tid=uuid.UUID(TENANT_A), role=role
    )
    app.dependency_overrides[tenant_session] = fake_session
    return TestClient(app)


def _fake(monkeypatch, name, payload=None):
    from app.services import views_service

    calls: list = []

    async def spy(*a, **kw):
        calls.append({"args": a, "kw": kw})
        return payload if payload is not None else {}

    monkeypatch.setattr(views_service, name, spy)
    return calls


@pytest.mark.parametrize("role", ["owner", "admin", "member", "viewer"])
def test_every_role_manages_its_own_views(monkeypatch, role):
    payload = [{"id": "v-1", "name": "Mine", "entity_type": "contacts", "query": {}}]
    _fake(monkeypatch, "list_views", payload)
    resp = _app_for(role).get("/api/v1/views", params={"entity": "contacts"})
    assert resp.status_code == 200
    assert resp.json() == {"ok": True, "data": payload}


@pytest.mark.parametrize(
    ("method", "path", "kwargs"),
    [
        ("post", "/api/v1/views", {"json": {"name": "n", "entity": "contacts", "query": {}}}),
        ("patch", "/api/v1/views/8b888888-8888-4888-8888-888888888888", {"json": {"name": "n"}}),
        ("delete", "/api/v1/views/8b888888-8888-4888-8888-888888888888", {}),
    ],
)
def test_every_role_writes_its_own_views(monkeypatch, method, path, kwargs):
    service_by_method = {
        "post": "create_view",
        "patch": "update_view",
        "delete": "delete_view",
    }
    _fake(monkeypatch, service_by_method[method], {})
    resp = getattr(_app_for("viewer"), method)(path, **kwargs)
    assert resp.status_code == 200


def test_list_forwards_entity_and_user(monkeypatch):
    calls = _fake(monkeypatch, "list_views", [])
    _app_for("member").get("/api/v1/views", params={"entity": "deals"})
    assert calls[0]["args"][3] == "deals"
    assert calls[0]["args"][2] == uuid.UUID(USER_A)  # personal scope: JWT sub


def test_create_forwards_payload(monkeypatch):
    calls = _fake(monkeypatch, "create_view", {"id": "v-9"})
    body = {"name": "VIP BD", "entity": "contacts", "query": QUERY}
    resp = _app_for("admin").post("/api/v1/views", json=body)
    assert resp.status_code == 200
    assert calls[0]["args"][2:] == (uuid.UUID(USER_A), "VIP BD", "contacts", QUERY)


# ---------------------------------------------------------------------------
# DB round-trips — personal scope on PG18 (R-P06)
# ---------------------------------------------------------------------------


@pytest.fixture()
def views_env(migrated_db, pg_engines):  # noqa: F811
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    from app.core.config import get_settings
    from app.db.session import reset_engines

    get_settings.cache_clear()
    reset_engines()
    admin, _app = pg_engines

    def wipe(conn) -> None:
        conn.execute(
            text("DELETE FROM saved_views WHERE tenant_id IN (:a, :b)"),
            {"a": TENANT_A, "b": TENANT_B},
        )
        conn.execute(
            text("DELETE FROM workspaces WHERE id IN (:a, :b)"), {"a": TENANT_A, "b": TENANT_B}
        )
        conn.execute(text("DELETE FROM users WHERE id IN (:ua, :ub)"), {"ua": USER_A, "ub": USER_B})

    with admin.begin() as conn:
        wipe(conn)
        conn.execute(
            text("INSERT INTO users (id, phone) VALUES (:ua, :pa), (:ub, :pb)"),
            {"ua": USER_A, "pa": "+8801700030001", "ub": USER_B, "pb": "+8801700030002"},
        )
        conn.execute(
            text("INSERT INTO workspaces (id, name) VALUES (:a, 'A'), (:b, 'B')"),
            {"a": TENANT_A, "b": TENANT_B},
        )
    yield pg_engines
    with admin.begin() as conn:
        wipe(conn)
    os.environ.pop("APP_DATABASE_URL", None)
    get_settings.cache_clear()
    reset_engines()


@pytest.fixture()
def _reset_overrides():
    yield
    from app.main import app

    app.dependency_overrides.pop(get_claims, None)


def _client_for(user: str, tid: str, role: str = "owner") -> TestClient:
    from app.main import app

    claims = TenantClaims(sub=uuid.UUID(user), tid=uuid.UUID(tid), role=role)
    app.dependency_overrides[get_claims] = lambda: claims
    return TestClient(app)


def test_db_crud_roundtrip(views_env, _reset_overrides):  # noqa: F811
    client = _client_for(USER_A, TENANT_A)
    body = {"name": "VIP BD", "entity": "contacts", "query": QUERY}
    resp = client.post("/api/v1/views", json=body)
    assert resp.status_code == 200
    view = resp.json()["data"]
    assert view["name"] == "VIP BD" and view["entity_type"] == "contacts" and view["query"] == QUERY

    listed = client.get("/api/v1/views").json()["data"]
    assert [v["id"] for v in listed] == [view["id"]]
    assert client.get("/api/v1/views", params={"entity": "deals"}).json()["data"] == []

    patched = client.patch(f"/api/v1/views/{view['id']}", json={"name": "Renamed"}).json()["data"]
    assert patched["name"] == "Renamed" and patched["query"] == QUERY

    assert client.delete(f"/api/v1/views/{view['id']}").json()["data"]["deleted"] is True
    assert client.get("/api/v1/views").json()["data"] == []


def test_db_same_tenant_other_user_isolation(views_env, _reset_overrides):  # noqa: F811
    """THE key case: user-B in the SAME tenant must not touch user-A's view."""
    vid = (
        _client_for(USER_A, TENANT_A)
        .post("/api/v1/views", json={"name": "A-only", "entity": "contacts", "query": QUERY})
        .json()["data"]["id"]
    )

    # admin: highest non-owner role — still 404 on another user's view
    peer = _client_for(USER_B, TENANT_A, role="admin")
    assert peer.get("/api/v1/views").json()["data"] == []  # cannot even see it
    assert peer.patch(f"/api/v1/views/{vid}", json={"name": "hijack"}).status_code == 404
    assert peer.delete(f"/api/v1/views/{vid}").status_code == 404
    # and user-A's view is untouched (claims re-point: one override slot)
    owner = _client_for(USER_A, TENANT_A)
    assert owner.get("/api/v1/views").json()["data"][0]["name"] == "A-only"


def test_db_cross_tenant_is_404(views_env, _reset_overrides):  # noqa: F811
    vid = (
        _client_for(USER_A, TENANT_A)
        .post("/api/v1/views", json={"name": "A", "entity": "deals", "query": {}})
        .json()["data"]["id"]
    )
    stranger = _client_for(USER_A, TENANT_B)
    assert stranger.get("/api/v1/views").json()["data"] == []
    assert stranger.patch(f"/api/v1/views/{vid}", json={"name": "x"}).status_code == 404
    assert stranger.delete(f"/api/v1/views/{vid}").status_code == 404


@pytest.mark.parametrize(
    ("body", "status", "why"),
    [
        # service-level guards (past the pydantic boundary) → 400 envelope
        ({"name": "", "entity": "contacts", "query": {}}, 400, "empty name"),
        ({"name": "n", "entity": "contacts", "query": {"big": "x" * 5000}}, 400, "query cap"),
        # boundary-rejected (pydantic Field/Literal) → enveloped 422
        ({"name": "x" * 121, "entity": "contacts", "query": {}}, 422, "name cap"),
        ({"name": "n", "entity": "activities", "query": {}}, 422, "entity CHECK"),
        ({"name": "n", "entity": "contacts", "query": "filters"}, 422, "query not object"),
    ],
)
def test_db_create_validation_caps(  # noqa: F811
    views_env, _reset_overrides, body, status, why
):
    resp = _client_for(USER_A, TENANT_A).post("/api/v1/views", json=body)
    assert resp.status_code == status, why
    assert resp.json()["error"]["code"] == "ERR_VALIDATION"


def test_db_patch_empty_body_and_unknown_view(views_env, _reset_overrides):  # noqa: F811
    client = _client_for(USER_A, TENANT_A)
    assert client.patch(f"/api/v1/views/{uuid.uuid4()}", json={"name": "x"}).status_code == 404
    vid = (
        client.post("/api/v1/views", json={"name": "n", "entity": "contacts", "query": {}})
        .json()["data"]["id"]
    )
    assert client.patch(f"/api/v1/views/{vid}", json={}).status_code == 400
    # entity is immutable — ViewPatch has no entity field, the key is ignored
    assert client.patch(f"/api/v1/views/{vid}", json={"entity": "deals"}).status_code == 400
    assert client.get("/api/v1/views").json()["data"][0]["entity_type"] == "contacts"
