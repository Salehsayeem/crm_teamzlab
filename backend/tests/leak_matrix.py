"""Shared seeding + real-boot infrastructure for the P4.1 wave-1 leak matrix.

Every probe in test_tenant_leak_phase2.py runs the REAL request path under
the real app role — the BE-FIX shape (test_auth_rls_boot.py): app.main on
APP_DATABASE_URL = TEST_APP_DATABASE_URL (bikri_app, NOBYPASSRLS), zero
dependency overrides, bearer tokens minted by the real OTP chain with the
DevConsoleSmsProvider log capture.

B-side (foreign-tenant) rows are seeded straight through the admin engine so
a probe proves the API cannot see them — not that they do not exist. Every
seeded row is registered in the ledger and swept in FK-reverse order, so a
test leaves nothing that could mask a later probe.
"""

import logging
import os
import re
import uuid
from decimal import Decimal
from typing import Any

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import bindparam, text
from sqlalchemy.engine import Engine

from tests.db_fixture import migrated_db, pg_engines  # noqa: F401  re-exported fixtures

# The tenant plane (0016 ruling): every table with relrowsecurity=true at
# migration head (dumped live 2026-12-07). The identity plane (users,
# workspaces, otp_codes, refresh_tokens) is GUC-free BY DESIGN — never add it
# here. test_no_guc_sweep_covers_live_schema fails on drift, keeping this list
# honest (collection time cannot query a not-yet-migrated CI database).
TENANT_TABLES: tuple[str, ...] = (
    "activities",
    "audit_logs",
    "channel_accounts",
    "companies",
    "contacts",
    "custom_fields",
    "deals",
    "dues_accounts",
    "files",
    "import_jobs",
    "import_row_errors",
    "invoices",
    "lead_inbox",
    "messages",
    "payments",
    "pipelines",
    "push_subscriptions",
    "saved_views",
    "stages",
    "subscriptions",
    "user_memberships",
)

_LEDGER_KEYS = (
    "workspaces",
    "users",
    "memberships",
    "phones",
    "contacts",
    "companies",
    "custom_fields",
    "pipelines",
    "stages",
    "deals",
    "activities",
    "dues",
    "import_jobs",
    "import_row_errors",
    "files",
    "views",
    "invoices",
    "channels",
    "messages",
    "lead_inbox",
    "push_subs",
)

# children before parents; :ids is an expanding IN over the named registry key
_SWEEPS: tuple[tuple[str, str], ...] = (
    ("DELETE FROM push_subscriptions WHERE id IN :ids", "push_subs"),
    ("DELETE FROM saved_views WHERE id IN :ids", "views"),
    ("DELETE FROM invoices WHERE id IN :ids", "invoices"),
    ("DELETE FROM subscriptions WHERE tenant_id IN :ids", "memberships"),
    ("DELETE FROM files WHERE id IN :ids", "files"),
    ("DELETE FROM import_row_errors WHERE id IN :ids", "import_row_errors"),
    ("DELETE FROM import_jobs WHERE id IN :ids", "import_jobs"),
    ("DELETE FROM payments WHERE dues_account_id IN :ids", "dues"),
    ("DELETE FROM dues_accounts WHERE id IN :ids", "dues"),
    ("DELETE FROM lead_inbox WHERE id IN :ids", "lead_inbox"),
    ("DELETE FROM messages WHERE id IN :ids", "messages"),
    ("DELETE FROM channel_accounts WHERE id IN :ids", "channels"),
    ("DELETE FROM audit_logs WHERE tenant_id IN :ids", "memberships"),
    ("DELETE FROM deals WHERE id IN :ids", "deals"),
    ("DELETE FROM activities WHERE id IN :ids", "activities"),
    ("DELETE FROM stages WHERE id IN :ids", "stages"),
    ("DELETE FROM pipelines WHERE id IN :ids", "pipelines"),
    ("DELETE FROM custom_fields WHERE id IN :ids", "custom_fields"),
    ("DELETE FROM companies WHERE id IN :ids", "companies"),
    ("DELETE FROM contacts WHERE id IN :ids", "contacts"),
    ("DELETE FROM user_memberships WHERE tenant_id IN :ids", "memberships"),
    ("DELETE FROM refresh_tokens WHERE user_id IN :ids", "users"),
    ("DELETE FROM otp_codes WHERE target IN :ids", "phones"),
    ("DELETE FROM users WHERE id IN :ids", "users"),
    ("DELETE FROM workspaces WHERE id IN :ids", "workspaces"),
)


def marker() -> str:
    """Unique per-entity leak probe value — absence is the assertion."""
    return "LEAKPROBE-" + uuid.uuid4().hex[:8]


def phone() -> str:
    return f"+88017{uuid.uuid4().int % 100000000:08d}"


@pytest.fixture()
def ledger(migrated_db, pg_engines):  # noqa: F811
    """Admin engine + a per-test registry of created rows, swept afterwards."""
    admin, _app = pg_engines
    ids: dict[str, list[str]] = {k: [] for k in _LEDGER_KEYS}
    yield admin, ids
    with admin.begin() as conn:
        for stmt, key in _SWEEPS:
            if ids[key]:  # expanding IN renders 1!=1 for [] — still type-checked
                conn.execute(
                    text(stmt).bindparams(bindparam("ids", expanding=True)),
                    {"ids": ids[key]},
                )


@pytest.fixture()
def boot_app(ledger):  # noqa: F811
    """Real app.main app on the app-role URL — the exact real-boot shape.

    Same recipe as BE-FIX's boot_app: env governs the lazy engines, OTP
    cooldown off (test plumbing, not the boundary under test), console SMS
    provider restored so the OTP code reaches the captured log."""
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

    # alembic env.py fileConfig (db_fixture's in-session upgrade) un-disables
    # loggers that existed before it ran — re-enable ours for the OTP capture
    logging.getLogger("bikri.sms").disabled = False

    with TestClient(app) as client:
        yield client, admin, ids
    os.environ.pop("APP_DATABASE_URL", None)
    os.environ.pop("OTP_COOLDOWN_SECONDS", None)
    get_settings.cache_clear()
    from app.db.session import reset_engines as _reset

    _reset()
    set_ttl_store(InMemoryTTLStore())


# ---------------------------------------------------------------------------
# Login (the real OTP chain) + admin-engine seeding
# ---------------------------------------------------------------------------


def otp_code(client: Any, caplog: Any, target: str) -> str:
    caplog.set_level(logging.INFO, logger="bikri.sms")
    resp = client.post("/api/v1/auth/otp/request", json={"target": target, "purpose": "login"})
    assert resp.status_code == 200, resp.text
    matches = re.findall(
        rf"SMS to {re.escape(target)}: (\d{{6}})",
        "\n".join(r.getMessage() for r in caplog.records),
    )
    assert matches, "dev SMS provider logged no code"
    return matches[-1]


def login(
    client: Any, caplog: Any, admin: Engine, ids: dict[str, list[str]], ws_name: str
) -> dict[str, Any]:
    """Seed one workspace + user + owner membership, then mint a REAL bearer
    through POST /auth/otp/request -> /auth/otp/verify. Returns the token
    bundle; the workspace id in the JWT is exactly the one verify returned."""
    ph = phone()
    tid = seed_workspace(admin, ids, ws_name)
    uid = seed_user(admin, ids, ph)
    seed_member(admin, ids, tid, uid, "owner")
    code = otp_code(client, caplog, ph)
    resp = client.post(
        "/api/v1/auth/otp/verify", json={"target": ph, "purpose": "login", "code": code}
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()["data"]
    token = data["access_token"]
    assert data["workspace_id"] == str(tid)
    return {
        "token": token,
        "tid": tid,
        "uid": uid,
        "phone": ph,
        "headers": {"Authorization": f"Bearer {token}"},
    }


def seed_workspace(admin: Engine, ids: dict[str, list[str]], name: str) -> uuid.UUID:
    tid = uuid.uuid4()
    with admin.begin() as conn:
        conn.execute(
            text("INSERT INTO workspaces (id, name) VALUES (:i, :n)"), {"i": str(tid), "n": name}
        )
    ids["workspaces"].append(str(tid))
    ids["memberships"].append(str(tid))
    return tid


def seed_user(admin: Engine, ids: dict[str, list[str]], ph: str | None = None) -> uuid.UUID:
    uid = uuid.uuid4()
    ph = ph or phone()
    with admin.begin() as conn:
        conn.execute(
            text("INSERT INTO users (id, phone) VALUES (:i, :p)"),
            {"i": str(uid), "p": ph},
        )
    ids["users"].append(str(uid))
    ids["phones"].append(ph)
    return uid


def seed_member(
    admin: Engine, ids: dict[str, list[str]], tid: uuid.UUID, uid: uuid.UUID, role: str
) -> None:
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO user_memberships (tenant_id, user_id, role, joined_at) "
                "VALUES (:t, :u, :r, now())"
            ),
            {"t": str(tid), "u": str(uid), "r": role},
        )


def seed_contact(
    admin: Engine,
    ids: dict[str, list[str]],
    tid: uuid.UUID,
    uid: uuid.UUID,
    name: str,
    primary_phone: str | None = None,
) -> uuid.UUID:
    cid = uuid.uuid4()
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO contacts (id, tenant_id, name, primary_phone, created_by) "
                "VALUES (:c, :t, :n, :p, :u)"
            ),
            {"c": str(cid), "t": str(tid), "n": name, "p": primary_phone, "u": str(uid)},
        )
    ids["contacts"].append(str(cid))
    return cid


def seed_company(
    admin: Engine, ids: dict[str, list[str]], tid: uuid.UUID, uid: uuid.UUID, name: str
) -> uuid.UUID:
    cid = uuid.uuid4()
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO companies (id, tenant_id, name, created_by) VALUES (:c, :t, :n, :u)"
            ),
            {"c": str(cid), "t": str(tid), "n": name, "u": str(uid)},
        )
    ids["companies"].append(str(cid))
    return cid


def seed_custom_field(
    admin: Engine, ids: dict[str, list[str]], tid: uuid.UUID, key: str
) -> uuid.UUID:
    # the service enforces key format [a-z0-9_]{1,40} on writes — seeds must
    # respect it so PATCH controls stay 200; uniqueness rides the random hex
    safe_key = "leakprobe_" + uuid.uuid4().hex[:8] if not key.isidentifier() else key
    fid = uuid.uuid4()
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO custom_fields (id, tenant_id, entity, key, label, type, required, "
                "position) VALUES (:f, :t, 'contact', :k, :lbl, 'text', false, 0)"
            ),
            {"f": str(fid), "t": str(tid), "k": safe_key, "lbl": key},
        )
    ids["custom_fields"].append(str(fid))
    return fid


def seed_pipeline(
    admin: Engine, ids: dict[str, list[str]], tid: uuid.UUID, name: str, stage_count: int = 2
) -> tuple[uuid.UUID, list[uuid.UUID]]:
    """Pipeline + `stage_count` stages named S1..Sn (positions 1-based, 1..15)."""
    pid = uuid.uuid4()
    sids: list[uuid.UUID] = []
    with admin.begin() as conn:
        conn.execute(
            text("INSERT INTO pipelines (id, tenant_id, name, position) VALUES (:p, :t, :n, 0)"),
            {"p": str(pid), "t": str(tid), "n": name},
        )
        for i in range(stage_count):
            sid = uuid.uuid4()
            sids.append(sid)
            conn.execute(
                text(
                    "INSERT INTO stages (id, tenant_id, pipeline_id, name, position, probability) "
                    "VALUES (:s, :t, :p, :n, :pos, 10)"
                ),
                {"s": str(sid), "t": str(tid), "p": str(pid), "n": f"S{i + 1}", "pos": i + 1},
            )
    ids["pipelines"].append(str(pid))
    ids["stages"].extend(str(s) for s in sids)
    return pid, sids


def seed_deal(
    admin: Engine,
    ids: dict[str, list[str]],
    tid: uuid.UUID,
    uid: uuid.UUID,
    pid: uuid.UUID,
    sid: uuid.UUID,
    title: str,
    value: Decimal,
    contact_id: uuid.UUID | None = None,
) -> uuid.UUID:
    did = uuid.uuid4()
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO deals (id, tenant_id, title, value, pipeline_id, stage_id, status, "
                "owner_id, contact_id, created_by) "
                "VALUES (:d, :t, :ti, :v, :p, :s, 'open', :u, CAST(:c AS uuid), :u)"
            ),
            {
                "d": str(did),
                "t": str(tid),
                "ti": title,
                "v": value,
                "p": str(pid),
                "s": str(sid),
                "u": str(uid),
                "c": str(contact_id) if contact_id else None,
            },
        )
    ids["deals"].append(str(did))
    return did


def seed_activity(
    admin: Engine,
    ids: dict[str, list[str]],
    tid: uuid.UUID,
    uid: uuid.UUID,
    subject: str,
    *,
    due_at: Any = None,
    contact_id: uuid.UUID | None = None,
    status: str = "open",
    assignee: uuid.UUID | None = None,
) -> uuid.UUID:
    assert contact_id is not None, (
        "activities require a contact/deal link (ck_activities_link_check)"
    )
    aid = uuid.uuid4()
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO activities (id, tenant_id, type, subject, status, due_at, "
                "assignee_id, contact_id, created_by) "
                "VALUES (:a, :t, 'task', :s, :st, :d, :asg, CAST(:c AS uuid), :u)"
            ),
            {
                "a": str(aid),
                "t": str(tid),
                "s": subject,
                "st": status,
                "d": due_at,
                "asg": str(assignee or uid),
                "c": str(contact_id) if contact_id else None,
                "u": str(uid),
            },
        )
    ids["activities"].append(str(aid))
    return aid


def seed_channel(
    admin: Engine, ids: dict[str, list[str]], tid: uuid.UUID, uid: uuid.UUID, external_id: str
) -> uuid.UUID:
    chid = uuid.uuid4()
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO channel_accounts (id, tenant_id, provider, external_id, status, "
                "connected_by) VALUES (:c, :t, 'whatsapp', :e, 'connected', :u)"
            ),
            {"c": str(chid), "t": str(tid), "e": external_id, "u": str(uid)},
        )
    ids["channels"].append(str(chid))
    return chid


def seed_message(
    admin: Engine,
    ids: dict[str, list[str]],
    tid: uuid.UUID,
    chid: uuid.UUID,
    cid: uuid.UUID,
    body: str,
) -> uuid.UUID:
    mid = uuid.uuid4()
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO messages (id, tenant_id, channel_account_id, contact_id, direction, "
                "body, status, sent_at, created_at) "
                "VALUES (:m, :t, :ch, :c, 'in', :b, 'received', now(), now())"
            ),
            {"m": str(mid), "t": str(tid), "ch": str(chid), "c": str(cid), "b": body},
        )
    ids["messages"].append(str(mid))
    return mid


def seed_inbox_entry(
    admin: Engine,
    ids: dict[str, list[str]],
    tid: uuid.UUID,
    chid: uuid.UUID,
    cid: uuid.UUID,
    suggested: str,
    mid: uuid.UUID | None = None,
) -> uuid.UUID:
    eid = uuid.uuid4()
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO lead_inbox (id, tenant_id, channel_account_id, contact_id, "
                "message_id, status, suggested_name, snippet, created_at) "
                "VALUES (:e, :t, :ch, :c, CAST(:m AS uuid), 'new', :sn, :sp, now())"
            ),
            {
                "e": str(eid),
                "t": str(tid),
                "ch": str(chid),
                "c": str(cid),
                "m": str(mid) if mid else None,
                "sn": suggested,
                "sp": suggested,
            },
        )
    ids["lead_inbox"].append(str(eid))
    return eid


def seed_dues(
    admin: Engine,
    ids: dict[str, list[str]],
    tid: uuid.UUID,
    uid: uuid.UUID,
    cid: uuid.UUID,
    title: str,
    total: Decimal,
) -> uuid.UUID:
    did = uuid.uuid4()
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO dues_accounts (id, tenant_id, contact_id, title, total, status, "
                "created_by) VALUES (:d, :t, :c, :ti, :v, 'open', :u)"
            ),
            {"d": str(did), "t": str(tid), "c": str(cid), "ti": title, "v": total, "u": str(uid)},
        )
    ids["dues"].append(str(did))
    return did


def seed_payment(
    admin: Engine,
    ids: dict[str, list[str]],
    tid: uuid.UUID,
    uid: uuid.UUID,
    dues_id: uuid.UUID,
    amount: Decimal,
) -> uuid.UUID:
    pid = uuid.uuid4()
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO payments (id, tenant_id, dues_account_id, amount, method, paid_at, "
                "entered_by) VALUES (:p, :t, :d, :a, 'cash', CURRENT_DATE, :u)"
            ),
            {"p": str(pid), "t": str(tid), "d": str(dues_id), "a": amount, "u": str(uid)},
        )
    return pid


def seed_import_job(
    admin: Engine,
    ids: dict[str, list[str]],
    tid: uuid.UUID,
    uid: uuid.UUID,
    row_value: str,
) -> uuid.UUID:
    jid = uuid.uuid4()
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO import_jobs (id, tenant_id, created_by, entity, status, total_rows, "
                "mapping) VALUES (:j, :t, :u, 'contact', 'mapping', 1, CAST(:m AS jsonb))"
            ),
            {
                "j": str(jid),
                "t": str(tid),
                "u": str(uid),
                # rows are dict-shaped (preview_validity does row.get(col))
                "m": '{"columns": ["name"], "rows": [{"name": "%s"}]}' % row_value,
            },
        )
    ids["import_jobs"].append(str(jid))
    return jid


def seed_import_error(
    admin: Engine, ids: dict[str, list[str]], tid: uuid.UUID, jid: uuid.UUID, raw: str
) -> uuid.UUID:
    eid = uuid.uuid4()
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO import_row_errors (id, tenant_id, import_job_id, row_number, "
                "column_name, error_code, raw_value) VALUES (:e, :t, :j, 1, 'name', "
                "'ERR_LEAKPROBE', :r)"
            ),
            {"e": str(eid), "t": str(tid), "j": str(jid), "r": raw},
        )
    ids["import_row_errors"].append(str(eid))
    return eid


def seed_file(
    admin: Engine, ids: dict[str, list[str]], tid: uuid.UUID, uid: uuid.UUID, key: str
) -> uuid.UUID:
    fid = uuid.uuid4()
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO files (id, tenant_id, uploader_id, kind, mime, size_bytes, "
                "storage_key) VALUES (:f, :t, :u, 'attachment', 'text/plain', 11, :k)"
            ),
            {"f": str(fid), "t": str(tid), "u": str(uid), "k": key},
        )
    ids["files"].append(str(fid))
    return fid


def seed_view(
    admin: Engine, ids: dict[str, list[str]], tid: uuid.UUID, uid: uuid.UUID, name: str
) -> uuid.UUID:
    vid = uuid.uuid4()
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO saved_views (id, tenant_id, user_id, name, entity_type, query) "
                "VALUES (:v, :t, :u, :n, 'contacts', CAST(:q AS jsonb))"
            ),
            {"v": str(vid), "t": str(tid), "u": str(uid), "n": name, "q": '{"q": []}'},
        )
    ids["views"].append(str(vid))
    return vid


def seed_invoice(
    admin: Engine, ids: dict[str, list[str]], tid: uuid.UUID, amount: Decimal
) -> uuid.UUID:
    iid = uuid.uuid4()
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO invoices (id, tenant_id, amount, provider, status) "
                "VALUES (:i, :t, :a, 'manual', 'pending')"
            ),
            {"i": str(iid), "t": str(tid), "a": amount},
        )
    ids["invoices"].append(str(iid))
    return iid


def seed_audit(
    admin: Engine,
    ids: dict[str, list[str]],
    tid: uuid.UUID,
    uid: uuid.UUID,
    action: str,
    entity: str,
) -> uuid.UUID:
    # not registered: audit_logs is swept tenant-wide (memberships key)
    aid = uuid.uuid4()
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO audit_logs (id, tenant_id, actor_id, actor_type, action, entity) "
                "VALUES (:a, :t, :u, 'user', :ac, :e)"
            ),
            {"a": str(aid), "t": str(tid), "u": str(uid), "ac": action, "e": entity},
        )
    return aid


def row_snapshot(admin: Engine, table: str, row_id: str) -> dict[str, Any]:
    """Full row via the admin engine — the byte-unchanged witness."""
    with admin.connect() as conn:
        row = conn.execute(
            text(f"SELECT * FROM {table} WHERE id = :i"), {"i": row_id}  # noqa: S608 (test fixture)
        ).mappings().first()
    assert row is not None, f"{table}/{row_id} vanished before the unchanged check"
    return dict(row)


def count_where(admin: Engine, table: str, where: str, params: dict[str, Any]) -> int:
    with admin.connect() as conn:
        return int(
            conn.execute(text(f"SELECT count(*) FROM {table} WHERE {where}"), params).scalar()
        )
