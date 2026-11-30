"""BE-FIX regression suite: the REAL auth request path under the app role.

The gap that let the RLS boot defect ship (2026-12-01): auth API tests faked
the service layer, and the DB-bound fixtures set app.tenant_id themselves —
so no test ever ran the real auth endpoints against the migrated schema with
the NOBYPASSRLS app role and no GUC. This module is that missing shape:
the real app.main app, real DB, real bikri_app role (APP_DATABASE_URL =
TEST_APP_DATABASE_URL), zero dependency overrides, no GUC anywhere on the
auth path. CI-blocking per CLAUDE.md rule 8:

(a) auth chain end-to-end: otp request -> verify/signup -> login -> refresh
    -> switch-workspace, all 2xx;
(b) no-GUC reads on business tables still return 0 rows;
(c) cross-tenant business reads still fail (API 404 + policy insert error);
(d) the definer membership function reads ONLY the given user's membership
    columns — never arbitrary tenant data (table-driven over GUC states).
"""

import logging
import os
import re
import uuid
from http.cookies import SimpleCookie

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import bindparam, create_engine, text
from sqlalchemy.exc import ProgrammingError

from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

TENANT_A = "11111111-1111-4111-8111-111111111111"
TENANT_B = "22222222-2222-4222-8222-222222222222"


def _phone() -> str:
    return f"+88017{uuid.uuid4().int % 100000000:08d}"


@pytest.fixture()
def ledger(migrated_db, pg_engines):  # noqa: F811
    """Admin engine + a per-test registry of created rows, swept afterwards.

    Ordering matters: refresh_tokens before users, contacts before
    workspaces; workspaces delete cascades audit_logs (0011)."""
    admin, _app = pg_engines
    ids: dict[str, list[str]] = {
        "workspaces": [],
        "users": [],
        "memberships": [],
        "contacts": [],
        "phones": [],
    }
    yield admin, ids

    def sweep(stmt: str, row_ids: list[str]) -> None:
        with admin.begin() as conn:
            # expanding IN (renders 1!=1 for an empty list — no-op safe)
            conn.execute(
                text(stmt).bindparams(bindparam("ids", expanding=True)),
                {"ids": row_ids},
            )

    for stmt, key in (
        ("DELETE FROM refresh_tokens WHERE user_id IN :ids", "users"),
        ("DELETE FROM otp_codes WHERE target IN :ids", "phones"),
        ("DELETE FROM user_memberships WHERE tenant_id IN :ids", "memberships"),
        ("DELETE FROM contacts WHERE id IN :ids", "contacts"),
        ("DELETE FROM users WHERE id IN :ids", "users"),
        ("DELETE FROM workspaces WHERE id IN :ids", "workspaces"),
    ):
        # skip empties: expanding IN renders CAST(NULL AS INTEGER) for []
        # and PG still type-checks uuid = integer even under WHERE 1!=1
        if ids[key]:
            sweep(stmt, ids[key])


@pytest.fixture()
def boot_app(ledger):  # noqa: F811
    """Real app.main app on the app-role URL — the exact real-boot shape.

    The engine factories are lazy, so env set here governs every connection.
    OTP cooldown goes to 0 so one phone can run request->verify twice (rate
    limiting is test plumbing, not the boundary under test)."""
    admin, ids = ledger
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    os.environ["OTP_COOLDOWN_SECONDS"] = "0"
    from app.core.config import get_settings
    from app.core.stores import InMemoryTTLStore, set_ttl_store
    from app.db.session import reset_engines

    get_settings.cache_clear()
    reset_engines()
    set_ttl_store(InMemoryTTLStore())
    # earlier suite files swap the sms provider global — restore the console
    # provider so the OTP code is actually logged for capture
    from app.integrations.sms import DevConsoleSmsProvider, set_sms_provider

    set_sms_provider(DevConsoleSmsProvider())
    from app.main import app

    # alembic env.py fileConfig (db_fixture's in-session upgrade) disables
    # loggers that existed before it ran — un-disable ours so the OTP code
    # reaches caplog no matter where this file runs in the suite
    logging.getLogger("bikri.sms").disabled = False

    with TestClient(app) as client:
        yield client, admin, ids
    os.environ.pop("APP_DATABASE_URL", None)
    os.environ.pop("OTP_COOLDOWN_SECONDS", None)
    get_settings.cache_clear()
    from app.db.session import reset_engines as _re

    _re()
    set_ttl_store(InMemoryTTLStore())


def _seed_workspace(admin, ids, name: str) -> uuid.UUID:
    tid = uuid.uuid4()
    with admin.begin() as conn:
        conn.execute(
            text("INSERT INTO workspaces (id, name) VALUES (:i, :n)"),
            {"i": str(tid), "n": name},
        )
    ids["workspaces"].append(str(tid))
    ids["memberships"].append(str(tid))
    return tid


def _seed_member(admin, ids, tid: uuid.UUID, user_id: uuid.UUID, role: str) -> None:
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO user_memberships (tenant_id, user_id, role, joined_at) "
                "VALUES (:t, :u, :r, now())"
            ),
            {"t": str(tid), "u": str(user_id), "r": role},
        )


def _seed_user(admin, ids, phone: str) -> uuid.UUID:
    uid = uuid.uuid4()
    with admin.begin() as conn:
        conn.execute(
            text("INSERT INTO users (id, phone) VALUES (:i, :p)"),
            {"i": str(uid), "p": phone},
        )
    ids["users"].append(str(uid))
    ids["phones"].append(phone)
    return uid


def _seed_contact(admin, ids, tid: uuid.UUID, uid: uuid.UUID, name: str) -> uuid.UUID:
    cid = uuid.uuid4()
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO contacts (id, tenant_id, name, created_by) "
                "VALUES (:c, :t, :n, :u)"
            ),
            {"c": str(cid), "t": str(tid), "n": name, "u": str(uid)},
        )
    ids["contacts"].append(str(cid))
    return cid


def _otp_code(client, caplog, target: str, purpose: str = "login") -> str:
    caplog.set_level(logging.INFO, logger="bikri.sms")
    resp = client.post(
        "/api/v1/auth/otp/request", json={"target": target, "purpose": purpose}
    )
    assert resp.status_code == 200, resp.text
    matches = re.findall(
        rf"SMS to {re.escape(target)}: (\d{{6}})",
        "\n".join(r.getMessage() for r in caplog.records),
    )
    assert matches, "dev SMS provider logged no code"
    return matches[-1]


# (a) — the full real-boot chain, no GUC anywhere on the path
def test_real_boot_auth_chain_end_to_end(boot_app, caplog):  # noqa: F811
    client, admin, ids = boot_app
    target = _phone()
    ids["phones"].append(target)

    # signup
    code = _otp_code(client, caplog, target)
    resp = client.post(
        "/api/v1/auth/otp/verify",
        json={
            "target": target,
            "purpose": "login",
            "code": code,
            "workspace_name": "Boot WS",
        },
    )
    assert resp.status_code == 200, resp.text
    signup = resp.json()["data"]
    user_id = uuid.UUID(signup["user_id"])
    tid = uuid.UUID(signup["workspace_id"])
    assert signup["role"] == "owner"
    # the refresh cookie is Secure — TestClient talks plain http, so replay
    # it from the Set-Cookie header instead of relying on the client jar
    cookie = SimpleCookie(resp.headers["set-cookie"])
    assert "refresh_token" in cookie
    client.cookies.set("refresh_token", cookie["refresh_token"].value)
    ids["users"].append(str(user_id))
    ids["workspaces"].append(str(tid))
    ids["memberships"].append(str(tid))

    # login (existing user) — the RLS defect made this 403 ERR_NO_WORKSPACE
    code2 = _otp_code(client, caplog, target)
    resp = client.post(
        "/api/v1/auth/otp/verify",
        json={"target": target, "purpose": "login", "code": code2},
    )
    assert resp.status_code == 200, resp.text
    login = resp.json()["data"]
    assert login["workspace_id"] == str(tid)

    # refresh — reads refresh_tokens, then the membership lookup
    resp = client.post("/api/v1/auth/refresh")
    assert resp.status_code == 200, resp.text
    assert resp.json()["data"]["access_token"]

    # switch-workspace to a second membership
    ws2 = _seed_workspace(admin, ids, "Boot WS 2")
    _seed_member(admin, ids, ws2, user_id, "member")
    resp = client.post(
        "/api/v1/auth/switch-workspace",
        json={"workspace_id": str(ws2)},
        headers={"Authorization": f"Bearer {login['access_token']}"},
    )
    assert resp.status_code == 200, resp.text

    # server-side truth: owner membership + second membership + audit trail
    with admin.connect() as conn:
        memberships = conn.execute(
            text("SELECT count(*) FROM user_memberships WHERE user_id = :u"),
            {"u": str(user_id)},
        ).scalar()
        logins = conn.execute(
            text(
                "SELECT count(*) FROM audit_logs "
                "WHERE tenant_id = :t AND action = 'auth.login'"
            ),
            {"t": str(tid)},
        ).scalar()
    assert memberships == 2
    assert logins >= 2  # FR-905: signup-first-login AND the login step


# (b) — the GUC-less app role still sees zero tenant rows
def test_no_guc_business_reads_zero_rows(ledger, pg_engines):  # noqa: F811
    admin, ids = ledger
    _app_engine = pg_engines[1]
    uid = _seed_user(admin, ids, _phone())
    tid = _seed_workspace(admin, ids, "A")
    _seed_member(admin, ids, tid, uid, "owner")
    _seed_contact(admin, ids, tid, uid, "secret contact")
    with _app_engine.connect() as conn:
        for table in ("contacts", "user_memberships", "audit_logs"):
            assert conn.execute(text(f"SELECT count(*) FROM {table}")).scalar() == 0
    with admin.connect() as conn:
        assert conn.execute(text("SELECT count(*) FROM contacts")).scalar() == 1


# (c) — cross-tenant business reads still fail, through the real API and at
# the policy level, while same-tenant reads keep working
def test_cross_tenant_business_read_fails(boot_app, caplog):  # noqa: F811
    client, admin, ids = boot_app
    phone = _phone()
    uid = _seed_user(admin, ids, phone)
    tid_a = _seed_workspace(admin, ids, "A")
    tid_b = _seed_workspace(admin, ids, "B")
    _seed_member(admin, ids, tid_a, uid, "owner")
    _seed_member(admin, ids, tid_b, uid, "owner")
    cid_a = _seed_contact(admin, ids, tid_a, uid, "mine")
    cid_b = _seed_contact(admin, ids, tid_b, uid, "not mine")

    code = _otp_code(client, caplog, phone)
    resp = client.post(
        "/api/v1/auth/otp/verify",
        json={"target": phone, "purpose": "login", "code": code},
    )
    assert resp.status_code == 200, resp.text
    token = resp.json()["data"]["access_token"]
    assert resp.json()["data"]["workspace_id"] == str(tid_a)

    headers = {"Authorization": f"Bearer {token}"}
    own = client.get(f"/api/v1/contacts/{cid_a}", headers=headers)
    assert own.status_code == 200 and own.json()["data"]["name"] == "mine"
    other = client.get(f"/api/v1/contacts/{cid_b}", headers=headers)
    assert other.status_code == 404
    assert other.json()["ok"] is False

    # policy level: scoped to A, writing B's row is still a policy violation
    app_engine = create_engine(os.environ["TEST_APP_DATABASE_URL"])
    try:
        with app_engine.connect() as conn:
            with conn.begin():
                conn.execute(text(f"SET LOCAL app.tenant_id = '{TENANT_A}'"))
                with pytest.raises(ProgrammingError):
                    conn.execute(
                        text(
                            "INSERT INTO contacts (id, tenant_id, name, created_by) "
                            "VALUES (:c, :t, 'leak', :u)"
                        ),
                        {"c": str(uuid.uuid4()), "t": TENANT_B, "u": str(uid)},
                    )
    finally:
        app_engine.dispose()


# (d) — the definer function: only the given user's membership columns, any
# GUC state; direct table reads stay GUC-scoped. Cases carry the GUC to set;
# the fn must return the SAME membership rows regardless of it.
def test_definer_fn_reads_only_target_users_memberships(ledger, pg_engines):  # noqa: F811
    admin, ids = ledger
    app_engine = pg_engines[1]
    uid = _seed_user(admin, ids, _phone())
    stranger = _seed_user(admin, ids, _phone())
    tid_a = _seed_workspace(admin, ids, "A")
    tid_b = _seed_workspace(admin, ids, "B")
    _seed_member(admin, ids, tid_a, uid, "owner")
    _seed_member(admin, ids, tid_b, uid, "member")
    both = {str(tid_a), str(tid_b)}

    for guc, direct_rows in [(None, 0), (str(tid_a), 1), (str(tid_b), 1)]:
        with app_engine.connect() as conn:
            with conn.begin():
                if guc is not None:
                    conn.execute(text(f"SET LOCAL app.tenant_id = '{guc}'"))
                fn = conn.execute(
                    text(
                        "SELECT tenant_id, role FROM auth_memberships_for_user(:u)"
                    ),
                    {"u": str(uid)},
                ).fetchall()
                direct = conn.execute(
                    text("SELECT count(*) FROM user_memberships")
                ).scalar()
                stranger_rows = conn.execute(
                    text(
                        "SELECT count(*) FROM auth_memberships_for_user(:s)"
                    ),
                    {"s": str(stranger)},
                ).scalar()
        assert {str(r[0]) for r in fn} == both
        assert {r[1] for r in fn} == {"owner", "member"}
        assert direct == direct_rows
        assert stranger_rows == 0  # no arbitrary-user reads through the fn

    # shape: the fn exposes membership columns only — no other table's rows
    # can ever come out of it (RETURNS TABLE lives in pg_proc, not
    # information_schema.columns)
    with app_engine.connect() as conn:
        argnames, argtypes = conn.execute(
            text(
                "SELECT proargnames, proallargtypes::regtype[] "
                "FROM pg_proc WHERE proname = 'auth_memberships_for_user'"
            )
        ).fetchone()
    assert argnames == ["uid", "tenant_id", "role", "joined_at"]
    assert [str(t) for t in argtypes] == [
        "uuid",
        "uuid",
        "character varying",
        "timestamp with time zone",
    ]
