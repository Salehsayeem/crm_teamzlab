"""Audit writes + owner query (P2.15, FR-905). Every write is INSERT-only and
savepoint-wrapped so a failed audit can never roll back the business action
(R-H1). Auth flows run outside tenant_session (no tenant GUC), so log() sets
the GUC transaction-locally itself — SET LOCAL per 04_TRD §4.3, never
session-level SET; under tenant_session it re-sets the same value (no-op)."""

import ipaddress
import logging
import uuid
from base64 import urlsafe_b64decode, urlsafe_b64encode
from datetime import datetime
from typing import Any

from sqlalchemy import Select, and_, or_, select, text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.responses import ApiError
from app.core.tenant import tenant_guc_sql
from app.models.audit import AuditLog

logger = logging.getLogger(__name__)

ACTION_LOGIN = "auth.login"
ACTION_CONTACT_DELETE = "contact.delete"
ACTION_EXPORT_RUN = "export.run"
ACTION_ROLE_CHANGE = "member.role_change"
ACTION_DEACTIVATE = "member.deactivate"
ACTION_IMPERSONATION_START = "impersonation.start"

DEFAULT_PAGE = 50
MAX_PAGE = 200  # hard cap: clients chain by cursor

# cursor codec mirrors contacts_service (duplicated, not imported: audit_service
# is imported BY contacts_service — an import back would be circular)


def parse_ip(raw: str | None) -> str | None:
    """ip is an inet column — junk ('testclient', 'unknown', mangled XFF)
    becomes NULL instead of failing the audited operation (R-H2)."""
    if not raw:
        return None
    try:
        return str(ipaddress.ip_address(raw.strip()))
    except ValueError:
        return None


def page_limit(limit: int | None) -> int:
    return max(1, min(int(limit or DEFAULT_PAGE), MAX_PAGE))


async def log(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    action: str,
    *,
    actor_id: uuid.UUID | None = None,
    actor_type: str = "user",
    entity: str | None = None,
    entity_id: uuid.UUID | None = None,
    diff: dict[str, Any] | None = None,
    ip: str | None = None,
) -> None:
    """Best-effort append — swallows its own failures (R-H1): the SAVEPOINT
    rollback keeps the surrounding business transaction alive."""
    try:
        await session.execute(text(tenant_guc_sql(tenant_id)))
        async with session.begin_nested():
            session.add(
                AuditLog(
                    tenant_id=uuid.UUID(str(tenant_id)),
                    actor_id=actor_id,
                    actor_type=actor_type,
                    action=action,
                    entity=entity,
                    entity_id=entity_id,
                    diff=diff,
                    ip=parse_ip(ip),
                )
            )
            await session.flush()
    except Exception:  # noqa: BLE001 — audit must never break the primary op
        logger.warning("audit write failed", exc_info=True)


async def log_impersonation_start(
    session: AsyncSession,
    *,
    tenant_id: uuid.UUID,
    staff_user_id: uuid.UUID,
    target_user_id: uuid.UUID,
    ip: str | None = None,
) -> None:
    """FR-905/909 stub: the staff-JWT impersonation flow ships later (P3);
    its caller MUST gate on User.is_staff before invoking (R-H4)."""
    await log(
        session,
        tenant_id,
        ACTION_IMPERSONATION_START,
        actor_id=staff_user_id,
        actor_type="staff",
        entity="user",
        entity_id=target_user_id,
        ip=ip,
    )


def _encode_cursor(created_at: datetime, row_id: uuid.UUID) -> str:
    raw = f"{created_at.isoformat()}|{row_id}".encode()
    return urlsafe_b64encode(raw).rstrip(b"=").decode()


def _decode_cursor(cursor: str) -> tuple[datetime, uuid.UUID]:
    try:
        padded = cursor + "=" * (-len(cursor) % 4)
        ts_raw, uid_raw = urlsafe_b64decode(padded).decode().split("|")
        return datetime.fromisoformat(ts_raw), uuid.UUID(uid_raw)
    except Exception as exc:  # noqa: BLE001 — any malformed token is one error
        raise ApiError("ERR_INVALID_CURSOR", "invalid cursor", 400) from exc


def _event_dict(row: AuditLog) -> dict[str, Any]:
    return {
        "id": str(row.id),
        "actor_id": str(row.actor_id) if row.actor_id else None,
        "actor_type": row.actor_type,
        "action": row.action,
        "entity": row.entity,
        "entity_id": str(row.entity_id) if row.entity_id else None,
        "diff": row.diff,
        # inet columns come back as ipaddress objects under psycopg3 — the
        # envelope must hand Pydantic a str or serialization 500s
        "ip": str(row.ip) if row.ip else None,
        "created_at": row.created_at.isoformat(),
    }


async def list_events(
    session: AsyncSession,
    tenant_id: uuid.UUID,
    *,
    limit: int | None = None,
    cursor: str | None = None,
    action: str | None = None,
    since: datetime | None = None,
    until: datetime | None = None,
) -> dict[str, Any]:
    """Newest-first keyset page on (created_at desc, id desc) — rides the
    (tenant_id, created_at desc) index. The caller supplies the tenant GUC
    (tenant_session); the WHERE tenant_id keeps app-level filtering in sync
    with RLS (05_Schema §3). since/until are inclusive created_at bounds
    (wave-A1 controller ruling for the P3.14 audit view)."""
    tid = uuid.UUID(str(tenant_id))
    stmt: Select[Any] = select(AuditLog).where(AuditLog.tenant_id == tid)
    if action:
        stmt = stmt.where(AuditLog.action == action)
    if since is not None:
        stmt = stmt.where(AuditLog.created_at >= since)
    if until is not None:
        stmt = stmt.where(AuditLog.created_at <= until)
    stmt = stmt.order_by(AuditLog.created_at.desc(), AuditLog.id.desc())
    n = page_limit(limit)
    if cursor:
        ts, rid = _decode_cursor(cursor)
        stmt = stmt.where(
            or_(AuditLog.created_at < ts, and_(AuditLog.created_at == ts, AuditLog.id < rid))
        )
    rows = (await session.execute(stmt.limit(n))).scalars().all()
    return {
        "items": [_event_dict(r) for r in rows],
        "next_cursor": _encode_cursor(rows[-1].created_at, rows[-1].id)
        if len(rows) == n
        else None,
    }
