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


# ---------------------------------------------------------------------------
# T1 (P4.10 pull-forward): role whitelist on invite + role change, and the
# owner-only owner-invite mint. Pre-fix InviteIn.role accepted any string, so
# an ADMIN (members.invite = owner/admin in the FR-901 matrix) could mint an
# owner-role invite whose join then trusted the token's role — an owner
# membership created without ever touching the owner-only change_role guard.
# Whitelist = the canonical set from app/core/permissions.py (ROLES).
# ---------------------------------------------------------------------------

ROLE_SUFFIX = {"owner": 1, "admin": 2, "member": 3, "viewer": 4}


@contextmanager
def _as_role(pg_engines, role: str):  # noqa: F811
    """Seed all 3 SEEDED members (pro: no seat cap), real app acting as role."""
    _seed(pg_engines, 3, plan="pro")
    user = {"owner": OWNER, "admin": ADMIN}[role]
    claims = TenantClaims(sub=uuid.UUID(user), tid=uuid.UUID(TENANT), role=role)
    from app.main import app

    app.dependency_overrides[get_claims] = lambda: claims
    yield TestClient(app)
    app.dependency_overrides.pop(get_claims, None)


def _membership_role_by_phone(pg_engines, phone: str) -> str:  # noqa: F811
    admin, _app = pg_engines
    with admin.begin() as conn:
        return str(
            conn.execute(
                text(
                    "SELECT m.role FROM user_memberships m "
                    "JOIN users u ON u.id = m.user_id "
                    "WHERE m.tenant_id = :t AND u.phone = :p"
                ),
                {"t": TENANT, "p": phone},
            ).scalar_one()
        )


@pytest.mark.parametrize(
    "bad_role",
    ["superadmin", "OWNER", "guest", ""],
    ids=["typo-role", "uppercase", "unknown", "empty"],
)
def test_invite_rejects_non_whitelisted_role(
    api_env,  # noqa: F811
    pg_engines,  # noqa: F811
    _reset_overrides,  # noqa: F811
    bad_role,
):
    # owner caller: isolates the VALUE check from the inviter-role restriction
    with _as_role(pg_engines, "owner") as client:
        resp = client.post(
            "/api/v1/members/invite", json={"target": f"{PHONE_PREFIX}0201", "role": bad_role}
        )
    assert resp.status_code == 400, resp.text[:300]  # pre-fix: 200, token minted
    assert resp.json()["error"]["code"] == "ERR_VALIDATION"


def test_admin_cannot_mint_an_owner_invite(
    api_env,  # noqa: F811
    pg_engines,  # noqa: F811
    _reset_overrides,  # noqa: F811
):
    # THE exploit path: admin has members.invite, and the join trusted the
    # token's role — pre-fix this mint returned 200 and the join created an
    # owner membership, sidestepping the owner-only change_role guard.
    with _as_role(pg_engines, "admin") as client:
        resp = client.post(
            "/api/v1/members/invite", json={"target": f"{PHONE_PREFIX}0202", "role": "owner"}
        )
    assert resp.status_code == 403, resp.text[:300]  # pre-fix: 200 + owner token
    assert resp.json()["error"]["code"] == "ERR_FORBIDDEN"
    assert resp.json()["error"]["message"] == "only the owner may mint an owner invite"


@pytest.mark.parametrize(
    "role",
    ["admin", "member", "viewer"],
    ids=["admin-invite", "member-invite", "viewer-invite"],
)
def test_admin_can_mint_every_non_owner_role(
    api_env,  # noqa: F811
    pg_engines,  # noqa: F811
    _reset_overrides,  # noqa: F811
    role,
):
    from app.core.security import decode_invite_token

    target = f"{PHONE_PREFIX}020{ROLE_SUFFIX[role] + 4}"  # 0205-0207, off the owner tests
    with _as_role(pg_engines, "admin") as client:
        resp = client.post("/api/v1/members/invite", json={"target": target, "role": role})
    assert resp.status_code == 200, resp.text[:300]
    assert resp.json()["data"]["role"] == role
    # the minted TOKEN carries exactly the requested role
    assert decode_invite_token(resp.json()["data"]["invite_token"])["role"] == role


def test_owner_mints_owner_invite_still_allowed(
    api_env,  # noqa: F811
    pg_engines,  # noqa: F811
    _reset_overrides,  # noqa: F811
):
    from app.core.security import decode_invite_token

    with _as_role(pg_engines, "owner") as client:
        resp = client.post(
            "/api/v1/members/invite", json={"target": f"{PHONE_PREFIX}0208", "role": "owner"}
        )
    assert resp.status_code == 200, resp.text[:300]
    assert decode_invite_token(resp.json()["data"]["invite_token"])["role"] == "owner"


def test_invite_without_role_field_defaults_to_member(
    api_env,  # noqa: F811
    pg_engines,  # noqa: F811
    _reset_overrides,  # noqa: F811
):
    with _as_role(pg_engines, "owner") as client:
        resp = client.post("/api/v1/members/invite", json={"target": f"{PHONE_PREFIX}0209"})
    assert resp.status_code == 200, resp.text[:300]
    assert resp.json()["data"]["role"] == "member"  # default unchanged by the fix


@pytest.mark.parametrize(
    "role",
    ["owner", "admin", "member", "viewer"],
    ids=["join-owner", "join-admin", "join-member", "join-viewer"],
)
def test_join_creates_membership_with_the_invited_role(
    api_env,  # noqa: F811
    pg_engines,  # noqa: F811
    _reset_overrides,  # noqa: F811
    role,
):
    target = f"{PHONE_PREFIX}030{ROLE_SUFFIX[role]}"
    with _as_role(pg_engines, "owner") as client:
        token = _invite_token(client, target, role)
        resp = client.post("/api/v1/members/join", json={"token": token})
        assert resp.status_code == 200, resp.text[:300]
        assert resp.json()["data"]["role"] == role
        items = _members(client)
    assert {i["phone"]: i["role"] for i in items}[target] == role
    # persisted role, not just the response echo (admin engine sees the row)
    assert _membership_role_by_phone(pg_engines, target) == role


def test_join_rejects_off_whitelist_role_in_signed_token(
    api_env,  # noqa: F811
    pg_engines,  # noqa: F811
    _reset_overrides,  # noqa: F811
):
    # a token validly signed but carrying a pre-fix / off-matrix role must not
    # join (invite TTL is 72h — legacy tokens survive the deploy); pre-fix the
    # DB check constraint surfaced this as a misleading 409 ERR_CONFLICT
    from app.core.security import create_invite_token

    legacy = create_invite_token(
        tid=uuid.UUID(TENANT), role="superadmin", target=f"{PHONE_PREFIX}0305"
    )
    with _as_role(pg_engines, "owner") as client:
        resp = client.post("/api/v1/members/join", json={"token": legacy})
    assert resp.status_code == 400, resp.text[:300]
    assert resp.json()["error"]["code"] == "ERR_VALIDATION"


@pytest.mark.parametrize(
    "bad_role",
    ["superadmin", "OWNER", ""],
    ids=["typo-role", "uppercase", "empty"],
)
def test_role_change_rejects_non_whitelisted_role(
    api_env,  # noqa: F811
    pg_engines,  # noqa: F811
    _reset_overrides,  # noqa: F811
    bad_role,
):
    # F1: RoleIn shared the unvalidated-string gap; pre-fix a typo'd role hit
    # the memberships CHECK constraint and surfaced as 409 ERR_CONFLICT
    with _as_role(pg_engines, "owner") as client:
        member_mid = _membership_id(pg_engines, MEMBER)
        resp = client.patch(f"/api/v1/members/{member_mid}/role", json={"role": bad_role})
    assert resp.status_code == 400, resp.text[:300]
    assert resp.json()["error"]["code"] == "ERR_VALIDATION"
