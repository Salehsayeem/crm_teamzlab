"""Wave A1 GET /api/v1/members contract — the settings members table
(FR-905, P3.14). owner/admin read; member/viewer 403 per the FR-901 matrix;
strictly tenant-scoped (a second tenant's memberships never appear)."""

import os
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.core.tenant import TenantClaims, get_claims
from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

TENANT_A = "22111111-1111-4111-8111-111111111111"
TENANT_B = "22111111-1111-4111-8111-222222222222"
OWNER_A = "22111111-3333-4333-8333-333333333331"
ADMIN_A = "22111111-3333-4333-8333-333333333332"
MEMBER_A = "22111111-3333-4333-8333-333333333333"
VIEWER_A = "22111111-3333-4333-8333-333333333334"
MEMBER_B = "22111111-3333-4333-8333-333333333335"
USERS = (OWNER_A, ADMIN_A, MEMBER_A, VIEWER_A, MEMBER_B)


@pytest.fixture()
def api_env(migrated_db, pg_engines):  # noqa: F811
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    from app.core.config import get_settings
    from app.db.session import reset_engines

    get_settings.cache_clear()
    reset_engines()
    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(text("DELETE FROM user_memberships WHERE tenant_id IN (:a, :b)"),
                     {"a": TENANT_A, "b": TENANT_B})
        conn.execute(text("DELETE FROM workspaces WHERE id IN (:a, :b)"),
                     {"a": TENANT_A, "b": TENANT_B})
        for uid in USERS:
            conn.execute(text("DELETE FROM users WHERE id = :u"), {"u": uid})
    yield pg_engines
    # self-cleaning: leftover memberships would FK-break the next file's
    # global `DELETE FROM workspaces` wipe
    with admin.begin() as conn:
        conn.execute(text("DELETE FROM user_memberships WHERE tenant_id IN (:a, :b)"),
                     {"a": TENANT_A, "b": TENANT_B})
        conn.execute(text("DELETE FROM workspaces WHERE id IN (:a, :b)"),
                     {"a": TENANT_A, "b": TENANT_B})
        for uid in USERS:
            conn.execute(text("DELETE FROM users WHERE id = :u"), {"u": uid})
    os.environ.pop("APP_DATABASE_URL", None)
    get_settings.cache_clear()
    reset_engines()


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


def _seed(pg_engines) -> None:  # noqa: F811
    admin, _app = pg_engines
    with admin.begin() as conn:
        phones = {uid: f"+88017000300{i}" for i, uid in enumerate(USERS)}
        for uid, phone in phones.items():
            conn.execute(
                text(
                    "INSERT INTO users (id, phone) VALUES (:u, :p) "
                    "ON CONFLICT (id) DO NOTHING"
                ),
                {"u": uid, "p": phone},
            )
        for tid in (TENANT_A, TENANT_B):
            conn.execute(
                text(
                    "INSERT INTO workspaces (id, name) VALUES (:t, 'Ws') "
                    "ON CONFLICT (id) DO NOTHING"
                ),
                {"t": tid},
            )
        # tenant A: owner + admin + member + a deactivated viewer
        for uid, role in (
            (OWNER_A, "owner"),
            (ADMIN_A, "admin"),
            (MEMBER_A, "member"),
            (VIEWER_A, "viewer"),
        ):
            conn.execute(
                text(
                    "INSERT INTO user_memberships (tenant_id, user_id, role, deactivated_at) "
                    "VALUES (:t, :u, :r, :d)"
                ),
                {
                    "t": TENANT_A,
                    "u": uid,
                    "r": role,
                    "d": "2026-11-01 00:00:00+00" if role == "viewer" else None,
                },
            )
        # tenant B: one member of its own
        conn.execute(
            text(
                "INSERT INTO user_memberships (tenant_id, user_id, role) "
                "VALUES (:t, :u, 'member')"
            ),
            {"t": TENANT_B, "u": MEMBER_B},
        )


def test_owner_sees_full_member_table(api_env, pg_engines, _reset_overrides):  # noqa: F811
    _seed(pg_engines)
    resp = _client_for(TENANT_A, OWNER_A, "owner").get("/api/v1/members")
    assert resp.status_code == 200
    body = resp.json()
    assert body["ok"] is True
    items = body["data"]["items"]
    assert len(items) == 4
    by_role = {i["role"]: i for i in items}
    assert by_role["owner"]["user_id"] == OWNER_A
    assert by_role["owner"]["status"] == "active"
    assert by_role["viewer"]["status"] == "deactivated"
    assert by_role["member"]["phone"] == "+880170003002"
    for item in items:
        assert set(item) == {
            "membership_id",
            "user_id",
            "phone",
            "email",
            "role",
            "status",
            "joined_at",
        }


def test_admin_sees_member_table(api_env, pg_engines, _reset_overrides):  # noqa: F811
    _seed(pg_engines)
    resp = _client_for(TENANT_A, ADMIN_A, "admin").get("/api/v1/members")
    assert resp.status_code == 200
    assert len(resp.json()["data"]["items"]) == 4


@pytest.mark.parametrize("role", ["member", "viewer"])
def test_member_and_viewer_are_403(api_env, pg_engines, _reset_overrides, role):  # noqa: F811
    _seed(pg_engines)
    resp = _client_for(TENANT_A, MEMBER_A, role).get("/api/v1/members")
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "ERR_FORBIDDEN"


def test_no_tenant_leak_second_tenant_sees_only_its_own(
    api_env, pg_engines, _reset_overrides  # noqa: F811
):
    _seed(pg_engines)
    resp = _client_for(TENANT_B, MEMBER_B, "owner").get("/api/v1/members")
    assert resp.status_code == 200
    items = resp.json()["data"]["items"]
    assert len(items) == 1
    assert items[0]["user_id"] == MEMBER_B
    assert all(i["user_id"] not in (OWNER_A, ADMIN_A, MEMBER_A, VIEWER_A) for i in items)


def test_unauthenticated_is_401(api_env, pg_engines, _reset_overrides):  # noqa: F811
    _seed(pg_engines)
    from app.main import app

    resp = TestClient(app).get("/api/v1/members")
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "ERR_UNAUTHORIZED"
