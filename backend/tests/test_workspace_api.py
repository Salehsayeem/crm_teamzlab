"""Wave A1 workspace settings API contract — GET any tenant role, PATCH
owner-only (name + owner_onboarded; currency immutable). Claims overridden,
session is the real tenant_session against PG18 (R-P06)."""

import os
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.core.tenant import TenantClaims, get_claims
from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

TENANT_A = "21111111-1111-4111-8111-111111111111"
TENANT_B = "21111111-1111-4111-8111-222222222222"
USER_A = "21111111-3333-4333-8333-333333333333"
FUTURE_TRIAL = "2030-01-01 00:00:00+00"


@pytest.fixture()
def api_env(migrated_db, pg_engines):  # noqa: F811
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    from app.core.config import get_settings
    from app.db.session import reset_engines

    get_settings.cache_clear()
    reset_engines()
    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(text("DELETE FROM workspaces WHERE id IN (:a, :b)"),
                     {"a": TENANT_A, "b": TENANT_B})
        conn.execute(text("DELETE FROM users WHERE id = :u"), {"u": USER_A})
    yield pg_engines
    # self-cleaning: leave no workspace rows behind for later global wipes
    with admin.begin() as conn:
        conn.execute(text("DELETE FROM workspaces WHERE id IN (:a, :b)"),
                     {"a": TENANT_A, "b": TENANT_B})
        conn.execute(text("DELETE FROM users WHERE id = :u"), {"u": USER_A})
    os.environ.pop("APP_DATABASE_URL", None)
    get_settings.cache_clear()
    reset_engines()


@pytest.fixture()
def _reset_overrides():
    yield
    from app.main import app

    app.dependency_overrides.pop(get_claims, None)


def _client_for(tid: str, role: str = "owner") -> TestClient:
    from app.main import app

    claims = TenantClaims(sub=uuid.UUID(USER_A), tid=uuid.UUID(tid), role=role)
    app.dependency_overrides[get_claims] = lambda: claims
    return TestClient(app)


def _seed(pg_engines) -> None:  # noqa: F811
    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO users (id, phone) VALUES (:u, '+8801700020001') "
                "ON CONFLICT (id) DO NOTHING"
            ),
            {"u": USER_A},
        )
        conn.execute(
            text(
                "INSERT INTO workspaces (id, name) VALUES (:a, 'Alpha') "
                "ON CONFLICT (id) DO NOTHING"
            ),
            {"a": TENANT_A},
        )
        conn.execute(
            text(
                "INSERT INTO workspaces (id, name) VALUES (:b, 'Beta') "
                "ON CONFLICT (id) DO NOTHING"
            ),
            {"b": TENANT_B},
        )


def test_get_returns_workspace_shape(api_env, pg_engines, _reset_overrides):  # noqa: F811
    _seed(pg_engines)
    resp = _client_for(TENANT_A).get("/api/v1/workspace")
    assert resp.status_code == 200
    body = resp.json()
    assert body["ok"] is True
    data = body["data"]
    assert data["id"] == TENANT_A
    assert data["name"] == "Alpha"
    assert data["currency"] == "BDT"  # read-only v1
    assert data["plan"] == "free"
    assert data["trial_active"] is False
    assert data["trial_ends_at"] is None
    assert data["owner_onboarded"] is False


def test_get_reports_active_trial(api_env, pg_engines, _reset_overrides):  # noqa: F811
    _seed(pg_engines)
    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(
            text("UPDATE workspaces SET trial_ends_at = :t WHERE id = :a"),
            {"t": FUTURE_TRIAL, "a": TENANT_A},
        )
    data = _client_for(TENANT_A).get("/api/v1/workspace").json()["data"]
    assert data["trial_active"] is True
    assert data["plan"] == "free"  # stored plan; effective plan rides /billing/subscription


@pytest.mark.parametrize("role", ["owner", "admin", "member", "viewer"])
def test_get_allowed_for_every_role(api_env, pg_engines, _reset_overrides, role):  # noqa: F811
    _seed(pg_engines)
    resp = _client_for(TENANT_A, role).get("/api/v1/workspace")
    assert resp.status_code == 200
    assert resp.json()["data"]["name"] == "Alpha"


def test_get_without_token_is_401(api_env, pg_engines, _reset_overrides):  # noqa: F811
    _seed(pg_engines)
    from app.main import app

    resp = TestClient(app).get("/api/v1/workspace")
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "ERR_UNAUTHORIZED"


def test_patch_name_and_flag_as_owner(api_env, pg_engines, _reset_overrides):  # noqa: F811
    _seed(pg_engines)
    client = _client_for(TENANT_A)
    resp = client.patch(
        "/api/v1/workspace", json={"name": "  Alpha Sales  ", "owner_onboarded": True}
    )
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["name"] == "Alpha Sales"  # trimmed
    assert data["owner_onboarded"] is True
    # explicit false is honored (the wizard flag is a real boolean)
    resp2 = client.patch("/api/v1/workspace", json={"owner_onboarded": False})
    assert resp2.status_code == 200
    assert resp2.json()["data"]["owner_onboarded"] is False


@pytest.mark.parametrize("role", ["admin", "member", "viewer"])
def test_patch_is_owner_only(api_env, pg_engines, _reset_overrides, role):  # noqa: F811
    _seed(pg_engines)
    resp = _client_for(TENANT_A, role).patch(
        "/api/v1/workspace", json={"name": "Hacked"}
    )
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "ERR_FORBIDDEN"


def test_patch_cannot_touch_currency(api_env, pg_engines, _reset_overrides):  # noqa: F811
    _seed(pg_engines)
    resp = _client_for(TENANT_A).patch(
        "/api/v1/workspace",
        json={"currency": "USD", "plan": "business", "name": "Alpha Prime"},
    )
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["currency"] == "BDT"  # immutable v1 lock (05_Schema §1)
    assert data["plan"] == "free"  # plan changes ride billing, not this route
    assert data["name"] == "Alpha Prime"


def test_patch_empty_name_is_400(api_env, pg_engines, _reset_overrides):  # noqa: F811
    _seed(pg_engines)
    resp = _client_for(TENANT_A).patch("/api/v1/workspace", json={"name": "   "})
    assert resp.status_code == 400
    assert resp.json()["error"]["code"] == "ERR_VALIDATION"


def test_second_tenant_sees_only_its_workspace(api_env, pg_engines, _reset_overrides):  # noqa: F811
    _seed(pg_engines)
    # tenant B reads its own row, never A's
    resp = _client_for(TENANT_B).get("/api/v1/workspace")
    assert resp.status_code == 200
    assert resp.json()["data"]["name"] == "Beta"
    # tenant B's patch cannot mutate A (tid comes from the JWT, never input)
    resp2 = _client_for(TENANT_B).patch(
        "/api/v1/workspace", json={"name": "Beta Renamed"}
    )
    assert resp2.status_code == 200
    assert resp2.json()["data"]["name"] == "Beta Renamed"
    admin, _app = pg_engines
    with admin.begin() as conn:
        name_a = conn.execute(
            text("SELECT name FROM workspaces WHERE id = :a"), {"a": TENANT_A}
        ).scalar_one()
    assert name_a == "Alpha"  # untouched


def test_unknown_tenant_is_404(api_env, pg_engines, _reset_overrides):  # noqa: F811
    _seed(pg_engines)
    ghost = "29999999-9999-4999-8999-999999999999"
    resp = _client_for(ghost).get("/api/v1/workspace")
    assert resp.status_code == 404
    assert resp.json()["error"]["code"] == "ERR_NOT_FOUND"
