"""P2.15 audit service spec — insert-only writes that never break the primary
operation (R-H1), hook coverage for delete/export/role-change/deactivate and
the impersonation stub, keyset pagination. Pure decisions run locally; DB
behaviors run against real PG18 via migrated_db (R-P06; backend/.env carries
the TEST URLs locally). The login-flow audit assertion lives in
test_auth_logic.py per the task split."""

import os
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import text
from sqlalchemy.exc import ProgrammingError

from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

TENANT_A = "11111111-1111-4111-8111-111111111111"
TENANT_B = "22222222-2222-4222-8222-222222222222"
USER_A = "33333333-3333-4333-8333-333333333333"
MEMBER = "44444444-4444-4444-8444-444444444444"
CONTACT_A = "55555555-5555-4555-8555-555555555555"
PHONE_A = "+8801700000001"
IP_A = "203.0.113.9"


def _db_env() -> None:
    os.environ["DATABASE_URL"] = os.environ["TEST_DATABASE_URL"]
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    from app.core.config import get_settings
    from app.db.session import reset_engines

    get_settings.cache_clear()
    reset_engines()


def _db_teardown() -> None:
    os.environ.pop("DATABASE_URL", None)
    os.environ.pop("APP_DATABASE_URL", None)
    from app.core.config import get_settings
    from app.db.session import reset_engines

    get_settings.cache_clear()
    reset_engines()


@pytest.fixture()
def audit_seed(migrated_db, pg_engines):  # noqa: F811
    admin, _app = pg_engines
    _db_env()
    with admin.begin() as conn:
        conn.execute(text("DELETE FROM audit_logs"))
        conn.execute(
            text(
                "INSERT INTO workspaces (id, name) VALUES (:a, 'A'), (:b, 'B') "
                "ON CONFLICT (id) DO NOTHING"
            ),
            {"a": TENANT_A, "b": TENANT_B},
        )
        conn.execute(
            text(
                "INSERT INTO users (id, phone) VALUES (:u, :p), (:o, :p2) "
                "ON CONFLICT (id) DO NOTHING"
            ),
            {"u": USER_A, "p": PHONE_A, "o": MEMBER, "p2": "+8801700000002"},
        )
        conn.execute(
            text(
                "INSERT INTO user_memberships (tenant_id, user_id, role, joined_at) "
                "VALUES (:a, :u, 'owner', now()), (:a, :o, 'member', now()) "
                "ON CONFLICT DO NOTHING"
            ),
            {"a": TENANT_A, "u": USER_A, "o": MEMBER},
        )
        conn.execute(
            text(
                "INSERT INTO contacts (id, tenant_id, name, primary_phone, custom, created_by) "
                "VALUES (:c, :a, 'Rahim', :p, '{}', :u) ON CONFLICT (id) DO NOTHING"
            ),
            {"c": CONTACT_A, "a": TENANT_A, "p": PHONE_A, "u": USER_A},
        )
    yield
    with admin.begin() as conn:
        for stmt in (
            "DELETE FROM audit_logs",
            "DELETE FROM otp_codes",
            "DELETE FROM contacts",
            "DELETE FROM user_memberships",
            "DELETE FROM users",
            "DELETE FROM workspaces",
        ):
            conn.execute(text(stmt))
    _db_teardown()


def _scoped(coro_fn):
    """Run `coro_fn(session)` in one app-role transaction with the tenant GUC
    set — the service-level equivalent of the tenant_session dependency."""
    import asyncio

    async def run():
        from app.core.tenant import tenant_guc_sql
        from app.db.session import SessionLocal

        async with SessionLocal() as session:
            async with session.begin():
                await session.execute(text(tenant_guc_sql(uuid.UUID(TENANT_A))))
                return await coro_fn(session)

    return asyncio.run(run())


# ---------------------------------------------------------------------------
# Model + registry (pure)
# ---------------------------------------------------------------------------


def test_audit_log_model_in_metadata() -> None:
    import app.models.audit  # noqa: F401 — registers on Base.metadata
    from app.db.base import Base

    t = Base.metadata.tables["audit_logs"]
    assert t.columns["actor_id"].nullable is True  # system events have no actor
    assert t.columns["entity_id"].nullable is True
    assert t.columns["ip"].nullable is True
    assert t.columns["created_at"].nullable is False


def test_audit_logs_in_tenant_tables_registry() -> None:
    import app.models.audit  # noqa: F401
    from app.db.rls import TENANT_TABLES

    assert "audit_logs" in TENANT_TABLES


# ---------------------------------------------------------------------------
# parse_ip + page clamp (pure, table-driven)
# ---------------------------------------------------------------------------

IP_CASES = [
    ("203.0.113.9", "203.0.113.9"),
    (" 203.0.113.9 ", "203.0.113.9"),
    ("2001:db8::1", "2001:db8::1"),
    ("testclient", None),  # TestClient source host — inet rejects junk (R-H2)
    ("unknown", None),
    ("1.2.3.4.5", None),
    (None, None),
    ("", None),
]


@pytest.mark.parametrize(("raw", "expected"), IP_CASES)
def test_parse_ip(raw: str | None, expected: str | None) -> None:
    from app.services.audit_service import parse_ip

    assert parse_ip(raw) == expected


LIMIT_CASES = [
    (500, 200),  # hard cap ≤200 (P2.15)
    (200, 200),
    (2, 2),
    (None, 50),  # default page
]


@pytest.mark.parametrize(("limit", "expected"), LIMIT_CASES)
def test_page_limit_clamped(limit: int | None, expected: int) -> None:
    from app.services.audit_service import page_limit

    assert page_limit(limit) == expected


# ---------------------------------------------------------------------------
# log(): insert-only, failure-isolated (DB)
# ---------------------------------------------------------------------------


def test_log_writes_row(audit_seed, pg_engines):  # noqa: F811
    from app.services import audit_service

    async def scenario(session):
        await audit_service.log(
            session,
            uuid.UUID(TENANT_A),
            "contact.delete",
            actor_id=uuid.UUID(USER_A),
            entity="contact",
            entity_id=uuid.UUID(CONTACT_A),
            diff={"deleted": True},
            ip=IP_A,
        )

    _scoped(scenario)
    admin, _app = pg_engines
    with admin.connect() as conn:
        row = conn.execute(
            text("SELECT actor_id, actor_type, entity, entity_id, diff, ip FROM audit_logs")
        ).one()
    assert str(row[0]) == USER_A
    assert row[1] == "user"
    assert row[2] == "contact"
    assert str(row[3]) == CONTACT_A
    assert row[4] == {"deleted": True}
    assert str(row[5]) == IP_A  # psycopg surfaces inet as IPv4Address


def test_log_failure_never_breaks_primary_op(audit_seed, pg_engines):  # noqa: F811
    """R-H1: a rejected audit write rolls back its savepoint only — the
    transaction stays usable and the good event still lands."""
    from app.services import audit_service

    async def scenario(session):
        # actor_type violates the CHECK; >60-char action violates varchar —
        # both must be swallowed by the service, never raised into the caller
        await audit_service.log(
            session, uuid.UUID(TENANT_A), "auth.login", actor_type="bogus"
        )
        await audit_service.log(session, uuid.UUID(TENANT_A), "auth.login" + "x" * 60)
        await audit_service.log(
            session, uuid.UUID(TENANT_A), "auth.login", actor_id=uuid.UUID(USER_A)
        )

    _scoped(scenario)
    admin, _app = pg_engines
    with admin.connect() as conn:
        rows = conn.execute(text("SELECT action FROM audit_logs")).fetchall()
    assert [r[0] for r in rows] == ["auth.login"]


def test_runtime_role_cannot_update_or_delete_audit(audit_seed, pg_engines):  # noqa: F811
    """05_Schema §2: audit_logs is insert-only — bikri_app holds no
    UPDATE/DELETE grant (revoked in 0011, right after creation)."""
    admin, app_engine = pg_engines
    with admin.begin() as conn:
        conn.execute(text(f"SET LOCAL app.tenant_id = '{TENANT_A}'"))
        conn.execute(
            text(
                "INSERT INTO audit_logs (id, tenant_id, action) "
                "VALUES (gen_random_uuid(), :t, 'seed.row')"
            ),
            {"t": TENANT_A},
        )
    with app_engine.connect() as conn:
        with conn.begin():
            conn.execute(text(f"SET LOCAL app.tenant_id = '{TENANT_A}'"))
            with pytest.raises(ProgrammingError):
                conn.execute(text("UPDATE audit_logs SET action = 'tampered'"))
        with conn.begin():
            conn.execute(text(f"SET LOCAL app.tenant_id = '{TENANT_A}'"))
            with pytest.raises(ProgrammingError):
                conn.execute(text("DELETE FROM audit_logs"))


# ---------------------------------------------------------------------------
# Hooks: contact delete / export / members role-change + deactivate (DB)
# ---------------------------------------------------------------------------


def test_soft_delete_writes_contact_delete_audit(audit_seed, pg_engines):  # noqa: F811
    from app.services import contacts_service

    async def scenario(session):
        return await contacts_service.soft_delete_contact(
            session,
            uuid.UUID(TENANT_A),
            uuid.UUID(CONTACT_A),
            actor_id=uuid.UUID(USER_A),
            ip=IP_A,
        )

    result = _scoped(scenario)
    assert result == {"id": CONTACT_A, "deleted": True}
    admin, _app = pg_engines
    with admin.connect() as conn:
        row = conn.execute(
            text("SELECT action, entity, entity_id, actor_id, ip FROM audit_logs")
        ).one()
        deleted = conn.execute(
            text("SELECT deleted_at FROM contacts WHERE id = :c"), {"c": CONTACT_A}
        ).scalar()
    assert row[0] == "contact.delete"
    assert row[1] == "contact"
    assert str(row[2]) == CONTACT_A
    assert str(row[3]) == USER_A
    assert str(row[4]) == IP_A  # psycopg surfaces inet as IPv4Address
    assert deleted is not None


def test_export_writes_export_run_audit(audit_seed, pg_engines):  # noqa: F811
    from app.services import contacts_service

    async def scenario(session):
        csv_text, _next = await contacts_service.export_page(
            session, uuid.UUID(TENANT_A), actor_id=uuid.UUID(USER_A), ip=IP_A
        )
        assert "Rahim" in csv_text

    _scoped(scenario)
    admin, _app = pg_engines
    with admin.connect() as conn:
        row = conn.execute(text("SELECT action, diff, actor_id, ip FROM audit_logs")).one()
    assert row[0] == "export.run"
    assert row[1] == {"rows": 1}
    assert str(row[2]) == USER_A
    assert str(row[3]) == IP_A  # psycopg surfaces inet as IPv4Address


def test_change_role_writes_audit(audit_seed, pg_engines):  # noqa: F811
    from app.services import members_service

    admin, _app = pg_engines
    with admin.connect() as conn:
        mid = conn.execute(
            text("SELECT id FROM user_memberships WHERE user_id = :u"), {"u": MEMBER}
        ).scalar()

    async def scenario(session):
        return await members_service.change_role(
            session, uuid.UUID(TENANT_A), mid, "admin", actor_id=uuid.UUID(USER_A)
        )

    _scoped(scenario)
    with admin.connect() as conn:
        row = conn.execute(
            text("SELECT action, entity, entity_id, diff, actor_id FROM audit_logs")
        ).one()
    assert row[0] == "member.role_change"
    assert row[1] == "membership"
    assert str(row[2]) == str(mid)
    assert row[3] == {"from": "member", "to": "admin"}
    assert str(row[4]) == USER_A


def test_deactivate_writes_audit(audit_seed, pg_engines):  # noqa: F811
    from app.services import members_service

    admin, _app = pg_engines
    with admin.connect() as conn:
        mid = conn.execute(
            text("SELECT id FROM user_memberships WHERE user_id = :u"), {"u": MEMBER}
        ).scalar()

    async def scenario(session):
        return await members_service.deactivate(
            session, uuid.UUID(TENANT_A), mid, actor_id=uuid.UUID(USER_A)
        )

    _scoped(scenario)
    with admin.connect() as conn:
        row = conn.execute(text("SELECT action, diff, actor_id FROM audit_logs")).one()
    assert row[0] == "member.deactivate"
    assert row[1] == {"role": "member"}
    assert str(row[2]) == USER_A


def test_impersonation_stub_writes_staff_event(audit_seed, pg_engines):  # noqa: F811
    from app.services import audit_service

    async def scenario(session):
        await audit_service.log_impersonation_start(
            session,
            tenant_id=uuid.UUID(TENANT_A),
            staff_user_id=uuid.UUID(USER_A),
            target_user_id=uuid.UUID(MEMBER),
            ip=IP_A,
        )

    _scoped(scenario)
    admin, _app = pg_engines
    with admin.connect() as conn:
        row = conn.execute(
            text("SELECT action, actor_type, entity, entity_id FROM audit_logs")
        ).one()
    assert row[0] == "impersonation.start"
    assert row[1] == "staff"
    assert row[2] == "user"
    assert str(row[3]) == MEMBER


# ---------------------------------------------------------------------------
# list_events: keyset pagination + tenant scoping + action filter (DB)
# ---------------------------------------------------------------------------


def _seed_events(admin) -> None:
    base = datetime(2026, 11, 29, 12, 0, tzinfo=timezone.utc)
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO workspaces (id, name) VALUES (:a, 'A'), (:b, 'B') "
                "ON CONFLICT (id) DO NOTHING"
            ),
            {"a": TENANT_A, "b": TENANT_B},
        )
        for i, action in enumerate(("auth.login", "export.run", "contact.delete")):
            conn.execute(
                text(
                    "INSERT INTO audit_logs (id, tenant_id, action, created_at) "
                    "VALUES (gen_random_uuid(), :t, :a, :ts)"
                ),
                {"t": TENANT_A, "a": action, "ts": base + timedelta(minutes=i)},
            )
        conn.execute(
            text(
                "INSERT INTO audit_logs (id, tenant_id, action, created_at) "
                "VALUES (gen_random_uuid(), :b, 'auth.login', :ts)"
            ),
            {"b": TENANT_B, "ts": base + timedelta(minutes=9)},
        )


def test_list_events_pagination_newest_first(audit_seed, pg_engines):  # noqa: F811
    from app.services import audit_service

    _seed_events(pg_engines[0])

    async def page1(session):
        return await audit_service.list_events(session, uuid.UUID(TENANT_A), limit=2)

    p1 = _scoped(page1)
    assert [i["action"] for i in p1["items"]] == ["contact.delete", "export.run"]
    assert p1["next_cursor"] is not None

    async def page2(session):
        return await audit_service.list_events(
            session, uuid.UUID(TENANT_A), limit=2, cursor=p1["next_cursor"]
        )

    p2 = _scoped(page2)
    assert [i["action"] for i in p2["items"]] == ["auth.login"]
    assert p2["next_cursor"] is None


def test_list_events_action_filter_and_tenant_scope(audit_seed, pg_engines):  # noqa: F811
    from app.services import audit_service

    _seed_events(pg_engines[0])

    async def filtered(session):
        return await audit_service.list_events(
            session, uuid.UUID(TENANT_A), action="auth.login"
        )

    items = _scoped(filtered)["items"]
    # tenant B's auth.login row must not leak (GUC + WHERE tenant_id both apply)
    assert [i["action"] for i in items] == ["auth.login"]
    assert all(i["actor_id"] is None for i in items)  # seeded without actor


def test_list_events_invalid_cursor_is_envelope_400(audit_seed) -> None:
    from app.core.responses import ApiError
    from app.services import audit_service

    async def scenario(session):
        await audit_service.list_events(
            session, uuid.UUID(TENANT_A), cursor="not-a-cursor"
        )

    with pytest.raises(ApiError) as excinfo:
        _scoped(scenario)
    assert excinfo.value.code == "ERR_INVALID_CURSOR"
