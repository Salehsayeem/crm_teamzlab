"""Dashboard aggregates (FR-801/802) — P2.11.

4 KPIs + one funnel, each a SINGLE statement (04_TRD §5 <1.5s, no N+1 —
pinned against real PG by the query-count test). Money is NUMERIC/Decimal
only and leaves the API as fixed-point strings; dues outstanding is derived
(total − Σ payments), never stored. Deal-derived aggregates obey R-P11:
member sees assigned deals only (can_view_deal semantics); tasks Today and
khata are per-caller / workspace-wide respectively."""

import uuid
from datetime import datetime, timezone
from decimal import Decimal
from typing import Any

from sqlalchemy import Select, and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import permissions
from app.db.repository import TenantRepository
from app.models.activities import Activity
from app.models.dues import DuesAccount, Payment
from app.models.pipelines import Deal, Pipeline, Stage
from app.services.activities_service import DHAKA, day_end_utc
from app.services.dues_service import ZERO, as_money


def month_start_utc(now: datetime) -> datetime:
    """'Won this month' boundary: the 1st, 00:00 Asia/Dhaka, as a UTC instant."""
    local = now.astimezone(DHAKA)
    return local.replace(
        day=1, hour=0, minute=0, second=0, microsecond=0
    ).astimezone(timezone.utc)


def can_read_dashboard(role: str) -> bool:
    """FR-901 matrix: dashboard reads ride deals.read → viewer+ reads."""
    return permissions.allowed(role, "deals.read")


def _member_scope(role: str, sub: uuid.UUID) -> tuple[bool, uuid.UUID]:
    """R-P11: member aggregates cover assigned deals only; other roles all."""
    return role == "member", sub


def pipeline_value_stmt(
    repo: TenantRepository, role: str, sub: uuid.UUID
) -> Select[Any]:
    stmt = repo.tenant_filter(
        Deal,
        select(func.coalesce(func.sum(Deal.value), ZERO)).where(
            Deal.deleted_at.is_(None), Deal.status == "open"
        ),
    )
    member, _sub = _member_scope(role, sub)
    if member:
        stmt = stmt.where(Deal.owner_id == sub)
    return stmt


def won_month_stmt(
    repo: TenantRepository, role: str, sub: uuid.UUID, now: datetime
) -> Select[Any]:
    stmt = repo.tenant_filter(
        Deal,
        select(func.coalesce(func.sum(Deal.value), ZERO)).where(
            Deal.deleted_at.is_(None),
            Deal.status == "won",
            Deal.closed_at >= month_start_utc(now),
        ),
    )
    member, _sub = _member_scope(role, sub)
    if member:
        stmt = stmt.where(Deal.owner_id == sub)
    return stmt


def tasks_today_stmt(
    repo: TenantRepository, sub: uuid.UUID, now: datetime
) -> Select[Any]:
    """FR-801 'tasks today': same predicate as the Today list (FR-402) — my
    open tasks due before the workspace-tz day end (overdue included)."""
    return repo.tenant_filter(
        Activity,
        select(func.count()).where(
            Activity.deleted_at.is_(None),
            Activity.type == "task",
            Activity.status == "open",
            Activity.assignee_id == sub,
            Activity.due_at < day_end_utc(now),
        ),
    )


def dues_outstanding_stmt(repo: TenantRepository) -> Select[Any]:
    """FR-602: balance is derived per row as total − Σ payments; the KPI sums
    the still-open khata (written_off excluded — same rule as dues summary)."""
    paid = (
        select(func.coalesce(func.sum(Payment.amount), ZERO))
        .where(Payment.dues_account_id == DuesAccount.id)
        .correlate(DuesAccount)
        .scalar_subquery()
    )
    return repo.tenant_filter(
        DuesAccount,
        select(func.coalesce(func.sum(DuesAccount.total - paid), ZERO)).where(
            DuesAccount.status != "written_off"
        ),
    )


def funnel_stmt(repo: TenantRepository, role: str, sub: uuid.UUID) -> Select[Any]:
    """FR-802: stage counts × probability over open, visible deals — one
    statement (LEFT OUTER JOIN keeps empty stages so the chart shows the
    whole funnel). Grouping by both PKs lets ORDER BY use position columns."""
    on = and_(
        Deal.stage_id == Stage.id,
        Deal.status == "open",
        Deal.deleted_at.is_(None),
        Deal.tenant_id == repo.tenant_id,
    )
    member, _sub = _member_scope(role, sub)
    if member:
        on = and_(on, Deal.owner_id == sub)
    return repo.tenant_filter(
        Stage,
        select(Stage, func.count(Deal.id), func.coalesce(func.sum(Deal.value), ZERO))
        .join(Pipeline, Pipeline.id == Stage.pipeline_id)
        .outerjoin(Deal, on)
        .where(
            Pipeline.archived_at.is_(None),
            Pipeline.tenant_id == repo.tenant_id,
        )
        .group_by(Stage.id, Pipeline.id)
        .order_by(Pipeline.position, Stage.position),
    )


def _funnel_row(stage: Stage, count: Any, total: Any) -> dict[str, Any]:
    return {
        "stage_id": str(stage.id),
        "pipeline_id": str(stage.pipeline_id),
        "name": stage.name,
        "position": stage.position,
        "probability": stage.probability,
        "deal_count": int(count),
        "total_value": as_money(Decimal(str(total))),
    }


async def dashboard(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    role: str,
    sub: uuid.UUID,
    now: datetime,
) -> dict[str, Any]:
    """The whole Home payload: one statement per aggregate — 5 total."""
    repo = TenantRepository(session, tenant_id)
    pipeline_value = Decimal(
        str((await session.execute(pipeline_value_stmt(repo, role, sub))).scalar_one())
    )
    won = Decimal(
        str(
            (await session.execute(won_month_stmt(repo, role, sub, now))).scalar_one()
        )
    )
    tasks = int((await session.execute(tasks_today_stmt(repo, sub, now))).scalar_one())
    dues = Decimal(
        str((await session.execute(dues_outstanding_stmt(repo))).scalar_one())
    )
    funnel_rows = (await session.execute(funnel_stmt(repo, role, sub))).all()
    return {
        "kpis": {
            "pipeline_open_value": as_money(pipeline_value),
            "won_this_month": as_money(won),
            "tasks_today": tasks,
            "dues_outstanding": as_money(dues),
        },
        "funnel": [_funnel_row(*row) for row in funnel_rows],
    }
