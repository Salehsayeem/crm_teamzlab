"""Wave A1 billing reads — GET /billing/subscription (current plan + usage
vs caps, owner-only per billing.manage) and GET /billing/plans (static
catalog from config, any authenticated role, no secrets)."""

import os
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.core.tenant import TenantClaims, get_claims
from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

TENANT_A = "23111111-1111-4111-8111-111111111111"
TENANT_B = "23111111-1111-4111-8111-222222222222"
OWNER_A = "23111111-3333-4333-8333-333333333331"
MEMBER_A = "23111111-3333-4333-8333-333333333332"
MEMBER_B = "23111111-3333-4333-8333-333333333333"
FUTURE = "2030-01-01 00:00:00+00"


@pytest.fixture()
def api_env(migrated_db, pg_engines):  # noqa: F811
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    from app.core.config import get_settings
    from app.db.session import reset_engines

    get_settings.cache_clear()
    reset_engines()
    from app.services import limits_service

    limits_service._cache.clear()  # the TTL count cache must not leak across cases
    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(text("DELETE FROM subscriptions WHERE tenant_id IN (:a, :b)"),
                     {"a": TENANT_A, "b": TENANT_B})
        conn.execute(text("DELETE FROM pipelines WHERE tenant_id IN (:a, :b)"),
                     {"a": TENANT_A, "b": TENANT_B})
        conn.execute(text("DELETE FROM contacts WHERE tenant_id IN (:a, :b)"),
                     {"a": TENANT_A, "b": TENANT_B})
        conn.execute(text("DELETE FROM user_memberships WHERE tenant_id IN (:a, :b)"),
                     {"a": TENANT_A, "b": TENANT_B})
        conn.execute(text("DELETE FROM workspaces WHERE id IN (:a, :b)"),
                     {"a": TENANT_A, "b": TENANT_B})
        for uid in (OWNER_A, MEMBER_A, MEMBER_B):
            conn.execute(text("DELETE FROM users WHERE id = :u"), {"u": uid})
    yield pg_engines
    # self-cleaning: leftover child rows would FK-break the next file's
    # global `DELETE FROM workspaces` wipe
    with admin.begin() as conn:
        conn.execute(text("DELETE FROM subscriptions WHERE tenant_id IN (:a, :b)"),
                     {"a": TENANT_A, "b": TENANT_B})
        conn.execute(text("DELETE FROM pipelines WHERE tenant_id IN (:a, :b)"),
                     {"a": TENANT_A, "b": TENANT_B})
        conn.execute(text("DELETE FROM contacts WHERE tenant_id IN (:a, :b)"),
                     {"a": TENANT_A, "b": TENANT_B})
        conn.execute(text("DELETE FROM user_memberships WHERE tenant_id IN (:a, :b)"),
                     {"a": TENANT_A, "b": TENANT_B})
        conn.execute(text("DELETE FROM workspaces WHERE id IN (:a, :b)"),
                     {"a": TENANT_A, "b": TENANT_B})
        for uid in (OWNER_A, MEMBER_A, MEMBER_B):
            conn.execute(text("DELETE FROM users WHERE id = :u"), {"u": uid})
    os.environ.pop("APP_DATABASE_URL", None)
    get_settings.cache_clear()
    reset_engines()
    limits_service._cache.clear()


@pytest.fixture()
def _reset_overrides():
    yield
    from app.main import app

    app.dependency_overrides.pop(get_claims, None)


def _client_for(tid: str, role: str) -> TestClient:
    from app.main import app

    claims = TenantClaims(sub=uuid.UUID(OWNER_A), tid=uuid.UUID(tid), role=role)
    app.dependency_overrides[get_claims] = lambda: claims
    return TestClient(app)


def _seed(pg_engines, plan: str = "free", trial: str | None = None) -> None:  # noqa: F811
    admin, _app = pg_engines
    with admin.begin() as conn:
        for uid, phone in (
            (OWNER_A, "+8801700040001"),
            (MEMBER_A, "+8801700040002"),
            (MEMBER_B, "+8801700040003"),
        ):
            conn.execute(
                text("INSERT INTO users (id, phone) VALUES (:u, :p) ON CONFLICT (id) DO NOTHING"),
                {"u": uid, "p": phone},
            )
        for tid in (TENANT_A, TENANT_B):
            conn.execute(
                text(
                    "INSERT INTO workspaces (id, name, plan, trial_ends_at) "
                    "VALUES (:t, 'Ws', :plan, :trial) ON CONFLICT (id) DO NOTHING"
                ),
                {"t": tid, "plan": plan, "trial": trial},
            )
        # tenant A: owner + member live, plus one deactivated membership
        for uid, role, deact in (
            (OWNER_A, "owner", None),
            (MEMBER_A, "member", None),
            (MEMBER_B, "member", "2026-11-01 00:00:00+00"),
        ):
            conn.execute(
                text(
                    "INSERT INTO user_memberships (tenant_id, user_id, role, deactivated_at) "
                    "VALUES (:t, :u, :r, :d)"
                ),
                {"t": TENANT_A, "u": uid, "r": role, "d": deact},
            )
        conn.execute(
            text(
                "INSERT INTO user_memberships (tenant_id, user_id, role) "
                "VALUES (:t, :u, 'owner')"
            ),
            {"t": TENANT_B, "u": MEMBER_B},
        )
        # tenant A: 2 live contacts + 1 soft-deleted; 1 live pipeline + 1 archived
        for name, deleted in (("c1", None), ("c2", None), ("c3", "2026-11-01 00:00:00+00")):
            conn.execute(
                text(
                    "INSERT INTO contacts (tenant_id, name, created_by, deleted_at) "
                    "VALUES (:t, :n, :cb, :d)"
                ),
                {"t": TENANT_A, "n": name, "cb": OWNER_A, "d": deleted},
            )
        for name, archived in (("p1", None), ("p2", "2026-11-01 00:00:00+00")):
            conn.execute(
                text(
                    "INSERT INTO pipelines (tenant_id, name, position, archived_at) "
                    "VALUES (:t, :n, 0, :d)"
                ),
                {"t": TENANT_A, "n": name, "d": archived},
            )


def test_subscription_counts_live_rows_only(api_env, pg_engines, _reset_overrides):  # noqa: F811
    _seed(pg_engines)
    resp = _client_for(TENANT_A, "owner").get("/api/v1/billing/subscription")
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert data["plan"] == "free"
    assert data["trial_active"] is False
    assert data["usage"]["contacts"] == {"used": 2, "limit": 250}
    assert data["usage"]["pipelines"] == {"used": 1, "limit": 1}
    assert data["usage"]["seats"] == {"used": 2, "limit": 2}


def test_subscription_reflects_trial_pro(api_env, pg_engines, _reset_overrides):  # noqa: F811
    _seed(pg_engines, trial=FUTURE)
    data = _client_for(TENANT_A, "owner").get("/api/v1/billing/subscription").json()["data"]
    assert data["plan"] == "pro"  # FR-904: 14-day trial = Pro features
    assert data["trial_active"] is True
    assert data["usage"]["contacts"]["limit"] is None  # pro = unlimited


def test_subscription_paid_plan_beats_trial_clock(api_env, pg_engines, _reset_overrides):  # noqa: F811
    _seed(pg_engines, trial=FUTURE)
    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO subscriptions (tenant_id, plan, provider, status) "
                "VALUES (:t, 'starter', 'manual', 'active')"
            ),
            {"t": TENANT_A},
        )
    data = _client_for(TENANT_A, "owner").get("/api/v1/billing/subscription").json()["data"]
    assert data["plan"] == "starter"  # R-B1 billing seam
    assert data["usage"]["seats"]["limit"] == 5


@pytest.mark.parametrize("role", ["admin", "member", "viewer"])
def test_subscription_is_owner_only(api_env, pg_engines, _reset_overrides, role):  # noqa: F811
    _seed(pg_engines)
    resp = _client_for(TENANT_A, role).get("/api/v1/billing/subscription")
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "ERR_FORBIDDEN"


def test_subscription_no_leak_between_tenants(api_env, pg_engines, _reset_overrides):  # noqa: F811
    _seed(pg_engines)
    data = _client_for(TENANT_B, "owner").get("/api/v1/billing/subscription").json()["data"]
    # tenant B has one owner membership and zero contacts/pipelines
    assert data["usage"]["contacts"]["used"] == 0
    assert data["usage"]["pipelines"]["used"] == 0
    assert data["usage"]["seats"]["used"] == 1


def test_plans_catalog_for_every_role(api_env, pg_engines, _reset_overrides):  # noqa: F811
    _seed(pg_engines)
    for role in ("owner", "admin", "member", "viewer"):
        resp = _client_for(TENANT_A, role).get("/api/v1/billing/plans")
        assert resp.status_code == 200
        plans = resp.json()["data"]
        assert [p["id"] for p in plans] == ["free", "starter", "pro", "business"]
        by_id = {p["id"]: p for p in plans}
        assert by_id["free"]["price"] == "0.00"
        assert by_id["starter"]["price"] == "499.00"
        assert by_id["pro"]["price"] == "999.00"
        assert by_id["business"]["price"] == "2499.00"
        assert by_id["free"]["limits"] == {"users": 2, "contacts": 250, "pipelines": 1}
        assert by_id["starter"]["limits"] == {"users": 5, "contacts": None, "pipelines": None}
        # no secrets or non-catalog fields ride along
        for plan in plans:
            assert set(plan) == {"id", "name", "price", "limits"}


def test_plans_requires_auth(api_env, pg_engines, _reset_overrides):  # noqa: F811
    _seed(pg_engines)
    from app.main import app

    resp = TestClient(app).get("/api/v1/billing/plans")
    assert resp.status_code == 401
