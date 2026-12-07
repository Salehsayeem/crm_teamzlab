"""P4.2 permission matrix E2E (API half) — all 4 roles x core actions (FR-901).

The matrix authority is the FROZEN backend/app/core/permissions.py; every
expected status and denial string below is transcribed from it and from the
routers/services verbatim. The acceptance line (docs/SRS.md §7):

    "Permissions: Member cannot read another rep's deal via API even if they
    know the ID (403)."

Boundary with P4.1: this file owns SAME-TENANT role denial (403
ERR_FORBIDDEN). Cross-tenant indistinguishable 404 ERR_NOT_FOUND is P4.1's
lane — no case here crosses tenants.

Anti-goal codified (brief §Anti-goal): the server's 403 is the sole
authority. Nothing here asserts or adds client-side permission logic; the
frontend may only MIRROR these results (nav + shared denied panel), which is
the UI half, not this file.

Pattern: db_fixture + test_members_list_api.py — real rows seeded via the
admin engine, requests served through the real app.main with
TenantClaims(sub, tid, role) injected via the get_claims dependency override
(JWT<->membership binding is P1.5/P1.6 territory, already covered there).

48 cases = 36 parametrized matrix cells (9 endpoint rows x 4 roles;
deals.read deliberately replaced by the object-scope block, S3-S6) + 4
service-gate composites (every gate that is NOT a matrix action:
workspace/dashboard/inbox reads, files, dues, inbox writes, pipelines) + 8
scope/special cases (S1-S8).

DEFECT-BE-001 (backend frozen — reported, not fixed; see task-p4.2-report):
the members WRITE path (PATCH /members/{id}/role, POST /members/{id}/
deactivate, POST /members/join) runs on a bare SessionLocal transaction that
never sets app.tenant_id, while user_memberships is ENABLE+FORCE RLS (0007).
Under the bikri_app (NOBYPASSRLS) role the service SELECT therefore sees
zero rows -> 404 "membership not found" instead of the matrix contract
(owner 200; owner-row guard 403 "cannot change the owner role" / "cannot
deactivate the owner"). Verified live against this DB; the three affected
cells below carry the brief's verbatim expectations under strict xfail so
the probe stays full-strength and the suite fails loudly the moment the
backend is fixed (marker must be removed with the fix)."""

import os
import uuid
from contextlib import contextmanager

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import text

from app.core.tenant import TenantClaims, get_claims
from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

TENANT_A = "57111111-1111-4111-8111-111111111111"
OWNER = "57111111-3333-4333-8333-333333333331"
ADMIN = "57111111-3333-4333-8333-333333333332"
MEMBER_A = "57111111-3333-4333-8333-333333333333"  # the rep
MEMBER_B = "57111111-3333-4333-8333-333333333335"  # the other rep
VIEWER = "57111111-3333-4333-8333-333333333334"
USERS = (OWNER, ADMIN, MEMBER_A, VIEWER, MEMBER_B)
ROLE_BY_USER = {
    OWNER: "owner",
    ADMIN: "admin",
    MEMBER_A: "member",
    MEMBER_B: "member",
    VIEWER: "viewer",
}
USER_BY_ROLE = {"owner": OWNER, "admin": ADMIN, "member": MEMBER_A, "viewer": VIEWER}
ROLES = ("owner", "admin", "member", "viewer")

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 16

DENY = "insufficient role"

DEFECT_BE_001 = (
    "DEFECT-BE-001 (backend frozen, see test module docstring): members write "
    "path is GUC-less against FORCE-RLS user_memberships -> 404 'membership "
    "not found' instead of the contract result"
)


@pytest.fixture()
def api_env(migrated_db, pg_engines):  # noqa: F811
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    from app.core.config import get_settings
    from app.db.session import reset_engines

    get_settings.cache_clear()
    reset_engines()
    yield pg_engines
    # tenant-scoped cleanup, FK order (self-cleaning like test_members_list_api)
    admin, _app = pg_engines
    with admin.begin() as conn:
        for stmt in (
            "DELETE FROM lead_inbox WHERE tenant_id = :t",
            "DELETE FROM messages WHERE tenant_id = :t",
            "DELETE FROM payments WHERE tenant_id = :t",
            "DELETE FROM dues_accounts WHERE tenant_id = :t",
            "DELETE FROM deals WHERE tenant_id = :t",
            "DELETE FROM stages WHERE tenant_id = :t",
            "DELETE FROM pipelines WHERE tenant_id = :t",
            "DELETE FROM saved_views WHERE tenant_id = :t",
            "DELETE FROM files WHERE tenant_id = :t",
            "DELETE FROM audit_logs WHERE tenant_id = :t",
            "DELETE FROM contacts WHERE tenant_id = :t",
            "DELETE FROM channel_accounts WHERE tenant_id = :t",
        ):
            conn.execute(text(stmt), {"t": TENANT_A})
        conn.execute(text("DELETE FROM user_memberships WHERE tenant_id = :t"), {"t": TENANT_A})
        conn.execute(text("DELETE FROM workspaces WHERE id = :t"), {"t": TENANT_A})
        for uid in USERS:
            conn.execute(text("DELETE FROM users WHERE id = :u"), {"u": uid})
    os.environ.pop("APP_DATABASE_URL", None)
    get_settings.cache_clear()
    reset_engines()


@pytest.fixture()
def _reset_overrides():
    yield
    from app.main import app
    from app.services import files_service

    app.dependency_overrides.pop(get_claims, None)
    app.dependency_overrides.pop(files_service.get_storage, None)


@contextmanager
def _as(user: str, role: str):
    """Client of the real app acting as (user, role) — override is popped on exit."""
    from app.main import app

    claims = TenantClaims(sub=uuid.UUID(user), tid=uuid.UUID(TENANT_A), role=role)
    app.dependency_overrides[get_claims] = lambda: claims
    yield TestClient(app)
    app.dependency_overrides.pop(get_claims, None)


def _seed(pg_engines) -> None:  # noqa: F811
    """5 real memberships, all ACTIVE (the matrix exercises every role)."""
    admin, _app = pg_engines
    with admin.begin() as conn:
        for i, uid in enumerate(USERS):
            conn.execute(
                text(
                    "INSERT INTO users (id, phone) VALUES (:u, :p) "
                    "ON CONFLICT (id) DO NOTHING"
                ),
                {"u": uid, "p": f"+88017420000{i}"},
            )
        conn.execute(
            text(
                "INSERT INTO workspaces (id, name) VALUES (:t, 'P42 Ws') "
                "ON CONFLICT (id) DO NOTHING"
            ),
            {"t": TENANT_A},
        )
        conn.execute(text("DELETE FROM user_memberships WHERE tenant_id = :t"), {"t": TENANT_A})
        for uid, role in ROLE_BY_USER.items():
            conn.execute(
                text(
                    "INSERT INTO user_memberships (tenant_id, user_id, role) "
                    "VALUES (:t, :u, :r)"
                ),
                {"t": TENANT_A, "u": uid, "r": role},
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
                {"t": TENANT_A, "u": user},
            ).scalar_one()
        )


def _mk_pipeline(client: TestClient) -> tuple[str, str]:
    resp = client.post(
        "/api/v1/pipelines",
        json={"name": "P42 pipeline", "stages": [{"name": "S1"}, {"name": "S2"}, {"name": "S3"}]},
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()["data"]
    return str(data["id"]), str(data["stages"][0]["id"])


def _mk_contact(client: TestClient, name: str) -> str:
    resp = client.post("/api/v1/contacts", json={"name": name})
    assert resp.status_code == 200, resp.text
    return str(resp.json()["data"]["id"])


def _seed_rep_deal(pg_engines) -> str:  # noqa: F811
    """SRS §7 seed: owner creates the pipeline, member-A creates the deal.

    create_deal assigns owner_id = creator for member role (deals_service:
    `owner = actor_id if role == "member"`), so creator == assigned rep."""
    _seed(pg_engines)
    with _as(OWNER, "owner") as client:
        pipeline_id, stage_id = _mk_pipeline(client)
    with _as(MEMBER_A, "member") as client:
        resp = client.post(
            "/api/v1/deals",
            json={
                "title": "Rep A deal",
                "value": "1500.00",
                "pipeline_id": pipeline_id,
                "stage_id": stage_id,
            },
        )
        assert resp.status_code == 200, resp.text
        deal = resp.json()["data"]
    assert deal["owner_id"] == MEMBER_A  # creator is the assigned rep
    return str(deal["id"])


def _seed_inbox(pg_engines, n_entries: int) -> tuple[list[str], str]:  # noqa: F811
    """Lead-inbox entries (status=new) + one spare contact for /messages/send.

    Direct rows via the admin engine — the read/triage endpoints under test
    only need contact + channel_account + lead_inbox rows to exist."""
    admin, _app = pg_engines
    channel_id = str(uuid.uuid4())
    send_contact = str(uuid.uuid4())
    entries: list[str] = []
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO channel_accounts (id, tenant_id, provider, external_id, "
                "display_name, status, connected_by) VALUES "
                "(:c, :t, 'whatsapp', :ext, 'P42 Shop', 'connected', :u)"
            ),
            {"c": channel_id, "t": TENANT_A, "ext": f"pnid-p42-{channel_id[:8]}", "u": OWNER},
        )
        conn.execute(
            text(
                "INSERT INTO contacts (id, tenant_id, name, primary_phone, created_by) "
                "VALUES (:i, :t, 'Send target', '+8801742090000', :u)"
            ),
            {"i": send_contact, "t": TENANT_A, "u": OWNER},
        )
        for i in range(n_entries):
            contact_id = str(uuid.uuid4())
            entry_id = str(uuid.uuid4())
            conn.execute(
                text(
                    "INSERT INTO contacts (id, tenant_id, name, primary_phone, created_by) "
                    "VALUES (:i, :t, :n, :p, :u)"
                ),
                {
                    "i": contact_id,
                    "t": TENANT_A,
                    "n": f"Lead {i}",
                    "p": f"+8801742091{i:02d}",
                    "u": OWNER,
                },
            )
            conn.execute(
                text(
                    "INSERT INTO lead_inbox (id, tenant_id, channel_account_id, contact_id, "
                    "suggested_name, snippet) VALUES (:i, :t, :c, :ct, :n, :s)"
                ),
                {
                    "i": entry_id,
                    "t": TENANT_A,
                    "c": channel_id,
                    "ct": contact_id,
                    "n": f"Lead {i}",
                    "s": "p42",
                },
            )
            entries.append(entry_id)
    return entries, send_contact


# ---------------------------------------------------------------------------
# 1. The matrix — 9 endpoint rows x 4 roles = 36 parametrized cells.
#    deals.read is NOT a flat row: a 200/403 would miss FR-901's entire
#    point — it is the object-scope block (S1-S6) below.
# ---------------------------------------------------------------------------

MATRIX_ROWS = [
    # (action, roles allowed by permissions.py, exact denial message or None)
    ("contacts.read", ROLES, None),  # GET /contacts
    ("contacts.write", ("owner", "admin", "member"), DENY),  # POST /contacts
    ("deals.write", ("owner", "admin", "member"), DENY),  # POST /deals
    # GET /members — same gate as POST /members/invite
    ("members.invite", ("owner", "admin"), DENY),
    ("members.role", ("owner",), DENY),  # PATCH /members/{id}/role
    # ROUTER TRUTH, stricter than the matrix: admin holds settings.write in
    # permissions.py but PATCH /workspace is owner-only (wave-A1 ruling).
    # The honoring endpoint for admin's settings.write is POST /pipelines —
    # asserted in test_inbox_write_gates_and_pipeline_create_by_role.
    ("settings.write", ("owner",), "workspace settings are owner-only"),
    ("billing.manage", ("owner",), DENY),  # GET /billing/subscription
    ("audit.read", ("owner",), "audit log is owner-only"),  # GET /audit — verbatim
    ("views.manage", ROLES, None),  # POST /views — all four roles
]

MATRIX_PARAMS = []
for _action, _allowed, _msg in MATRIX_ROWS:
    for _role in ROLES:
        _ok = _role in _allowed
        _defect = DEFECT_BE_001 if (_action == "members.role" and _role == "owner") else None
        MATRIX_PARAMS.append((_action, _role, 200 if _ok else 403, None if _ok else _msg, _defect))
del _action, _allowed, _msg, _role, _ok, _defect


def _request_for(action: str, role: str, pg_engines):  # noqa: F811
    if action == "contacts.read":
        return "GET", "/api/v1/contacts", None
    if action == "contacts.write":
        return "POST", "/api/v1/contacts", {"name": f"P42 matrix {role}"}
    if action == "deals.write":
        with _as(OWNER, "owner") as client:
            pipeline_id, stage_id = _mk_pipeline(client)
        return (
            "POST",
            "/api/v1/deals",
            {
                "title": f"P42 deal {role}",
                "value": "100.00",
                "pipeline_id": pipeline_id,
                "stage_id": stage_id,
            },
        )
    if action == "members.invite":
        return "GET", "/api/v1/members", None
    if action == "members.role":
        mid = _membership_id(pg_engines, ADMIN)
        return "PATCH", f"/api/v1/members/{mid}/role", {"role": "member"}
    if action == "settings.write":
        return "PATCH", "/api/v1/workspace", {"name": "P42 renamed"}
    if action == "billing.manage":
        return "GET", "/api/v1/billing/subscription", None
    if action == "audit.read":
        return "GET", "/api/v1/audit", None
    if action == "views.manage":
        body = {"name": f"P42 view {role}", "entity": "contacts", "query": {}}
        return "POST", "/api/v1/views", body
    raise AssertionError(f"unknown matrix action {action}")


@pytest.mark.parametrize(
    "action,role,expected_status,expected_message,defect_reason",
    MATRIX_PARAMS,
    ids=[f"{p[0]}-{p[1]}" for p in MATRIX_PARAMS],
)
def test_matrix_cell(
    api_env,
    pg_engines,  # noqa: F811
    _reset_overrides,
    request,
    action,
    role,
    expected_status,
    expected_message,
    defect_reason,
):
    _seed(pg_engines)
    if defect_reason is not None:
        # strict: if the backend defect is fixed, the XPASS turns the suite
        # red until this marker is removed — the probe never weakens
        request.node.add_marker(pytest.mark.xfail(reason=defect_reason, strict=True))
    method, url, body = _request_for(action, role, pg_engines)
    with _as(USER_BY_ROLE[role], role) as client:
        if body is not None:
            resp = client.request(method, url, json=body)
        else:
            resp = client.request(method, url)
    assert resp.status_code == expected_status, (action, role, resp.status_code, resp.text[:300])
    payload = resp.json()
    if expected_status == 200:
        assert payload["ok"] is True
    else:
        assert payload["error"]["code"] == "ERR_FORBIDDEN"
        assert payload["error"]["message"] == expected_message  # verbatim denial


# ---------------------------------------------------------------------------
# 2. Service-level gates that are NOT matrix actions — 4 composites, every
#    row of the brief's second table covered.
# ---------------------------------------------------------------------------


def test_read_surfaces_serve_all_roles(api_env, pg_engines, _reset_overrides):  # noqa: F811
    """GET /workspace any role (wave-A1) · GET /dashboard rides deals.read ·
    inbox list + thread ride contacts.read — all four roles read."""
    _seed(pg_engines)
    (entry_id,), _send_contact = _seed_inbox(pg_engines, 1)
    for role in ROLES:
        with _as(USER_BY_ROLE[role], role) as client:
            for url in ("/api/v1/workspace", "/api/v1/dashboard", "/api/v1/inbox"):
                resp = client.get(url)
                assert resp.status_code == 200, (role, url, resp.text[:300])
                assert resp.json()["ok"] is True, (role, url)
            items = client.get("/api/v1/inbox").json()["data"]["items"]
            assert len(items) == 1  # exactly the seeded entry, tenant-scoped
            resp = client.get(f"/api/v1/inbox/{entry_id}/thread")
            assert resp.status_code == 200, (role, resp.text[:300])
            assert resp.json()["ok"] is True


def test_files_upload_and_read_by_role(api_env, pg_engines, _reset_overrides):  # noqa: F811
    """Files upload {owner,admin,member} / viewer 403; download-url all-4."""
    _seed(pg_engines)
    from app.main import app
    from app.services import files_service

    storage = files_service.InMemoryStorage(bucket="p42")
    app.dependency_overrides[files_service.get_storage] = lambda: storage
    file_id = None
    for role in ("owner", "admin", "member"):
        with _as(USER_BY_ROLE[role], role) as client:
            resp = client.post(
                "/api/v1/files/upload?kind=attachment&filename=p42.png", content=PNG
            )
            assert resp.status_code == 200, (role, resp.text[:300])
            if file_id is None:
                file_id = str(resp.json()["data"]["id"])
    with _as(VIEWER, "viewer") as client:
        resp = client.post("/api/v1/files/upload?kind=attachment&filename=p42.png", content=PNG)
        assert resp.status_code == 403
        assert resp.json()["error"]["code"] == "ERR_FORBIDDEN"
        assert resp.json()["error"]["message"] == DENY  # verbatim
    for role in ROLES:
        with _as(USER_BY_ROLE[role], role) as client:
            resp = client.get(f"/api/v1/files/{file_id}/download-url")
            assert resp.status_code == 200, (role, resp.text[:300])
            assert resp.json()["ok"] is True


def test_dues_read_and_manage_by_role(api_env, pg_engines, _reset_overrides):  # noqa: F811
    """Dues read can_read_dues {owner,admin,viewer}; manage
    can_manage_dues {owner,admin} — member is the read-denied role."""
    _seed(pg_engines)
    for role in ROLES:
        with _as(USER_BY_ROLE[role], role) as client:
            resp = client.get("/api/v1/dues")
            if role == "member":
                assert resp.status_code == 403
                assert resp.json()["error"]["code"] == "ERR_FORBIDDEN"
                assert resp.json()["error"]["message"] == DENY  # verbatim
            else:
                assert resp.status_code == 200, (role, resp.text[:300])
                assert resp.json()["ok"] is True
    with _as(OWNER, "owner") as client:
        contact_id = _mk_contact(client, "P42 dues contact")
    for role in ROLES:
        with _as(USER_BY_ROLE[role], role) as client:
            resp = client.post(
                "/api/v1/dues",
                json={"contact_id": contact_id, "title": "P42 statement", "total": "500.00"},
            )
            if role in ("owner", "admin"):
                assert resp.status_code == 200, (role, resp.text[:300])
                assert resp.json()["ok"] is True
            else:
                assert resp.status_code == 403
                assert resp.json()["error"]["code"] == "ERR_FORBIDDEN"
                assert resp.json()["error"]["message"] == DENY  # verbatim


def test_inbox_write_gates_and_pipeline_create_by_role(api_env, pg_engines, _reset_overrides):  # noqa: F811
    """POST /pipelines = settings.write honored for admin (owner/admin 200) ·
    inbox convert = deals.write · resolve/dismiss + /messages/send =
    contacts.write — member passes, viewer 403."""
    _seed(pg_engines)
    for role in ROLES:
        with _as(USER_BY_ROLE[role], role) as client:
            resp = client.post(
                "/api/v1/pipelines",
                json={
                    "name": f"P42 pipe {role}",
                    "stages": [{"name": "S1"}, {"name": "S2"}, {"name": "S3"}],
                },
            )
            if role in ("owner", "admin"):
                assert resp.status_code == 200, (role, resp.text[:300])
            else:
                assert resp.status_code == 403
                assert resp.json()["error"]["message"] == DENY  # verbatim
    entries, send_contact = _seed_inbox(pg_engines, 12)
    convert_ids, resolve_ids, dismiss_ids = entries[0:4], entries[4:8], entries[8:12]
    for i, role in enumerate(ROLES):
        with _as(USER_BY_ROLE[role], role) as client:
            resp = client.post(f"/api/v1/inbox/{convert_ids[i]}/convert", json={})
            if role == "viewer":
                assert resp.status_code == 403
                assert resp.json()["error"]["message"] == DENY  # verbatim
            else:
                assert resp.status_code == 200, (role, resp.text[:300])
                assert resp.json()["data"]["status"] == "done"
            resp = client.post(f"/api/v1/inbox/{resolve_ids[i]}/resolve")
            if role == "viewer":
                assert resp.status_code == 403
                assert resp.json()["error"]["message"] == DENY
            else:
                assert resp.status_code == 200, (role, resp.text[:300])
                assert resp.json()["data"]["status"] == "done"
            resp = client.post(f"/api/v1/inbox/{dismiss_ids[i]}/dismiss")
            if role == "viewer":
                assert resp.status_code == 403
                assert resp.json()["error"]["message"] == DENY
            else:
                assert resp.status_code == 200, (role, resp.text[:300])
                assert resp.json()["data"]["status"] == "dismissed"
            resp = client.post(
                "/api/v1/messages/send", json={"contact_id": send_contact, "body": "p42 ping"}
            )
            if role == "viewer":
                assert resp.status_code == 403
                assert resp.json()["error"]["message"] == DENY  # verbatim
            else:
                assert resp.status_code == 200, (role, resp.text[:300])
                assert resp.json()["ok"] is True


# ---------------------------------------------------------------------------
# 3. The rep-scope block (SRS §7) — deals.read object scope, R-P11.
# ---------------------------------------------------------------------------


def test_member_b_denied_another_reps_deal_read_patch_delete(api_env, pg_engines, _reset_overrides):  # noqa: F811
    """S1 — THE acceptance line: member-B knows the ID and still gets
    403 "not your deal" on read, and (deals_service carries the same
    ownership scope on writes, verified at dispatch per brief flag 3) on
    patch and delete. Denied writes mutate nothing."""
    deal_id = _seed_rep_deal(pg_engines)
    with _as(MEMBER_B, "member") as client:
        resp = client.get(f"/api/v1/deals/{deal_id}")
        assert resp.status_code == 403
        assert resp.json()["error"]["code"] == "ERR_FORBIDDEN"
        assert resp.json()["error"]["message"] == "not your deal"  # SRS §7 verbatim
        resp = client.patch(f"/api/v1/deals/{deal_id}", json={"title": "hijack"})
        assert resp.status_code == 403
        assert resp.json()["error"]["message"] == "not your deal"
        resp = client.delete(f"/api/v1/deals/{deal_id}")
        assert resp.status_code == 403
        assert resp.json()["error"]["message"] == "not your deal"
    with _as(OWNER, "owner") as client:
        resp = client.get(f"/api/v1/deals/{deal_id}")
        assert resp.status_code == 200
        assert resp.json()["data"]["title"] == "Rep A deal"  # untouched


def test_assigned_rep_reads_own_deal(api_env, pg_engines, _reset_overrides):  # noqa: F811
    """S2 — member-A (the assigned rep) reads own deal."""
    deal_id = _seed_rep_deal(pg_engines)
    with _as(MEMBER_A, "member") as client:
        resp = client.get(f"/api/v1/deals/{deal_id}")
        assert resp.status_code == 200
        data = resp.json()["data"]
        assert data["id"] == deal_id
        assert data["owner_id"] == MEMBER_A


@pytest.mark.parametrize("role,user", [("viewer", VIEWER), ("admin", ADMIN), ("owner", OWNER)])
def test_non_member_roles_read_any_deal(api_env, pg_engines, _reset_overrides, role, user):  # noqa: F811
    """S3/S4/S5 — can_view_deal: non-member roles read ANY deal (the R-P11
    spec-silence reading — viewer read-any surprises people; tested as
    specified)."""
    deal_id = _seed_rep_deal(pg_engines)
    with _as(user, role) as client:
        resp = client.get(f"/api/v1/deals/{deal_id}")
        assert resp.status_code == 200
        assert resp.json()["data"]["id"] == deal_id


def test_member_list_omits_other_reps_deal(api_env, pg_engines, _reset_overrides):  # noqa: F811
    """S6 — list omission + direct-ID 403 together prove scope lives in the
    query (role == member -> owner_id == sub), not in hiding links."""
    deal_id = _seed_rep_deal(pg_engines)
    listed: dict[str, bool] = {}
    for role in ROLES:  # member == member-A here
        with _as(USER_BY_ROLE[role], role) as client:
            resp = client.get("/api/v1/deals")
            assert resp.status_code == 200
            listed[role] = deal_id in [str(item["id"]) for item in resp.json()["data"]["items"]]
    assert listed["owner"] and listed["admin"] and listed["viewer"] and listed["member"]
    with _as(MEMBER_B, "member") as client:
        resp = client.get("/api/v1/deals")
        assert resp.status_code == 200
        assert deal_id not in [str(item["id"]) for item in resp.json()["data"]["items"]]


_XF_OWNER_ROLE = DEFECT_BE_001 + " (expected 403 'cannot change the owner role')"
_XF_OWNER_DEACT = DEFECT_BE_001 + " (expected 403 'cannot deactivate the owner')"


@pytest.mark.xfail(strict=True, reason=_XF_OWNER_ROLE)
def test_role_change_targeting_owner_membership_is_403(api_env, pg_engines, _reset_overrides):  # noqa: F811
    """S7 — the owner membership row is immutable (members_service owner
    guard; FR-905 R-H3)."""
    _seed(pg_engines)
    owner_mid = _membership_id(pg_engines, OWNER)
    with _as(OWNER, "owner") as client:
        resp = client.patch(f"/api/v1/members/{owner_mid}/role", json={"role": "admin"})
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "ERR_FORBIDDEN"
    assert resp.json()["error"]["message"] == "cannot change the owner role"  # verbatim


@pytest.mark.xfail(strict=True, reason=_XF_OWNER_DEACT)
def test_deactivate_targeting_owner_membership_is_403(api_env, pg_engines, _reset_overrides):  # noqa: F811
    """S8 — the owner cannot be deactivated (members_service owner guard)."""
    _seed(pg_engines)
    owner_mid = _membership_id(pg_engines, OWNER)
    with _as(OWNER, "owner") as client:
        resp = client.post(f"/api/v1/members/{owner_mid}/deactivate")
    assert resp.status_code == 403
    assert resp.json()["error"]["code"] == "ERR_FORBIDDEN"
    assert resp.json()["error"]["message"] == "cannot deactivate the owner"  # verbatim
