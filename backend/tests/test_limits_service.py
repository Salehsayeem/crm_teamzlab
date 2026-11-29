"""P2.9 plan limits (BRS §6, FR-902/904) — cap/trial tables (local TDD) +
server-side enforcement in contact/pipeline creation and the import worker
(DB tests; R-P06 — they run locally against PG18 via backend/.env).

Rulings:
- R-E1  trial ⇒ Pro caps for all three resources (FR-904: "14 days Pro features").
- R-E2  pipeline cap = Free only (BRS §6 lists 1 pipeline on Free; paid tiers silent → unlimited).
- R-E3  contacts: Free 250, Starter+ unlimited (BRS §6 "unlimited contacts" on Starter).
- R-E4  unknown plan string ⇒ Free caps (deny-safe, matches the P1.6 stub).
- R-E5  counts are live rows: contacts deleted_at IS NULL, pipelines archived_at IS NULL.
- R-E6  import rows past the remaining cap fail per-row (0-silent-loss accounting holds).
- R-E7  counts cached 60s via the TTL store — cap decisions may lag by ≤60s.
"""

import asyncio
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import text

from app.core.responses import ApiError
from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

NOW = datetime(2026, 11, 29, tzinfo=timezone.utc)

# --- trial logic (FR-904) ---------------------------------------------------

TRIAL_CASES = [
    # (trial_ends_at, now, active) — boundary: the expiry instant ends it
    (None, NOW, False),
    (NOW - timedelta(days=1), NOW, False),
    (NOW + timedelta(days=1), NOW, True),
    (NOW, NOW, False),
]


@pytest.mark.parametrize(("ends", "now", "expected"), TRIAL_CASES)
def test_trial_active(ends: datetime | None, now: datetime, expected: bool) -> None:
    from app.services.limits_service import trial_active

    assert trial_active(ends, now) is expected


def test_trial_active_defaults_to_clock() -> None:
    from app.services.limits_service import trial_active

    assert trial_active(datetime.now(timezone.utc) + timedelta(hours=1)) is True


# --- effective plan (trial ⇒ Pro, R-E1) --------------------------------------

PLAN_CASES = [
    # (plan, trial_ends_at, expected)
    ("free", None, "free"),
    ("free", NOW + timedelta(days=1), "pro"),
    ("free", NOW - timedelta(days=1), "free"),
    ("starter", NOW + timedelta(days=1), "pro"),
    ("business", None, "business"),
    ("", None, "free"),
    ("mystery", None, "mystery"),  # passthrough — deny-safety lives in limit_for (R-E4)
]


@pytest.mark.parametrize(("plan", "ends", "expected"), PLAN_CASES)
def test_effective_plan(plan: str, ends: datetime | None, expected: str) -> None:
    from app.services.limits_service import effective_plan

    assert effective_plan(plan, ends, NOW) == expected


# --- caps per BRS §6 ----------------------------------------------------------

LIMIT_CASES = [
    # (plan, users, contacts, pipelines) — R-E2/R-E3: paid tiers uncapped
    ("free", 2, 250, 1),
    ("starter", 5, None, None),
    ("pro", None, None, None),
    ("business", None, None, None),
    ("mystery", 2, 250, 1),  # unknown ⇒ Free (R-E4)
]


@pytest.mark.parametrize(("plan", "users", "contacts", "pipelines"), LIMIT_CASES)
def test_limit_for(
    plan: str, users: int | None, contacts: int | None, pipelines: int | None
) -> None:
    from app.services.limits_service import limit_for

    assert limit_for(plan, "users") == users
    assert limit_for(plan, "contacts") == contacts
    assert limit_for(plan, "pipelines") == pipelines


def test_trial_unlocks_paid_caps() -> None:
    from app.services.limits_service import effective_plan, limit_for

    plan = effective_plan("free", NOW + timedelta(days=1), NOW)
    assert limit_for(plan, "pipelines") is None
    assert limit_for(plan, "contacts") is None


def test_can_add_user_uses_limits_table() -> None:
    from app.services.limits_service import effective_plan
    from app.services.members_service import can_add_user

    assert can_add_user(effective_plan("free", NOW + timedelta(days=1), NOW), 99) is True
    assert can_add_user("free", 2) is False
    assert can_add_user("starter", 5) is False
    assert can_add_user("mystery", 2) is False


# --- 60s count cache over the TTL store (R-E7) --------------------------------


@pytest.fixture()
def fresh_cache(monkeypatch: pytest.MonkeyPatch):  # type: ignore[name-defined]
    import app.core.stores as stores_mod
    from app.services import limits_service

    store = stores_mod.InMemoryTTLStore()
    limits_service._cache.clear()
    monkeypatch.setattr(limits_service, "get_ttl_store", lambda: store)
    yield store
    limits_service._cache.clear()


def test_cached_count_fetches_once_per_window(fresh_cache, monkeypatch: pytest.MonkeyPatch) -> None:
    import app.core.stores as stores_mod
    from app.services.limits_service import CACHE_TTL, cached_count

    clock = {"v": 1000.0}
    monkeypatch.setattr(stores_mod.time, "monotonic", lambda: clock["v"])
    calls: list[int] = []

    async def fetch() -> int:
        calls.append(1)
        return 42

    async def scenario() -> None:
        assert await cached_count("k", fetch) == 42
        assert await cached_count("k", fetch) == 42  # inside the window → cached
        assert len(calls) == 1
        clock["v"] += CACHE_TTL + 1  # window expired → recompute
        assert await cached_count("k", fetch) == 42
        assert len(calls) == 2

    asyncio.run(scenario())


def test_cached_count_keys_are_independent(fresh_cache) -> None:
    from app.services.limits_service import cached_count

    async def fetch_a() -> int:
        return 1

    async def fetch_b() -> int:
        return 2

    async def scenario() -> None:
        assert await cached_count("a", fetch_a) == 1
        assert await cached_count("b", fetch_b) == 2

    asyncio.run(scenario())


# --- DB enforcement (R-P06: local PG18 via backend/.env) ----------------------

WS = "44444444-4444-4444-8444-444444444444"
WS_S = WS
UID = "55555555-5555-4555-8555-555555555555"
UID2 = "55555555-5555-4555-8555-555555555556"
UID_S = UID


@pytest.fixture()
def limits_db(migrated_db, pg_engines, fresh_cache):  # noqa: F811
    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(
            text("INSERT INTO workspaces (id, name) VALUES (:i, 'W')"),
            {"i": WS_S},
        )
        conn.execute(
            text("INSERT INTO users (id, phone) VALUES (:u, '+8801790000001')"),
            {"u": UID_S},
        )
        conn.execute(
            text("INSERT INTO users (id, phone) VALUES (:u2, '+8801790000002')"),
            {"u2": UID2},
        )
        conn.execute(
            text(
                "INSERT INTO user_memberships (tenant_id, user_id, role, joined_at) "
                "VALUES (:t, :u, 'owner', now())"
            ),
            {"t": WS_S, "u": UID_S},
        )
    yield admin
    with admin.begin() as conn:
        for table in (
            "import_row_errors",
            "import_jobs",
            "contacts",
            "stages",
            "pipelines",
            "user_memberships",
            "users",
            "workspaces",
        ):
            conn.execute(text(f"DELETE FROM {table}"))


def _scoped(app_engine, tid: str, coro_fn):
    from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

    async def scenario():
        engine = create_async_engine(app_engine.url.render_as_string(hide_password=False))
        try:
            async with AsyncSession(engine) as session:
                async with session.begin():
                    await session.execute(text(f"SET LOCAL app.tenant_id = '{tid}'"))
                    return await coro_fn(session)
        finally:
            await engine.dispose()

    return asyncio.run(scenario())


def _seed_contacts(admin, n: int) -> None:
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO contacts (id, tenant_id, name, created_by) "
                "SELECT gen_random_uuid(), :t, 'c' || g, :u FROM generate_series(1, :n) g"
            ),
            {"t": WS_S, "u": UID_S, "n": n},
        )


def test_contact_cap_enforced_then_trial_unlocks(limits_db, pg_engines) -> None:  # noqa: F811
    from app.services import contacts_service

    admin, app = pg_engines
    _seed_contacts(admin, 250)  # Free cap (R-E3)

    async def create(session):
        return await contacts_service.create_contact(
            session, uuid.UUID(WS_S), {"name": "X"}, uuid.UUID(UID_S)
        )

    with pytest.raises(ApiError) as ei:
        _scoped(app, WS_S, create)
    assert (ei.value.code, ei.value.status) == ("ERR_CONTACT_LIMIT", 403)

    with admin.begin() as conn:
        conn.execute(
            text("UPDATE workspaces SET trial_ends_at = now() + interval '1 hour' WHERE id = :t"),
            {"t": WS_S},
        )
    created = _scoped(app, WS_S, create)  # R-E1: trial ⇒ Pro ⇒ unlimited
    assert created["name"] == "X"

    with admin.begin() as conn:
        conn.execute(
            text("UPDATE workspaces SET trial_ends_at = now() - interval '1 hour' WHERE id = :t"),
            {"t": WS_S},
        )
    with pytest.raises(ApiError) as ei:
        _scoped(app, WS_S, create)  # expired trial ⇒ Free cap again
    assert ei.value.code == "ERR_CONTACT_LIMIT"


def test_pipeline_cap_enforced_rename_unaffected(limits_db, pg_engines) -> None:  # noqa: F811
    from app.services import deals_service

    admin, app = pg_engines
    with admin.begin() as conn:
        conn.execute(
            text("INSERT INTO pipelines (id, tenant_id, name, position) VALUES (:p, :t, 'P1', 0)"),
            {"p": "66666666-6666-4666-8666-666666666661", "t": WS_S},
        )

    async def create(session):
        return await deals_service.create_pipeline(
            session, uuid.UUID(WS_S), "P2",
            [{"name": "New", "probability": 10}, {"name": "Won", "probability": 100},
             {"name": "Lost", "probability": 0}],
        )

    with pytest.raises(ApiError) as ei:
        _scoped(app, WS_S, create)
    assert (ei.value.code, ei.value.status) == ("ERR_PIPELINE_LIMIT", 403)

    async def rename(session):
        return await deals_service.rename_pipeline(
            session, uuid.UUID(WS_S),
            uuid.UUID("66666666-6666-4666-8666-666666666661"), "P1 renamed",
        )

    assert _scoped(app, WS_S, rename)["name"] == "P1 renamed"


def test_pipeline_trial_allows_second(limits_db, pg_engines) -> None:  # noqa: F811
    from app.services import deals_service

    admin, app = pg_engines
    with admin.begin() as conn:
        conn.execute(
            text("UPDATE workspaces SET trial_ends_at = now() + interval '1 hour' WHERE id = :t"),
            {"t": WS_S},
        )

    async def create(session):
        return await deals_service.create_pipeline(
            session, uuid.UUID(WS_S), "P1",
            [{"name": "New", "probability": 10}, {"name": "Won", "probability": 100},
             {"name": "Lost", "probability": 0}],
        )

    assert _scoped(app, WS_S, create)["name"] == "P1"


def test_invite_seat_cap_and_trial(limits_db, pg_engines) -> None:  # noqa: F811
    from app.services import members_service

    admin, app = pg_engines
    with admin.begin() as conn:  # second member fills the Free seat cap (2)
        conn.execute(
            text(
                "INSERT INTO user_memberships (tenant_id, user_id, role, joined_at) "
                "VALUES (:t, :u2, 'member', now())"
            ),
            {"t": WS_S, "u2": UID2},
        )

    async def invite(session):
        return await members_service.invite(
            session, uuid.UUID(WS_S), "+8801790000009", "member"
        )

    with pytest.raises(ApiError) as ei:
        _scoped(app, WS_S, invite)
    assert (ei.value.code, ei.value.status) == ("ERR_SEAT_LIMIT", 403)

    with admin.begin() as conn:
        conn.execute(
            text("UPDATE workspaces SET trial_ends_at = now() + interval '1 hour' WHERE id = :t"),
            {"t": WS_S},
        )
    assert "invite_token" in _scoped(app, WS_S, invite)  # trial ⇒ Pro ⇒ unlimited seats


def _run_import_scoped(app_engine, job_id: str, rows: list[dict[str, str]]) -> None:
    from sqlalchemy import create_engine
    from sqlalchemy.orm import Session

    from app.services import contacts_service

    engine = create_engine(app_engine.url.render_as_string(hide_password=False))
    try:
        with Session(engine) as session:
            with session.begin():
                session.execute(text(f"SET LOCAL app.tenant_id = '{WS_S}'"))
                contacts_service.run_import(
                    session, uuid.UUID(WS_S), uuid.UUID(job_id), rows,
                    {"name": "name"},
                )
    finally:
        engine.dispose()


def _seed_import_job(admin, job_id: str, total_rows: int) -> None:
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO import_jobs (id, tenant_id, created_by, entity, status, "
                "total_rows, mapping) VALUES (:j, :t, :u, 'contact', 'pending', :n, "
                "CAST(:m AS jsonb))"
            ),
            {"j": job_id, "t": WS_S, "u": UID_S, "n": total_rows,
             "m": '{"columns": ["name"], "map": {"name": "name"}}'},
        )


def _job_counts(admin, job_id: str) -> tuple[int, int, int]:
    with admin.begin() as conn:
        row = conn.execute(
            text("SELECT imported_rows, skipped_rows, failed_rows FROM import_jobs WHERE id = :j"),
            {"j": job_id},
        ).one()
    return int(row[0]), int(row[1]), int(row[2])


def _job_error_codes(admin, job_id: str) -> list[str]:
    with admin.begin() as conn:
        codes = conn.execute(
            text(
                "SELECT error_code FROM import_row_errors WHERE import_job_id = :j "
                "ORDER BY row_number"
            ),
            {"j": job_id},
        ).scalars().all()
    return list(codes)


def test_import_cap_fails_rows_beyond_free_limit(limits_db, pg_engines) -> None:  # noqa: F811
    admin, app = pg_engines
    _seed_contacts(admin, 250)
    job = "77777777-7777-4777-8777-777777777771"
    _seed_import_job(admin, job, 3)

    _run_import_scoped(
        app, job,
        [{"name": "A"}, {"name": "B"}, {"name": "C"}],
    )

    assert _job_counts(admin, job) == (0, 0, 3)  # R-E6: per-row fails, accounting holds
    assert _job_error_codes(admin, job) == ["ERR_CONTACT_LIMIT"] * 3


def test_import_partial_cap_imports_remaining(limits_db, pg_engines) -> None:  # noqa: F811
    admin, app = pg_engines
    _seed_contacts(admin, 249)  # one slot left under the Free cap
    job = "77777777-7777-4777-8777-777777777772"
    _seed_import_job(admin, job, 3)

    _run_import_scoped(
        app, job,
        [{"name": "A"}, {"name": "B"}, {"name": "C"}],
    )

    assert _job_counts(admin, job) == (1, 0, 2)
    assert _job_error_codes(admin, job) == ["ERR_CONTACT_LIMIT", "ERR_CONTACT_LIMIT"]
    with admin.begin() as conn:
        n = conn.execute(
            text("SELECT count(*) FROM contacts WHERE tenant_id = :t AND deleted_at IS NULL"),
            {"t": WS_S},
        ).scalar()
    assert int(n) == 250  # cap is exact after the import


def test_import_unlimited_plan_ignores_cap(limits_db, pg_engines) -> None:  # noqa: F811
    admin, app = pg_engines
    with admin.begin() as conn:
        conn.execute(text("UPDATE workspaces SET plan = 'starter' WHERE id = :t"), {"t": WS_S})
    _seed_contacts(admin, 250)  # over the Free cap, irrelevant on Starter
    job = "77777777-7777-4777-8777-777777777773"
    _seed_import_job(admin, job, 1)

    _run_import_scoped(app, job, [{"name": "A"}])

    assert _job_counts(admin, job) == (1, 0, 0)
    assert _job_error_codes(admin, job) == []
