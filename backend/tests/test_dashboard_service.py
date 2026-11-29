"""P2.11 dashboard aggregates (FR-801/802) — 4 KPIs + funnel, ONE statement
each (04_TRD §5 <1.5s, no N+1). Money is NUMERIC/Decimal only and leaves as
fixed-point strings; dues outstanding is derived (total − Σ payments), never
stored. Deal-derived aggregates obey R-P11 visibility: member sees assigned
deals only. DB round-trips + query-count proof: CI per R-P06."""

import asyncio
import uuid
from datetime import datetime, timedelta, timezone

import pytest

from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

NOW = datetime(2026, 11, 29, 4, 0, tzinfo=timezone.utc)  # 10:00 Asia/Dhaka
TENANT = uuid.uuid4()
SUB = uuid.uuid4()


# --- pure: month boundary for 'won this month' (workspace tz, Asia/Dhaka) ----


def test_month_start_utc_table():
    from app.services import dashboard_service as svc

    # 10:00 UTC Nov 29 = 16:00 Dhaka → month start = Nov 1 00:00 Dhaka
    assert svc.month_start_utc(datetime(2026, 11, 29, 10, 0, tzinfo=timezone.utc)) == (
        datetime(2026, 10, 31, 18, 0, tzinfo=timezone.utc)
    )
    # 00:30 UTC Nov 1 = 06:30 Dhaka Nov 1 → same month start
    assert svc.month_start_utc(datetime(2026, 11, 1, 0, 30, tzinfo=timezone.utc)) == (
        datetime(2026, 10, 31, 18, 0, tzinfo=timezone.utc)
    )
    # late in the month's last evening: 17:59 UTC Oct 31 = 23:59 Dhaka Oct 31
    assert svc.month_start_utc(datetime(2026, 10, 31, 17, 59, tzinfo=timezone.utc)) == (
        datetime(2026, 9, 30, 18, 0, tzinfo=timezone.utc)
    )
    # January rolls the year: Jan 2 2027 Dhaka → Dec 31 2026 18:00 UTC
    assert svc.month_start_utc(datetime(2027, 1, 2, 5, 0, tzinfo=timezone.utc)) == (
        datetime(2026, 12, 31, 18, 0, tzinfo=timezone.utc)
    )


# --- pure: gate (02_AppFlow §2 — dashboard reads mirror deals.read, viewer+) --


@pytest.mark.parametrize(
    ("role", "expected"),
    [
        ("owner", True),
        ("admin", True),
        ("member", True),
        ("viewer", True),
        ("root", False),  # unknown roles are always denied (FR-901)
        ("", False),
    ],
)
def test_can_read_dashboard(role: str, expected: bool):
    from app.services import dashboard_service as svc

    assert svc.can_read_dashboard(role) is expected


# --- statements: one aggregate per statement (04_TRD §5) ----------------------


def _compile(stmt) -> str:
    from sqlalchemy.dialects import postgresql

    return " ".join(
        str(
            stmt.compile(
                dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}
            )
        ).split()
    )


def _repo():  # type: ignore[no-untyped-def]
    from app.db.repository import TenantRepository

    return TenantRepository(None, TENANT)  # type: ignore[arg-type]


def test_pipeline_value_stmt_is_one_open_sum():
    from app.services import dashboard_service as svc

    flat = _compile(svc.pipeline_value_stmt(_repo(), "owner", SUB))
    assert flat.upper().count("ORDER BY") == 0
    assert flat.upper().count("GROUP BY") == 0
    assert "sum(deals.value)" in flat
    assert "status = 'open'" in flat
    assert "deleted_at IS NULL" in flat
    assert "deals.tenant_id" in flat
    assert "owner_id" not in flat  # owner sees the workspace


def test_won_month_stmt_filters_status_and_closed_at():
    from app.services import dashboard_service as svc

    flat = _compile(svc.won_month_stmt(_repo(), "owner", SUB, NOW))
    assert flat.upper().count("ORDER BY") == 0
    assert "sum(deals.value)" in flat
    assert "status = 'won'" in flat
    assert "deals.closed_at >= '2026-10-31 18:00:00+00:00'" in flat
    assert "owner_id" not in flat


def test_tasks_today_stmt_counts_my_open_tasks_before_day_end():
    from app.services import dashboard_service as svc

    flat = _compile(svc.tasks_today_stmt(_repo(), SUB, NOW))
    assert flat.upper().count("ORDER BY") == 0
    assert "count(*)" in flat
    assert "type = 'task'" in flat
    assert "status = 'open'" in flat
    assert "deleted_at IS NULL" in flat
    assert f"assignee_id = '{SUB}'" in flat
    assert "activities.due_at <" in flat  # same day_end boundary as Today (FR-402)


def test_dues_outstanding_stmt_derives_balance_never_stored():
    from app.services import dashboard_service as svc

    flat = _compile(svc.dues_outstanding_stmt(_repo()))
    assert flat.upper().count("ORDER BY") == 0
    # derived: total − (SELECT Σ payments) — balance is never a column (FR-602)
    assert "(SELECT coalesce(sum(payments.amount)" in flat
    assert "sum(dues_accounts.total" in flat
    assert "written_off" in flat
    assert "dues_accounts.tenant_id" in flat
    # a stored balance column would be wrong — the stmt must compute it
    assert "balance" not in flat


def test_funnel_stmt_groups_by_stage_with_probability():
    from app.services import dashboard_service as svc

    flat = _compile(svc.funnel_stmt(_repo(), "owner", SUB))
    assert flat.upper().count("GROUP BY") == 1
    assert flat.upper().count("ORDER BY") == 1
    assert "GROUP BY stages.id, pipelines.id" in flat
    assert "ORDER BY pipelines.position, stages.position" in flat
    assert "LEFT OUTER JOIN deals ON" in flat
    assert "count(deals.id)" in flat
    assert "sum(deals.value)" in flat
    assert "stages.probability" in flat  # counts × probability (FR-802)
    assert "pipelines.archived_at IS NULL" in flat
    assert "stages.tenant_id" in flat
    assert "pipelines.tenant_id" in flat
    assert "deals.tenant_id" in flat  # outer-join ON is tenant-scoped too
    assert "status = 'open'" in flat
    assert "owner_id" not in flat


@pytest.mark.parametrize(
    "stmt_fn",
    ["pipeline_value_stmt", "won_month_stmt", "funnel_stmt"],
)
def test_member_visibility_scopes_to_assigned_deals(stmt_fn: str):
    from app.services import dashboard_service as svc

    kwargs = {"now": NOW} if stmt_fn == "won_month_stmt" else {}
    flat = _compile(getattr(svc, stmt_fn)(_repo(), "member", SUB, **kwargs))
    assert f"deals.owner_id = '{SUB}'" in flat  # R-P11: assigned deals only


def test_tasks_and_dues_are_not_role_scoped():
    from app.services import dashboard_service as svc

    repo = _repo()
    assert "owner_id" not in _compile(svc.dues_outstanding_stmt(repo))


# --- orchestration: 5 aggregates → exactly 5 statements -----------------------


class _SpyResult:
    def scalar_one(self) -> int:
        return 0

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


def test_dashboard_runs_exactly_five_statements():
    from app.services import dashboard_service as svc

    spy = _SpySession()
    data = asyncio.run(svc.dashboard(spy, TENANT, "owner", SUB, NOW))  # type: ignore[arg-type]
    assert spy.executes == 5  # one per aggregate — single query each (04_TRD §5)
    assert data["kpis"] == {
        "pipeline_open_value": "0.00",
        "won_this_month": "0.00",
        "tasks_today": 0,
        "dues_outstanding": "0.00",
    }
    assert data["funnel"] == []


# --- DB round-trips + real-PG query-count proof — CI only (R-P06) -------------

TENANT_A = "d5a50000-0000-4000-8000-000000000001"
TENANT_B = "d5a50000-0000-4000-8000-000000000002"
OWNER_S = "d5a50000-0000-4000-8000-000000000011"
OTHER_S = "d5a50000-0000-4000-8000-000000000012"
CONTACT_A = "d5a50000-0000-4000-8000-000000000021"
CONTACT_B = "d5a50000-0000-4000-8000-000000000022"
PIPE_A = "d5a50000-0000-4000-8000-000000000031"
PIPE_B = "d5a50000-0000-4000-8000-000000000032"
STAGE1 = "d5a50000-0000-4000-8000-000000000341"
STAGE2 = "d5a50000-0000-4000-8000-000000000342"
STAGE3 = "d5a50000-0000-4000-8000-000000000343"
STAGE_B = "d5a50000-0000-4000-8000-000000000351"

# 10:00 Dhaka Nov 29 2026 — same month as Nov 1; Oct 15 is last month
CI_NOW = datetime(2026, 11, 29, 4, 0, tzinfo=timezone.utc)
MONTH_START = datetime(2026, 10, 31, 18, 0, tzinfo=timezone.utc)
DAY_END = datetime(2026, 11, 29, 18, 0, tzinfo=timezone.utc)

DEALS = [
    # (id, tenant, stage, value, status, owner, closed_at, deleted_at)
    ("d5a50000-0000-4000-8000-000000000101", TENANT_A, STAGE1, "1000.00",
     "open", OWNER_S, None, None),
    ("d5a50000-0000-4000-8000-000000000102", TENANT_A, STAGE1, "500.00",
     "open", OTHER_S, None, None),
    ("d5a50000-0000-4000-8000-000000000103", TENANT_A, STAGE2, "2000.00",
     "open", OWNER_S, None, CI_NOW),
    ("d5a50000-0000-4000-8000-000000000104", TENANT_A, STAGE2, "3000.00",
     "won", OWNER_S, CI_NOW - timedelta(days=2), None),
    ("d5a50000-0000-4000-8000-000000000105", TENANT_A, STAGE3, "999.00", "won",
     OWNER_S, datetime(2026, 10, 15, 6, 0, tzinfo=timezone.utc), None),
    ("d5a50000-0000-4000-8000-000000000106", TENANT_A, STAGE3, "777.00",
     "lost", OWNER_S, CI_NOW, None),
    # boundary: closed_at exactly at the Dhaka month start counts as this month
    ("d5a50000-0000-4000-8000-000000000107", TENANT_A, STAGE3, "55.00",
     "won", OWNER_S, MONTH_START, None),
    ("d5a50000-0000-4000-8000-000000000108", TENANT_B, STAGE_B, "10000.00",
     "open", OWNER_S, None, None),
]

TASKS = [
    # (id, subject, due_at, status, assignee)
    ("d5a50000-0000-4000-8000-000000000201", "today-1",
     CI_NOW + timedelta(hours=1), "open", OWNER_S),
    ("d5a50000-0000-4000-8000-000000000202", "overdue",
     CI_NOW - timedelta(days=1), "open", OWNER_S),
    ("d5a50000-0000-4000-8000-000000000203", "done",
     CI_NOW + timedelta(hours=1), "done", OWNER_S),
    ("d5a50000-0000-4000-8000-000000000204", "tomorrow",
     CI_NOW + timedelta(days=2), "open", OWNER_S),
    ("d5a50000-0000-4000-8000-000000000205", "others",
     CI_NOW + timedelta(hours=1), "open", OTHER_S),
]

DUES = [
    # (id, tenant, contact, total, status)  — payments below.
    # Note: no 'written_off' seed — the column is varchar(10) and cannot store
    # the 11-char value (P2.12 schema bug, surfaced in the p2-dashboard report);
    # the written_off exclusion is pinned at statement level instead.
    ("d5a50000-0000-4000-8000-000000000301", TENANT_A, CONTACT_A, "1000.00", "open"),
    ("d5a50000-0000-4000-8000-000000000302", TENANT_A, CONTACT_A, "500.00", "settled"),
    ("d5a50000-0000-4000-8000-000000000304", TENANT_B, CONTACT_B, "9000.00", "open"),
]

PAYMENTS = [
    # (id, tenant, dues, amount)
    ("d5a50000-0000-4000-8000-000000000401", TENANT_A,
     "d5a50000-0000-4000-8000-000000000301", "400.00"),
    ("d5a50000-0000-4000-8000-000000000402", TENANT_A,
     "d5a50000-0000-4000-8000-000000000302", "500.00"),
]


_DELETE_SWEEP = (
    "DELETE FROM payments; DELETE FROM dues_accounts; DELETE FROM activities; "
    "DELETE FROM deals; DELETE FROM stages; DELETE FROM pipelines; "
    "DELETE FROM contacts; DELETE FROM user_memberships; DELETE FROM users; "
    "DELETE FROM workspaces"
)


@pytest.fixture()
def dashboard_db(migrated_db, pg_engines):  # noqa: F811
    admin, _app = pg_engines
    from sqlalchemy import text

    # self-healing: a crashed previous run must not poison this one
    with admin.begin() as conn:
        conn.execute(text(_DELETE_SWEEP))

    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO workspaces (id, name) VALUES (:a, 'A'), (:b, 'B') "
                "ON CONFLICT (id) DO NOTHING"
            ),
            {"a": TENANT_A, "b": TENANT_B},
        )
        conn.execute(
            text(
                "INSERT INTO users (id, phone) VALUES (:u, :p1), (:o, :p2) "
                "ON CONFLICT (id) DO NOTHING"
            ),
            {
                "u": OWNER_S,
                "p1": "+8801790000011",
                "o": OTHER_S,
                "p2": "+8801790000012",
            },
        )
        conn.execute(
            text(
                "INSERT INTO contacts (id, tenant_id, name, created_by) VALUES "
                "(:c1, :a, 'CA', :u), (:c2, :b, 'CB', :u)"
            ),
            {"c1": CONTACT_A, "c2": CONTACT_B, "a": TENANT_A, "b": TENANT_B, "u": OWNER_S},
        )
        conn.execute(
            text(
                "INSERT INTO pipelines (id, tenant_id, name, position) VALUES "
                "(:pa, :a, 'P', 0), (:pb, :b, 'PB', 0)"
            ),
            {"pa": PIPE_A, "pb": PIPE_B, "a": TENANT_A, "b": TENANT_B},
        )
        for sid, tid, pid, pos, prob in (
            (STAGE1, TENANT_A, PIPE_A, 1, 10),
            (STAGE2, TENANT_A, PIPE_A, 2, 50),
            (STAGE3, TENANT_A, PIPE_A, 3, 90),
            (STAGE_B, TENANT_B, PIPE_B, 1, 20),
        ):
            conn.execute(
                text(
                    "INSERT INTO stages (id, tenant_id, pipeline_id, name, position, "
                    "probability) VALUES (:s, :t, :p, :n, :pos, :prob)"
                ),
                {"s": sid, "t": tid, "p": pid, "n": f"S{pos}", "pos": pos, "prob": prob},
            )
        for did, tid, stage, value, status, owner, closed, deleted in DEALS:
            conn.execute(
                text(
                    "INSERT INTO deals (id, tenant_id, title, value, pipeline_id, "
                    "stage_id, status, owner_id, created_by, closed_at, lost_reason, "
                    "deleted_at) VALUES (:d, :t, 'Deal', :v, :p, :s, :st, :o, :o, "
                    ":closed, :reason, :deleted)"
                ),
                {
                    "d": did,
                    "t": tid,
                    "v": value,
                    "p": PIPE_A if tid == TENANT_A else PIPE_B,
                    "s": stage,
                    "st": status,
                    "o": owner,
                    "closed": closed,
                    "reason": "price" if status == "lost" else None,
                    "deleted": deleted,
                },
            )
        for aid, subject, due, status, assignee in TASKS:
            conn.execute(
                text(
                    "INSERT INTO activities (id, tenant_id, type, subject, status, "
                    "due_at, assignee_id, contact_id, created_by) VALUES "
                    "(:a, :t, 'task', :s, :st, :due, :asg, :c, :u)"
                ),
                {
                    "a": aid,
                    "t": TENANT_A,
                    "s": subject,
                    "st": status,
                    "due": due,
                    "asg": assignee,
                    "c": CONTACT_A,
                    "u": OWNER_S,
                },
            )
        for did, tid, contact, total, status in DUES:
            conn.execute(
                text(
                    "INSERT INTO dues_accounts (id, tenant_id, contact_id, title, "
                    "total, status, created_by) VALUES (:d, :t, :c, 'Khata', :v, "
                    ":st, :u)"
                ),
                {"d": did, "t": tid, "c": contact, "v": total, "st": status, "u": OWNER_S},
            )
        for pid, tid, dues, amount in PAYMENTS:
            conn.execute(
                text(
                    "INSERT INTO payments (id, tenant_id, dues_account_id, amount, "
                    "method, entered_by) VALUES (:p, :t, :d, :v, 'cash', :u)"
                ),
                {"p": pid, "t": tid, "d": dues, "v": amount, "u": OWNER_S},
            )
    yield
    with admin.begin() as conn:
        conn.execute(text(_DELETE_SWEEP))


async def _run(role: str, sub: str, now: datetime, pg_engines: tuple) -> dict:  # noqa: F811
    from sqlalchemy import text
    from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

    from app.services import dashboard_service as svc

    _admin, app_engine = pg_engines
    engine = create_async_engine(app_engine.url.render_as_string(hide_password=False))
    try:
        async with AsyncSession(engine) as session:
            async with session.begin():
                await session.execute(text(f"SET LOCAL app.tenant_id = '{TENANT_A}'"))
                return await svc.dashboard(
                    session, uuid.UUID(TENANT_A), role, uuid.UUID(sub), now
                )
    finally:
        await engine.dispose()


def test_owner_sees_workspace_kpis(dashboard_db, pg_engines):  # noqa: F811
    data = asyncio.run(_run("owner", OWNER_S, CI_NOW, pg_engines))
    assert data["kpis"] == {
        "pipeline_open_value": "1500.00",  # 1000 + 500; deleted + tenant B excluded
        "won_this_month": "3055.00",  # 3000 + 55 boundary; last-month 999 excluded
        "tasks_today": 2,  # my open tasks due before day end (overdue included)
        "dues_outstanding": "600.00",  # 1000−400; settled 0; written_off skipped
    }


def test_member_kpis_cover_assigned_deals_only(dashboard_db, pg_engines):  # noqa: F811
    data = asyncio.run(_run("member", OTHER_S, CI_NOW, pg_engines))
    assert data["kpis"]["pipeline_open_value"] == "500.00"  # only OTHER_S's deal
    assert data["kpis"]["won_this_month"] == "0.00"  # wins belong to OWNER_S
    assert data["kpis"]["tasks_today"] == 1  # their own task
    assert data["kpis"]["dues_outstanding"] == "600.00"  # workspace khata (no owner)


def test_funnel_counts_open_deals_per_stage(dashboard_db, pg_engines):  # noqa: F811
    data = asyncio.run(_run("owner", OWNER_S, CI_NOW, pg_engines))
    funnel = data["funnel"]
    assert [row["position"] for row in funnel] == [1, 2, 3]
    assert [row["probability"] for row in funnel] == [10, 50, 90]
    assert [row["deal_count"] for row in funnel] == [2, 0, 0]  # open only
    assert [row["total_value"] for row in funnel] == ["1500.00", "0.00", "0.00"]
    assert all(row["pipeline_id"] == PIPE_A for row in funnel)
    assert funnel[0]["stage_id"] == STAGE1 and funnel[0]["name"] == "S1"


def test_funnel_member_visibility(dashboard_db, pg_engines):  # noqa: F811
    data = asyncio.run(_run("member", OTHER_S, CI_NOW, pg_engines))
    assert [row["deal_count"] for row in data["funnel"]] == [1, 0, 0]
    assert [row["total_value"] for row in data["funnel"]] == ["500.00", "0.00", "0.00"]


def test_dashboard_single_statement_per_aggregate_against_pg(
    dashboard_db, pg_engines  # noqa: F811
):
    from sqlalchemy import event, text
    from sqlalchemy.ext.asyncio import AsyncSession, create_async_engine

    from app.services import dashboard_service as svc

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
                    await svc.dashboard(
                        session, uuid.UUID(TENANT_A), "owner", uuid.UUID(OWNER_S), CI_NOW
                    )
                    return len(seen)
        finally:
            event.remove(engine.sync_engine, "before_cursor_execute", _count)
            await engine.dispose()

    assert asyncio.run(scenario()) == 5  # one statement per aggregate (FR-801/802)
