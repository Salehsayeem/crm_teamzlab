"""BE-FIX-2 (DEFECT-BE-001 fix proof) — members WRITE path under FORCE RLS.

The permission-matrix xfail cells proved role gating; this file owns what
only a GUC-correct write path can show (all served through the real app under
the bikri_app NOBYPASSRLS role, rows seeded via the admin engine):

- invite rides tenant_session -> the seat cap now counts REAL active members
  (pre-fix the count was always 0 -> caps unenforced);
- join resolves the workspace from the signed invite token, SETs the GUC,
  and the membership INSERT passes user_memberships' WITH CHECK (pre-fix:
  42501, the same failure class 0016 fixed for signup);
- change_role/deactivate commit and their audit rows land
  (member.role_change / member.deactivate, FR-905);
- a foreign-tenant membership id stays 404 (RLS filter, indistinguishable).

Pattern: test_permission_matrix_e2e.py — env swap + engine reset per test,
tenant-scoped self-cleaning teardown."""

import os
import uuid
from contextlib import contextmanager

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.core.tenant import TenantClaims, get_claims
from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

TENANT = "57221111-1111-4111-8111-111111111111"
OWNER = "57221111-3333-4333-8333-333333333331"
ADMIN = "57221111-3333-4333-8333-333333333332"
MEMBER = "57221111-3333-4333-8333-333333333333"
ROLE_BY_USER = {OWNER: "owner", ADMIN: "admin", MEMBER: "member"}
SEEDED = (OWNER, ADMIN, MEMBER)
# every user this file can touch carries the prefix — one LIKE cleans joins too
PHONE_PREFIX = "+8801755"

FOREIGN_TENANT = "57221111-2222-4222-8222-222222222222"
FOREIGN_USER = "57221111-3333-4333-8333-444444444444"


@pytest.fixture()
def api_env(migrated_db, pg_engines):  # noqa: F811
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    from app.core.config import get_settings
    from app.db.session import reset_engines

    get_settings.cache_clear()
    reset_engines()
    yield pg_engines
    admin, _app = pg_engines
    with admin.begin() as conn:
        for stmt in (
            "DELETE FROM audit_logs WHERE tenant_id = :t",
            "DELETE FROM user_memberships WHERE tenant_id = :t",
            "DELETE FROM workspaces WHERE id = :t",
            "DELETE FROM audit_logs WHERE tenant_id = :f",
            "DELETE FROM user_memberships WHERE tenant_id = :f",
            "DELETE FROM workspaces WHERE id = :f",
        ):
            conn.execute(text(stmt), {"t": TENANT, "f": FOREIGN_TENANT})
        conn.execute(
            text("DELETE FROM users WHERE phone LIKE :p"), {"p": PHONE_PREFIX + "%"}
        )
    os.environ.pop("APP_DATABASE_URL", None)
    get_settings.cache_clear()
    reset_engines()


@pytest.fixture()
def _reset_overrides():
    yield
    from app.main import app

    app.dependency_overrides.pop(get_claims, None)


@contextmanager
def _as_owner(pg_engines, n_members: int, plan: str = "free"):  # noqa: F811
    """Seed n_members of SEEDED, then the real app acting as the owner."""
    _seed(pg_engines, n_members, plan)
    claims = TenantClaims(sub=uuid.UUID(OWNER), tid=uuid.UUID(TENANT), role="owner")
    from app.main import app

    app.dependency_overrides[get_claims] = lambda: claims
    yield TestClient(app)
    app.dependency_overrides.pop(get_claims, None)


def _seed(pg_engines, n_members: int, plan: str = "free") -> None:  # noqa: F811
    """First n_members of SEEDED as active memberships on a fresh workspace."""
    admin, _app = pg_engines
    with admin.begin() as conn:
        for i, uid in enumerate(SEEDED):
            conn.execute(
                text(
                    "INSERT INTO users (id, phone) VALUES (:u, :p) "
                    "ON CONFLICT (id) DO NOTHING"
                ),
                {"u": uid, "p": f"{PHONE_PREFIX}0000{i}"},
            )
        conn.execute(
            text(
                "INSERT INTO workspaces (id, name, plan) VALUES (:t, 'Befix Ws', :p) "
                "ON CONFLICT (id) DO NOTHING"
            ),
            {"t": TENANT, "p": plan},
        )
        conn.execute(text("DELETE FROM user_memberships WHERE tenant_id = :t"), {"t": TENANT})
        for uid in SEEDED[:n_members]:
            conn.execute(
                text(
                    "INSERT INTO user_memberships (tenant_id, user_id, role) "
                    "VALUES (:t, :u, :r)"
                ),
                {"t": TENANT, "u": uid, "r": ROLE_BY_USER[uid]},
            )


def _seed_foreign(pg_engines) -> str:  # noqa: F811
    """Another tenant's membership id — for the cross-tenant leak probe."""
    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO users (id, phone) VALUES (:u, :p) "
                "ON CONFLICT (id) DO NOTHING"
            ),
            {"u": FOREIGN_USER, "p": f"{PHONE_PREFIX}9999"},
        )
        conn.execute(
            text(
                "INSERT INTO workspaces (id, name) VALUES (:t, 'Foreign Ws') "
                "ON CONFLICT (id) DO NOTHING"
            ),
            {"t": FOREIGN_TENANT},
        )
        conn.execute(
            text(
                "INSERT INTO user_memberships (tenant_id, user_id, role) "
                "VALUES (:t, :u, 'member')"
            ),
            {"t": FOREIGN_TENANT, "u": FOREIGN_USER},
        )
        return str(
            conn.execute(
                text(
                    "SELECT id FROM user_memberships WHERE tenant_id = :t AND user_id = :u"
                ),
                {"t": FOREIGN_TENANT, "u": FOREIGN_USER},
            ).scalar_one()
        )


def _membership_id(pg_engines, user: str) -> str:  # noqa: F811
    admin, _app = pg_engines
    with admin.begin() as conn:
        return str(
            conn.execute(
                text(
                    "SELECT id FROM user_memberships "
                    "WHERE tenant_id = :t AND user_id = :u"
                ),
                {"t": TENANT, "u": user},
            ).scalar_one()
        )


def _audit_rows(pg_engines, action: str) -> list[dict]:  # noqa: F811
    admin, _app = pg_engines
    with admin.begin() as conn:
        rows = conn.execute(
            text(
                "SELECT actor_id, entity, entity_id, diff FROM audit_logs "
                "WHERE tenant_id = :t AND action = :a"
            ),
            {"t": TENANT, "a": action},
        ).fetchall()
    return [dict(r._mapping) for r in rows]


def _members(client: TestClient) -> list[dict]:
    resp = client.get("/api/v1/members")
    assert resp.status_code == 200, resp.text[:300]
    return resp.json()["data"]["items"]


def _invite_token(client: TestClient, target: str, role: str = "member") -> str:
    resp = client.post("/api/v1/members/invite", json={"target": target, "role": role})
    assert resp.status_code == 200, resp.text[:300]
    return str(resp.json()["data"]["invite_token"])


# ---------------------------------------------------------------------------
# seat cap — invite counts REAL active members now (free plan limit = 2)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "n_members,expected_status,expected_code",
    [
        (1, 200, None),  # 1/2 seats used -> invite allowed
        (2, 403, "ERR_SEAT_LIMIT"),  # 2/2 -> cap enforced (always-0 count pre-fix)
    ],
    ids=["under-cap-invite-200", "at-cap-invite-403"],
)
def test_invite_seat_cap_counts_real_active_members(
    api_env,  # noqa: F811
    pg_engines,  # noqa: F811
    _reset_overrides,
    n_members,
    expected_status,
    expected_code,
):
    with _as_owner(pg_engines, n_members) as client:
        resp = client.post(
            "/api/v1/members/invite",
            json={"target": f"{PHONE_PREFIX}0900", "role": "member"},
        )
    assert resp.status_code == expected_status, resp.text[:300]
    if expected_code is not None:
        assert resp.json()["error"]["code"] == expected_code
    else:
        assert resp.json()["data"]["role"] == "member"


# ---------------------------------------------------------------------------
# join — signed token -> workspace -> GUC -> INSERT passes FORCE RLS
# ---------------------------------------------------------------------------


def test_join_passes_force_rls_and_membership_is_tenant_visible(
    api_env, pg_engines, _reset_overrides  # noqa: F811
):
    target = f"{PHONE_PREFIX}0101"
    # pro = unlimited seats — this file is not testing the cap here
    with _as_owner(pg_engines, 3, plan="pro") as client:
        token = _invite_token(client, target)
        resp = client.post("/api/v1/members/join", json={"token": token})
        assert resp.status_code == 200, resp.text[:300]  # pre-fix: 409 (RLS 42501)
        data = resp.json()["data"]
        assert data["role"] == "member"
        assert data["workspace_id"] == TENANT
        items = _members(client)
    assert len(items) == 4  # 3 seeded + the joiner, seen through the tenant GUC
    assert target in [i["phone"] for i in items]


def test_join_second_time_is_409_already_member(
    api_env, pg_engines, _reset_overrides  # noqa: F811
):
    with _as_owner(pg_engines, 3, plan="pro") as client:
        token = _invite_token(client, f"{PHONE_PREFIX}0102")
        assert client.post("/api/v1/members/join", json={"token": token}).status_code == 200
        resp = client.post("/api/v1/members/join", json={"token": token})
    assert resp.status_code == 409
    assert resp.json()["error"]["code"] == "ERR_ALREADY_MEMBER"


def test_join_token_for_missing_workspace_is_404(
    api_env, pg_engines, _reset_overrides  # noqa: F811
):
    from app.core.security import create_invite_token

    stale = create_invite_token(
        tid=uuid.uuid4(), role="member", target=f"{PHONE_PREFIX}0103"
    )
    with _as_owner(pg_engines, 1) as client:
        resp = client.post("/api/v1/members/join", json={"token": stale})
    assert resp.status_code == 404, resp.text[:300]
    assert resp.json()["error"]["code"] == "ERR_NOT_FOUND"


def _tampered(token: str) -> str:
    """Flip one middle signature char (middle: always a used base64 bit)."""
    head, body, sig = token.split(".")
    i = len(sig) // 2
    swap = "A" if sig[i] != "A" else "B"
    return f"{head}.{body}.{sig[:i]}{swap}{sig[i + 1 :]}"


# T2 (BE-SWEEP): the join path decodes the server-signed invite token —
# decode failures used to escape as bare 500s. Malformed/tampered signatures
# are caller input errors -> 400 ERR_VALIDATION; expired/missing-workspace
# stay stale-token 404s (BE-FIX-2's deliberate indistinguishability).
@pytest.mark.parametrize(
    "token_kind,expected_status,expected_code",
    [
        ("valid", 200, None),
        ("malformed", 400, "ERR_VALIDATION"),
        ("tampered", 400, "ERR_VALIDATION"),
        ("expired", 404, "ERR_NOT_FOUND"),
        ("missing-workspace", 404, "ERR_NOT_FOUND"),
    ],
    ids=["valid-joins", "malformed-400", "tampered-400", "expired-404", "stale-workspace-404"],
)
def test_join_token_error_envelope(
    api_env,  # noqa: F811
    pg_engines,  # noqa: F811
    _reset_overrides,  # noqa: F811
    token_kind,
    expected_status,
    expected_code,
):
    from app.core.security import create_invite_token

    with _as_owner(pg_engines, 3, plan="pro") as client:
        if token_kind == "valid":
            token = _invite_token(client, f"{PHONE_PREFIX}0110")
        elif token_kind == "malformed":
            token = "not-a-jwt-token"
        elif token_kind == "tampered":
            token = _tampered(_invite_token(client, f"{PHONE_PREFIX}0111"))
        elif token_kind == "expired":
            token = create_invite_token(
                tid=uuid.UUID(TENANT),
                role="member",
                target=f"{PHONE_PREFIX}0112",
                expires_in=-1,
            )
        else:  # missing-workspace: valid signature, tenant gone
            token = create_invite_token(
                tid=uuid.uuid4(), role="member", target=f"{PHONE_PREFIX}0113"
            )
        resp = client.post("/api/v1/members/join", json={"token": token})
    assert resp.status_code == expected_status, resp.text[:300]
    if expected_code is not None:
        assert resp.json()["error"]["code"] == expected_code


# ---------------------------------------------------------------------------
# owner guards reachable + audit rows actually land (FR-905)
# ---------------------------------------------------------------------------


def test_change_role_and_deactivate_commit_and_write_audit(
    api_env, pg_engines, _reset_overrides  # noqa: F811
):
    with _as_owner(pg_engines, 3, plan="pro") as client:
        member_mid = _membership_id(pg_engines, MEMBER)
        resp = client.patch(f"/api/v1/members/{member_mid}/role", json={"role": "admin"})
        assert resp.status_code == 200, resp.text[:300]  # pre-fix: 404 not found
        roles = {i["membership_id"]: i["role"] for i in _members(client)}
        assert roles[member_mid] == "admin"  # the UPDATE committed

        resp = client.post(f"/api/v1/members/{member_mid}/deactivate")
        assert resp.status_code == 200, resp.text[:300]
        status = {i["membership_id"]: i["status"] for i in _members(client)}
        assert status[member_mid] == "deactivated"  # deactivated_at committed

    role_rows = _audit_rows(pg_engines, "member.role_change")
    assert len(role_rows) == 1
    assert str(role_rows[0]["entity_id"]) == member_mid
    assert role_rows[0]["diff"] == {"from": "member", "to": "admin"}
    # T3 (BE-SWEEP): the acting owner's id threads through the route
    assert str(role_rows[0]["actor_id"]) == OWNER

    deact_rows = _audit_rows(pg_engines, "member.deactivate")
    assert len(deact_rows) == 1
    assert deact_rows[0]["diff"] == {"role": "admin"}
    assert str(deact_rows[0]["actor_id"]) == OWNER  # T3: claims.sub threaded


def test_cross_tenant_membership_id_is_404_and_untouched(
    api_env, pg_engines, _reset_overrides  # noqa: F811
):
    foreign_mid = _seed_foreign(pg_engines)
    with _as_owner(pg_engines, 3) as client:
        resp = client.patch(f"/api/v1/members/{foreign_mid}/role", json={"role": "admin"})
    assert resp.status_code == 404  # indistinguishable, RLS-filtered
    assert resp.json()["error"]["code"] == "ERR_NOT_FOUND"
    admin, _app = pg_engines
    with admin.begin() as conn:
        role = conn.execute(
            text("SELECT role FROM user_memberships WHERE id = :m"), {"m": foreign_mid}
        ).scalar_one()
    assert role == "member"  # foreign row untouched
