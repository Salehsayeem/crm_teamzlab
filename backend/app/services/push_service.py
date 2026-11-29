"""PWA push domain services (FR-403, P2.17; table ruling R-J1).

Subscribe/unsubscribe run on the request path (async, tenant GUC from the
JWT). Sends run in the worker (sync session, run_in_tenant): pywebpush
encrypts + POSTs each payload; a subscription the push service reports gone
(404/410, R-J7) is pruned; delivery touches last_used_at. Payloads carry
structured data only — the service worker composes the visible notification,
so no user-visible strings (and no i18n surface) live here.

Rulings (cost-if-wrong in the P2.17 report):
- R-J6: subscribe is an upsert keyed by endpoint — PushManager.subscribe
  returns the same endpoint with rotated keys on re-subscribe.
- R-J7: prune on 404 and 410 (both mean the endpoint is permanently dead);
  other failures log + keep the subscription (next run retries).
- R-J9: endpoints must be https — the Web Push protocol never issues
  plaintext endpoints, so http input is a malformed envelope.
"""

import json
import logging
import uuid
from datetime import datetime, timezone
from typing import Any, Literal

from pydantic import BaseModel, field_validator
from pywebpush import WebPushException, webpush
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import Session

from app.core.config import get_settings
from app.core.responses import ApiError
from app.db.repository import TenantRepository
from app.models.activities import Activity
from app.models.push import PushSubscription

logger = logging.getLogger("bikri.push")

GONE_STATUSES = (404, 410)
MAX_SUBJECTS = 5  # payload cap — full list lives behind `url`


class KeysIn(BaseModel):
    p256dh: str
    auth: str

    @field_validator("p256dh", "auth")
    @classmethod
    def _present(cls, v: str) -> str:
        if not v:
            raise ValueError("key material must not be empty")
        return v


class SubscribeIn(BaseModel):
    endpoint: str
    keys: KeysIn
    platform: Literal["win", "android", "ios-install"]
    user_agent: str | None = None

    @field_validator("endpoint")
    @classmethod
    def _https_only(cls, v: str) -> str:
        if not v.startswith("https://"):
            raise ValueError("endpoint must be an https push service URL (R-J9)")
        return v


class UnsubscribeIn(BaseModel):
    endpoint: str


# ---------------------------------------------------------------------------
# Subscribe / unsubscribe (request path)
# ---------------------------------------------------------------------------


async def subscribe(
    session: AsyncSession, repo: TenantRepository, user_id: uuid.UUID, body: SubscribeIn
) -> dict[str, Any]:
    row = (
        await session.execute(
            repo.tenant_filter(
                PushSubscription,
                select(PushSubscription).where(PushSubscription.endpoint == body.endpoint),
            )
        )
    ).scalars().first()
    if row is not None:
        # R-J6: same endpoint, rotated keys / changed platform
        row.keys_p256dh = body.keys.p256dh
        row.keys_auth = body.keys.auth
        row.platform = body.platform
        row.user_agent = body.user_agent
        row.last_used_at = datetime.now(timezone.utc)
        return {
            "id": str(row.id),
            "endpoint": row.endpoint,
            "platform": row.platform,
            "updated": True,
        }
    sub = PushSubscription(
        tenant_id=repo.tenant_id,
        user_id=user_id,
        endpoint=body.endpoint,
        keys_p256dh=body.keys.p256dh,
        keys_auth=body.keys.auth,
        platform=body.platform,
        user_agent=body.user_agent,
        last_used_at=datetime.now(timezone.utc),
    )
    session.add(sub)
    try:
        await session.flush()
    except IntegrityError as exc:
        # endpoint is globally unique (R-J1): another tenant claiming it
        # concurrently violates uq_push_subscriptions_endpoint
        if "uq_push_subscriptions_endpoint" in str(exc):
            raise ApiError("ERR_CONFLICT", "endpoint already registered", 409) from exc
        raise
    return {
        "id": str(sub.id),
        "endpoint": sub.endpoint,
        "platform": sub.platform,
        "updated": False,
    }


async def unsubscribe(
    session: AsyncSession, repo: TenantRepository, endpoint: str
) -> dict[str, Any]:
    row = (
        await session.execute(
            repo.tenant_filter(
                PushSubscription,
                select(PushSubscription).where(PushSubscription.endpoint == endpoint),
            )
        )
    ).scalars().first()
    if row is None:
        return {"endpoint": endpoint, "deleted": False}
    await session.delete(row)
    return {"endpoint": endpoint, "deleted": True}


# ---------------------------------------------------------------------------
# Send path (worker context — sync session with app.tenant_id SET LOCAL)
# ---------------------------------------------------------------------------


def _vapid() -> tuple[str, str]:
    settings = get_settings()
    if not settings.push_vapid_private_key or not settings.push_vapid_subject:
        # fail closed: unsigned pushes are rejected by push services anyway
        raise ApiError("ERR_PROVIDER", "push VAPID not configured", 503)
    return settings.push_vapid_private_key, settings.push_vapid_subject


def _deliver(
    session: Session,
    sub: PushSubscription,
    payload: dict[str, Any],
    vapid_key: str,
    subject: str,
    now: datetime,
) -> str:
    """One webpush attempt. Returns 'sent' | 'pruned' | 'failed'."""
    try:
        webpush(
            subscription_info={
                "endpoint": sub.endpoint,
                "keys": {"p256dh": sub.keys_p256dh, "auth": sub.keys_auth},
            },
            data=json.dumps(payload),
            vapid_private_key=vapid_key,
            vapid_claims={"sub": subject},
        )
    except WebPushException as exc:
        status = getattr(getattr(exc, "response", None), "status_code", None)
        if status in GONE_STATUSES:
            session.delete(sub)
            return "pruned"
        logger.warning("push send failed endpoint=%s status=%s", sub.endpoint, status)
        return "failed"
    sub.last_used_at = now
    return "sent"


def _tally(
    session: Session, payload: dict[str, Any], subs: list[PushSubscription]
) -> dict[str, int]:
    counts = {"sent": 0, "pruned": 0}
    if not subs:
        return counts
    vapid_key, subject = _vapid()
    now = datetime.now(timezone.utc)
    for sub in subs:
        result = _deliver(session, sub, payload, vapid_key, subject, now)
        if result == "sent":
            counts["sent"] += 1
        elif result == "pruned":
            counts["pruned"] += 1
    return counts


def send_to_tenant(
    session: Session, tenant_id: uuid.UUID, payload: dict[str, Any]
) -> dict[str, int]:
    """Push `payload` to every subscription of the tenant (worker path)."""
    subs = list(
        session.execute(
            select(PushSubscription).where(PushSubscription.tenant_id == tenant_id)
        ).scalars().all()
    )
    return _tally(session, payload, subs)


# ---------------------------------------------------------------------------
# Reminder send (FR-403/FR-404): overdue open tasks → assignee's devices
# ---------------------------------------------------------------------------


def overdue_by_assignee(
    session: Session, tenant_id: uuid.UUID, now: datetime
) -> dict[uuid.UUID, list[str]]:
    rows = session.execute(
        select(Activity.assignee_id, Activity.subject)
        .where(
            Activity.tenant_id == tenant_id,
            Activity.type == "task",
            Activity.status == "open",
            Activity.deleted_at.is_(None),
            Activity.due_at < now,
        )
        .order_by(Activity.due_at)
    ).all()
    grouped: dict[uuid.UUID, list[str]] = {}
    for assignee, subject in rows:
        grouped.setdefault(assignee, []).append(subject)
    return grouped


def send_task_reminders(
    session: Session, tenant_id: uuid.UUID, now: datetime | None = None
) -> dict[str, int]:
    now = now or datetime.now(timezone.utc)
    overdue = overdue_by_assignee(session, tenant_id, now)
    if not overdue:
        return {"sent": 0, "pruned": 0}
    subs = list(
        session.execute(
            select(PushSubscription)
            .where(
                PushSubscription.tenant_id == tenant_id,
                PushSubscription.user_id.in_(overdue.keys()),
            )
            .order_by(PushSubscription.user_id)
        ).scalars().all()
    )
    if not subs:
        return {"sent": 0, "pruned": 0}
    vapid_key, subject = _vapid()
    counts = {"sent": 0, "pruned": 0}
    sent_at = datetime.now(timezone.utc)
    for sub in subs:
        subjects = overdue.get(sub.user_id, [])
        payload = {
            "kind": "task_reminder",
            "count": len(subjects),
            "subjects": subjects[:MAX_SUBJECTS],
            "url": "/activities?view=today",
        }
        result = _deliver(session, sub, payload, vapid_key, subject, sent_at)
        if result == "sent":
            counts["sent"] += 1
        elif result == "pruned":
            counts["pruned"] += 1
    return counts
