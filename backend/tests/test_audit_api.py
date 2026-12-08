"""P2.15 audit query API contract — GET /api/v1/audit is owner-only via the
FR-901 matrix (audit.read); envelope + keyset pagination. Claims are
overridden, the session is the real tenant_session against PG18 (R-P06)."""

import os
import uuid

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.core.tenant import TenantClaims, get_claims
from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

TENANT_A = "11111111-1111-4111-8111-111111111111"
USER_A = "33333333-3333-4333-8333-333333333333"


@pytest.fixture()
def api_env(migrated_db, pg_engines):  # noqa: F811
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    from app.core.config import get_settings
    from app.db.session import reset_engines

    get_settings.cache_clear()
    reset_engines()
    admin, _app = pg_engines
    # self-cleaning: leftover rows here would leak into other DB-bound files
    # sharing these fixture UUIDs (login test in test_auth_logic)
    with admin.begin() as conn:
        conn.execute(text("DELETE FROM audit_logs"))
        conn.execute(text("DELETE FROM users WHERE id = :u"), {"u": USER_A})
        conn.execute(text("DELETE FROM workspaces WHERE id = :a"), {"a": TENANT_A})
    yield pg_engines
    os.environ.pop("APP_DATABASE_URL", None)
    get_settings.cache_clear()
    reset_engines()


@pytest.fixture()
def _reset_overrides():
    yield
    from app.main import app

    app.dependency_overrides.pop(get_claims, None)


def _client_for(role: str) -> TestClient:
    from app.main import app

    claims = TenantClaims(sub=uuid.UUID(USER_A), tid=uuid.UUID(TENANT_A), role=role)
    app.dependency_overrides[get_claims] = lambda: claims
    return TestClient(app)


def _seed_one_event(pg_engines):  # noqa: F811
    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(text("DELETE FROM audit_logs"))
        conn.execute(
            text(
                "INSERT INTO users (id, phone) VALUES (:u, '+8801700000099') "
                "ON CONFLICT (id) DO NOTHING"
            ),
            {"u": USER_A},
        )
        conn.execute(
            text(
                "INSERT INTO workspaces (id, name) VALUES (:a, 'A') "
                "ON CONFLICT (id) DO NOTHING"
            ),
            {"a": TENANT_A},
        )
        conn.execute(
            text(
                "INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity) "
                "VALUES (gen_random_uuid(), :a, :u, 'user', 'contact.delete', 'contact')"
            ),
            {"a": TENANT_A, "u": USER_A},
        )


def test_owner_reads_audit_envelope(api_env, pg_engines, _reset_overrides):  # noqa: F811
    _seed_one_event(pg_engines)
    resp = _client_for("owner").get("/api/v1/audit")
    assert resp.status_code == 200
    body = resp.json()
    assert body["ok"] is True
    assert len(body["data"]["items"]) == 1
    item = body["data"]["items"][0]
    assert item["action"] == "contact.delete"
    assert item["actor_id"] == USER_A
    assert item["actor_type"] == "user"
    assert item["entity"] == "contact"
    assert body["data"]["next_cursor"] is None


@pytest.mark.parametrize("role", ["admin", "member", "viewer"])
def test_non_owner_roles_are_403(api_env, _reset_overrides, role):  # noqa: F811
    resp = _client_for(role).get("/api/v1/audit")
    assert resp.status_code == 403
    assert resp.json() == {
        "ok": False,
        "error": {"code": "ERR_FORBIDDEN", "message": "audit log is owner-only"},
    }


def test_missing_token_is_401(api_env, _reset_overrides):  # noqa: F811
    from app.main import app

    resp = TestClient(app).get("/api/v1/audit")
    assert resp.status_code == 401
    assert resp.json()["error"]["code"] == "ERR_UNAUTHORIZED"


def test_pagination_cursor_roundtrip(api_env, pg_engines, _reset_overrides):  # noqa: F811
    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(text("DELETE FROM audit_logs"))  # drop earlier tests' events
        conn.execute(
            text(
                "INSERT INTO workspaces (id, name) VALUES (:a, 'A') "
                "ON CONFLICT (id) DO NOTHING"
            ),
            {"a": TENANT_A},
        )
        for i in range(3):
            conn.execute(
                text(
                    "INSERT INTO audit_logs (id, tenant_id, action, created_at) "
                    "VALUES (gen_random_uuid(), :a, :act, :ts)"
                ),
                {"a": TENANT_A, "act": f"e{i}", "ts": f"2026-11-29 12:0{i}:00+00"},
            )

    client = _client_for("owner")
    r1 = client.get("/api/v1/audit", params={"limit": 2})
    assert r1.status_code == 200
    d1 = r1.json()["data"]
    assert [i["action"] for i in d1["items"]] == ["e2", "e1"]  # newest first
    assert d1["next_cursor"] is not None

    r2 = client.get("/api/v1/audit", params={"limit": 2, "cursor": d1["next_cursor"]})
    assert r2.status_code == 200
    d2 = r2.json()["data"]
    assert [i["action"] for i in d2["items"]] == ["e0"]
    assert d2["next_cursor"] is None


# ---------------------------------------------------------------------------
# Wave A1: since/until created_at filters (P3.14 audit view, inclusive)
# ---------------------------------------------------------------------------


def _seed_three_events(pg_engines):  # noqa: F811
    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(text("DELETE FROM audit_logs"))
        conn.execute(
            text(
                "INSERT INTO workspaces (id, name) VALUES (:a, 'A') "
                "ON CONFLICT (id) DO NOTHING"
            ),
            {"a": TENANT_A},
        )
        for i in range(3):
            conn.execute(
                text(
                    "INSERT INTO audit_logs (id, tenant_id, action, created_at) "
                    "VALUES (gen_random_uuid(), :a, :act, :ts)"
                ),
                {"a": TENANT_A, "act": f"e{i}", "ts": f"2026-11-29 {10 + i}:00:00+00"},
            )


@pytest.mark.parametrize(
    ("params", "expected"),
    [
        ({"since": "2026-11-29T11:00:00Z"}, ["e2", "e1"]),  # inclusive lower bound
        ({"until": "2026-11-29T11:00:00Z"}, ["e1", "e0"]),  # inclusive upper bound
        (
            {"since": "2026-11-29T10:30:00Z", "until": "2026-11-29T11:30:00Z"},
            ["e1"],
        ),
        ({"since": "2026-11-29T12:00:00Z"}, ["e2"]),
        ({"until": "2026-11-29T09:00:00Z"}, []),
        ({}, ["e2", "e1", "e0"]),  # no filters = unchanged behaviour
    ],
)
def test_since_until_filters(
    api_env, pg_engines, _reset_overrides, params, expected  # noqa: F811
):
    _seed_three_events(pg_engines)
    resp = _client_for("owner").get("/api/v1/audit", params=params)
    assert resp.status_code == 200
    actions = [i["action"] for i in resp.json()["data"]["items"]]
    assert actions == expected  # newest first, keyset order untouched


def test_since_composes_with_action_filter_and_paging(
    api_env, pg_engines, _reset_overrides  # noqa: F811
):
    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(text("DELETE FROM audit_logs"))
        conn.execute(
            text(
                "INSERT INTO workspaces (id, name) VALUES (:a, 'A') "
                "ON CONFLICT (id) DO NOTHING"
            ),
            {"a": TENANT_A},
        )
        for i in range(3):
            conn.execute(
                text(
                    "INSERT INTO audit_logs (id, tenant_id, action, created_at) "
                    "VALUES (gen_random_uuid(), :a, :act, :ts)"
                ),
                {"a": TENANT_A, "act": "same", "ts": f"2026-11-29 {10 + i}:00:00+00"},
            )
    resp = _client_for("owner").get(
        "/api/v1/audit",
        params={"action": "same", "since": "2026-11-29T10:00:00Z", "limit": 2},
    )
    assert resp.status_code == 200
    data = resp.json()["data"]
    assert len(data["items"]) == 2
    assert data["next_cursor"] is not None  # keyset pagination intact


# ---------------------------------------------------------------------------
# BE-FIX-3: audit_logs.ip is an inet column — psycopg3 hands back
# ipaddress.IPv4Address/IPv6Address objects, and the serializer must convert
# them to str before the envelope hits Pydantic (real-IP rows 500'd before
# the fix; the rest of this file only ever seeds NULL ips and masked it)
# ---------------------------------------------------------------------------


def _seed_ip_events(pg_engines):  # noqa: F811
    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(text("DELETE FROM audit_logs"))
        conn.execute(
            text(
                "INSERT INTO workspaces (id, name) VALUES (:a, 'A') "
                "ON CONFLICT (id) DO NOTHING"
            ),
            {"a": TENANT_A},
        )
        for act, ip, ts in [
            ("login.v4", "203.0.113.7", "2026-12-01 10:00:00+00"),
            ("login.v6", "2001:db8::1", "2026-12-01 11:00:00+00"),
            ("contact.delete", None, "2026-12-01 12:00:00+00"),  # null-ip path
        ]:
            conn.execute(
                text(
                    "INSERT INTO audit_logs (id, tenant_id, action, ip, created_at) "
                    "VALUES (gen_random_uuid(), :a, :act, :ip, :ts)"
                ),
                {"a": TENANT_A, "act": act, "ip": ip, "ts": ts},
            )


def test_real_ip_rows_serialize_as_strings(
    api_env, pg_engines, _reset_overrides  # noqa: F811
):
    _seed_ip_events(pg_engines)
    resp = _client_for("owner").get("/api/v1/audit")
    assert resp.status_code == 200
    by_action = {i["action"]: i["ip"] for i in resp.json()["data"]["items"]}
    assert by_action["login.v4"] == "203.0.113.7"
    assert by_action["login.v6"] == "2001:db8::1"
    assert by_action["contact.delete"] is None
