"""P2.10 activities logic — model spec (05_Schema §2), pure decisions, Today
single-query proof. DB round-trips + RLS leak proofs: CI per R-P06."""

import asyncio
import uuid
from datetime import datetime, timedelta, timezone

import pytest

from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

NOW = datetime(2026, 11, 29, 4, 0, tzinfo=timezone.utc)  # 10:00 Asia/Dhaka
TENANT = uuid.uuid4()
USER = uuid.uuid4()


# --- model spec (locked 05_Schema §2 activities) ---------------------------


def test_activities_table_and_columns():
    from app.db.base import Base

    assert "activities" in Base.metadata.tables
    cols = {c.name for c in Base.metadata.tables["activities"].columns}
    for name in (
        "id",
        "tenant_id",
        "type",
        "subject",
        "body",
        "status",
        "due_at",
        "done_at",
        "duration_sec",
        "outcome",
        "assignee_id",
        "contact_id",
        "deal_id",
        "created_by",
        "created_at",
        "updated_at",
        "deleted_at",
    ):
        assert name in cols, f"missing {name}"


def _checks() -> list[str]:
    from sqlalchemy import CheckConstraint

    from app.db.base import Base

    return [
        str(c.sqltext)
        for c in Base.metadata.tables["activities"].constraints
        if isinstance(c, CheckConstraint)
    ]


def test_activities_enum_checks():
    checks = _checks()
    assert any(
        "'task'" in s and "'call'" in s and "'note'" in s and "'meeting'" in s
        for s in checks
    ), checks
    assert any("'open'" in s and "'done'" in s for s in checks), checks


def test_activities_type_scoped_checks():
    checks = _checks()
    assert any("status IS NULL OR type = 'task'" in s for s in checks), checks
    assert any("due_at IS NULL OR type = 'task'" in s for s in checks), checks
    assert any("duration_sec IS NULL OR type = 'call'" in s for s in checks), checks
    assert any("outcome IS NULL OR type = 'call'" in s for s in checks), checks


def test_activities_contact_or_deal_check():
    assert any(
        "contact_id IS NOT NULL OR deal_id IS NOT NULL" in s for s in _checks()
    ), _checks()


def test_activities_today_partial_index():
    from app.db.base import Base

    ixes = [
        ix
        for ix in Base.metadata.tables["activities"].indexes
        if {"tenant_id", "assignee_id", "status", "due_at"}
        <= {c.name for c in ix.columns}
    ]
    assert len(ixes) == 1
    assert ixes[0].dialect_options["postgresql"]["where"] is not None


def test_activities_fks():
    from app.db.base import Base

    targets = {
        fk.parent.name: fk.target_fullname
        for fk in Base.metadata.tables["activities"].foreign_keys
    }
    assert targets["tenant_id"] == "workspaces.id"
    assert targets["assignee_id"] == "users.id"
    assert targets["created_by"] == "users.id"
    assert targets["contact_id"] == "contacts.id"
    assert targets["deal_id"] == "deals.id"


# --- pure decisions: field/type scoping ------------------------------------


@pytest.mark.parametrize(
    ("type_", "due_at", "duration_sec", "outcome", "expected"),
    [
        ("task", NOW, None, None, None),
        ("task", None, None, None, None),
        ("call", None, 300, "connected", None),
        ("note", None, None, None, None),
        ("meeting", None, None, None, None),
        ("call", NOW, None, None, "ERR_TASK_FIELDS"),
        ("note", NOW, None, None, "ERR_TASK_FIELDS"),
        ("task", None, 60, None, "ERR_CALL_FIELDS"),
        ("note", None, None, "no_answer", "ERR_CALL_FIELDS"),
        ("meeting", None, 120, None, "ERR_CALL_FIELDS"),
    ],
)
def test_validate_fields(
    type_: str,
    due_at: datetime | None,
    duration_sec: int | None,
    outcome: str | None,
    expected: str | None,
):
    from app.core.responses import ApiError
    from app.services import activities_service as svc

    if expected is None:
        svc.validate_fields(
            type_, due_at=due_at, duration_sec=duration_sec, outcome=outcome
        )
    else:
        with pytest.raises(ApiError) as ei:
            svc.validate_fields(
                type_, due_at=due_at, duration_sec=duration_sec, outcome=outcome
            )
        assert ei.value.code == expected


@pytest.mark.parametrize(
    ("contact_id", "deal_id", "expected"),
    [
        (uuid.uuid4(), None, None),
        (None, uuid.uuid4(), None),
        (uuid.uuid4(), uuid.uuid4(), None),
        (None, None, "ERR_LINK_REQUIRED"),
    ],
)
def test_validate_link(
    contact_id: uuid.UUID | None, deal_id: uuid.UUID | None, expected: str | None
):
    from app.core.responses import ApiError
    from app.services import activities_service as svc

    if expected is None:
        svc.validate_link(contact_id, deal_id)
    else:
        with pytest.raises(ApiError) as ei:
            svc.validate_link(contact_id, deal_id)
        assert ei.value.code == expected


# --- pure decisions: done/undo transitions (FR-402 one-tap Done) -----------


def test_done_undo_transition_table():
    from app.core.responses import ApiError
    from app.services import activities_service as svc

    t1 = datetime(2026, 11, 29, 5, 30, tzinfo=timezone.utc)
    assert svc.decide_done("task", "open", t1) == ("set", t1)
    # idempotent: optimistic-UI double-tap must not move done_at
    assert svc.decide_done("task", "done", t1) == ("noop", None)
    assert svc.decide_undo("task", "done") == ("set", None)
    assert svc.decide_undo("task", "open") == ("noop", None)
    for fn in (
        lambda: svc.decide_done("call", "open", t1),
        lambda: svc.decide_done("note", "done", t1),
        lambda: svc.decide_undo("meeting", "done"),
    ):
        with pytest.raises(ApiError) as ei:
            fn()
        assert ei.value.code == "ERR_NOT_TASK"


# --- Today boundary (FR-402 'due-today' in the workspace tz, Asia/Dhaka) ---


def test_day_end_dhaka_boundary():
    from app.services import activities_service as svc

    # 10:00 UTC = 16:00 Dhaka (Nov 29) → end of today = Nov 30 00:00 Dhaka
    assert svc.day_end_utc(datetime(2026, 11, 29, 10, 0, tzinfo=timezone.utc)) == (
        datetime(2026, 11, 29, 18, 0, tzinfo=timezone.utc)
    )
    # 20:00 UTC = 02:00 Dhaka (Nov 30) → end of today = Dec 1 00:00 Dhaka
    assert svc.day_end_utc(datetime(2026, 11, 29, 20, 0, tzinfo=timezone.utc)) == (
        datetime(2026, 11, 30, 18, 0, tzinfo=timezone.utc)
    )


# --- Today: ONE statement, overdue → due-today ordered (04_TRD §5) --------


def test_today_stmt_orders_overdue_first_in_one_query():
    from sqlalchemy.dialects import postgresql

    from app.db.repository import TenantRepository
    from app.services import activities_service as svc

    repo = TenantRepository(None, TENANT)  # type: ignore[arg-type]
    stmt = svc.today_stmt(repo, USER, NOW)
    flat = " ".join(str(stmt.compile(dialect=postgresql.dialect())).split())
    order_at = flat.index("ORDER BY")
    assert flat.count("ORDER BY") == 1
    order = flat[order_at:]
    # CASE (overdue rank) sorts before due_at; THEN/ELSE are bind params
    assert "CASE WHEN (activities.due_at <" in order
    assert "END, activities.due_at" in order  # ASC is the render default
    where = flat[:order_at]
    for needle in (
        "tenant_id",
        "assignee_id",
        "status",
        "due_at",
        "type",
        "deleted_at IS NULL",
    ):
        assert needle in where, needle


class _SpyResult:
    def scalars(self) -> "_SpyResult":
        return self

    def all(self) -> list:
        return []


class _SpySession:
    def __init__(self) -> None:
        self.executes = 0

    async def execute(self, _stmt: object) -> _SpyResult:
        self.executes += 1
        return _SpyResult()


def test_today_runs_exactly_one_query():
    from app.services import activities_service as svc

    spy = _SpySession()
    asyncio.run(svc.today(spy, TENANT, USER, NOW))  # type: ignore[arg-type]
    assert spy.executes == 1


# --- DB round-trips, single-statement proof, RLS leak — CI only (R-P06) ----

TENANT_A = "11111111-1111-4111-8111-111111111111"
TENANT_B = "22222222-2222-4222-8222-222222222222"
USER_S = "33333333-3333-4333-8333-333333333333"
OTHER_S = "44444444-4444-4444-8444-444444444444"
CONTACT_S = "55555555-5555-4555-8555-555555555555"
CI_NOW = datetime(2026, 11, 29, 4, 0, tzinfo=timezone.utc)  # 10:00 Dhaka

ACTIVITY_INSERT = (
    "INSERT INTO activities (id, tenant_id, type, subject, status, due_at, done_at, "
    "duration_sec, outcome, assignee_id, contact_id, deal_id, created_by) VALUES "
    "(:id, :tenant_id, :type, :subject, :status, :due_at, :done_at, :duration_sec, "
    ":outcome, :assignee_id, :contact_id, :deal_id, :created_by)"
)


def _act(aid: str, **kw) -> dict:
    row = {
        "id": aid,
        "tenant_id": TENANT_A,
        "type": "task",
        "subject": kw.pop("subject", "s"),
        "status": "open",
        "due_at": None,
        "done_at": None,
        "duration_sec": None,
        "outcome": None,
        "assignee_id": USER_S,
        "contact_id": CONTACT_S,
        "deal_id": None,
        "created_by": USER_S,
    }
    row.update(kw)
    return row


@pytest.fixture()
def activities_db(migrated_db, pg_engines):  # noqa: F811
    admin, _app = pg_engines
    rows = [
        _act("aaaaaaaa-0000-4000-8000-000000000001", due_at=CI_NOW - timedelta(days=2)),
        _act("aaaaaaaa-0000-4000-8000-000000000002", due_at=CI_NOW - timedelta(days=1)),
        _act("aaaaaaaa-0000-4000-8000-000000000003", due_at=CI_NOW + timedelta(hours=1)),
        _act("aaaaaaaa-0000-4000-8000-000000000004", due_at=CI_NOW + timedelta(hours=2)),
        _act("aaaaaaaa-0000-4000-8000-000000000005", due_at=CI_NOW + timedelta(days=3)),
        _act(
            "aaaaaaaa-0000-4000-8000-000000000006",
            due_at=CI_NOW + timedelta(hours=1),
            status="done",
            done_at=CI_NOW - timedelta(hours=1),
        ),
        _act(
            "aaaaaaaa-0000-4000-8000-000000000007",
            due_at=CI_NOW + timedelta(hours=1),
            assignee_id=OTHER_S,
        ),
        _act(
            "aaaaaaaa-0000-4000-8000-000000000008",
            type="call",
            status=None,
            duration_sec=120,
            outcome="connected",
        ),
    ]
    with admin.begin() as conn:
        from sqlalchemy import text

        conn.execute(
            text("INSERT INTO workspaces (id, name) VALUES (:a, 'A'), (:b, 'B')"),
            {"a": TENANT_A, "b": TENANT_B},
        )
        conn.execute(
            text("INSERT INTO users (id, phone) VALUES (:u, :p), (:o, :p2)"),
            {"u": USER_S, "p": "+8801700000001", "o": OTHER_S, "p2": "+8801700000002"},
        )
        conn.execute(
            text(
                "INSERT INTO contacts (id, tenant_id, name, created_by) "
                "VALUES (:c, :a, 'C', :u)"
            ),
            {"c": CONTACT_S, "a": TENANT_A, "u": USER_S},
        )
        conn.execute(text(ACTIVITY_INSERT), rows)
    yield rows
    with admin.begin() as conn:
        from sqlalchemy import text

        conn.execute(text("DELETE FROM activities"))
        conn.execute(text("DELETE FROM contacts"))
        conn.execute(text("DELETE FROM users"))
        conn.execute(text("DELETE FROM workspaces"))


def test_today_roundtrip_order_and_sections(activities_db, pg_engines):  # noqa: F811
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

    from app.services import activities_service as svc

    _admin, app_engine = pg_engines

    async def scenario() -> list[dict]:
        engine = create_async_engine(app_engine.url.render_as_string(hide_password=False))
        try:
            async with AsyncSession(engine) as session:
                async with session.begin():
                    await session.execute(
                        text(f"SET LOCAL app.tenant_id = '{TENANT_A}'")
                    )
                    return await svc.today(
                        session, uuid.UUID(TENANT_A), uuid.UUID(USER_S), CI_NOW
                    )
        finally:
            await engine.dispose()

    data = asyncio.run(scenario())
    assert [d["id"][-1] for d in data] == ["1", "2", "3", "4"]
    assert [d["overdue"] for d in data] == [True, True, False, False]
    assert all(d["type"] == "task" and d["status"] == "open" for d in data)


def test_today_single_statement_against_pg(activities_db, pg_engines):  # noqa: F811
    from sqlalchemy import event, text
    from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

    from app.services import activities_service as svc

    _admin, app_engine = pg_engines
    seen: list[str] = []

    def _count(_conn, _cursor, statement, _params, _ctx, _many) -> None:
        seen.append(statement)

    async def scenario() -> int:
        engine = create_async_engine(app_engine.url.render_as_string(hide_password=False))
        event.listen(engine.sync_engine, "before_cursor_execute", _count)
        try:
            async with AsyncSession(engine) as session:
                async with session.begin():
                    await session.execute(
                        text(f"SET LOCAL app.tenant_id = '{TENANT_A}'")
                    )
                    seen.clear()
                    await svc.today(
                        session, uuid.UUID(TENANT_A), uuid.UUID(USER_S), CI_NOW
                    )
                    return len(seen)
        finally:
            event.remove(engine.sync_engine, "before_cursor_execute", _count)
            await engine.dispose()

    assert asyncio.run(scenario()) == 1


def test_activity_lifecycle_roundtrip(activities_db, pg_engines):  # noqa: F811
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

    from app.core.responses import ApiError
    from app.services import activities_service as svc
    from app.services.activities_service import ActivityIn

    _admin, app_engine = pg_engines

    async def scenario() -> None:
        engine = create_async_engine(app_engine.url.render_as_string(hide_password=False))
        try:
            async with AsyncSession(engine) as session:
                async with session.begin():
                    await session.execute(
                        text(f"SET LOCAL app.tenant_id = '{TENANT_A}'")
                    )
                    tid, uid = uuid.UUID(TENANT_A), uuid.UUID(USER_S)
                    payload = ActivityIn(
                        type="task",
                        subject="follow up",
                        due_at=CI_NOW + timedelta(hours=3),
                        contact_id=uuid.UUID(CONTACT_S),
                    )
                    created = await svc.create(session, tid, uid, payload)
                    assert created["status"] == "open"
                    cid = uuid.UUID(created["id"])
                    done = await svc.done(session, tid, cid)
                    assert done["status"] == "done" and done["done_at"]
                    undone = await svc.undo(session, tid, cid)
                    assert undone["status"] == "open" and undone["done_at"] is None
                    fetched = await svc.get(session, tid, cid)
                    assert fetched["subject"] == "follow up"
                    deleted = await svc.delete(session, tid, cid)
                    assert deleted == {"id": str(cid), "deleted": True}
                    with pytest.raises(ApiError) as ei:
                        await svc.get(session, tid, cid)
                    assert ei.value.code == "ERR_NOT_FOUND"
                # soft delete keeps the row: 8 seeds + 1 soft-deleted = 9
                    count = await session.execute(
                        text("SELECT count(*) FROM activities")
                    )
                    assert count.scalar() == 9
        finally:
            await engine.dispose()

    asyncio.run(scenario())


def test_activities_rls_leak(activities_db, pg_engines):  # noqa: F811
    from sqlalchemy import text
    from sqlalchemy.exc import IntegrityError

    _admin, app_engine = pg_engines

    with app_engine.connect() as conn:
        # (a) no app.tenant_id → 0 rows
        assert conn.execute(text("SELECT count(*) FROM activities")).scalar() == 0
        # (b) tenant B's GUC → 0 rows (all seeds are tenant A)
        with conn.begin():
            conn.execute(text(f"SET LOCAL app.tenant_id = '{TENANT_B}'"))
            assert conn.execute(text("SELECT count(*) FROM activities")).scalar() == 0
        # (c) writing another tenant's row while scoped to A violates the policy
        with conn.begin():
            conn.execute(text(f"SET LOCAL app.tenant_id = '{TENANT_A}'"))
            row = _act(
                "aaaaaaaa-0000-4000-8000-000000000009", tenant_id=TENANT_B
            )
            with pytest.raises(IntegrityError):
                conn.execute(text(ACTIVITY_INSERT), row)
