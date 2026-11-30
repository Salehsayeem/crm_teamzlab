"""WhatsApp domain services (FR-501/502/503, P2.14).

Inbound: verify (API layer, before parse) → dedupe by wa_message_id → contact
match/create by phone (tenant = the channel account's tenant, R-G2) →
lead-inbox park when the contact has no open deal → message persist. One
synchronous transaction — comfortably under the E1 <10s budget. Outbound:
free-form + template send through the MetaClient protocol (stub provider; the
real Graph HTTP client is a thin adapter behind it).

Rulings (cost-if-wrong in the P2.14 report):
- R-G2: inbound tenant = channel_account.tenant_id (one workspace per channel).
- R-G3: channel resolution is the one tenant-less lookup — it runs on the
  migration/bypassrls engine, keyed by (provider, external_id); the app role's
  RLS forbids reading channel_accounts without a tenant GUC.
- R-G5: phone match = digit-normalized exact or 880-stripped local tail.
"""

import logging
import uuid
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import datetime, timezone
from functools import lru_cache
from typing import Any

from sqlalchemy import Row, and_, func, or_, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.core.config import get_settings
from app.core.responses import ApiError
from app.core.tenant import tenant_guc_sql
from app.db.repository import TenantRepository
from app.db.session import SessionLocal
from app.integrations.whatsapp import get_meta_client
from app.models.contacts import Contact
from app.models.pipelines import Deal, Pipeline, Stage
from app.models.whatsapp import ChannelAccount, LeadInbox, Message
from app.services import deals_service
from app.services.contacts_service import clamp_limit, decode_cursor, encode_cursor

logger = logging.getLogger("bikri.whatsapp")

MAX_NAME_LEN = 80
MAX_SNIPPET_LEN = 280
MAX_PAGE = 100
BD_COUNTRY_CODE = "880"


# ---------------------------------------------------------------------------
# Envelope parsing (after signature verification — never before)
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class InboundMessage:
    phone_number_id: str
    wa_message_id: str
    from_phone: str  # digits, no '+' (Meta `from`)
    profile_name: str | None
    body: str | None
    timestamp: datetime
    mtype: str


def parse_inbound(payload: Any) -> list[InboundMessage]:
    """Extract inbound messages; ignore delivery statuses (v1) and non-messages
    fields. Malformed envelope → ERR_VALIDATION (400) at the API layer."""
    if not isinstance(payload, dict) or not isinstance(payload.get("entry"), list):
        raise ApiError("ERR_VALIDATION", "invalid webhook envelope", 400)
    out: list[InboundMessage] = []
    for entry in payload["entry"]:
        if not isinstance(entry, dict):
            raise ApiError("ERR_VALIDATION", "invalid webhook envelope", 400)
        for change in entry.get("changes") or []:
            if not isinstance(change, dict) or change.get("field") != "messages":
                continue
            value = change.get("value") or {}
            if not isinstance(value, dict):
                continue
            metadata = value.get("metadata") or {}
            phone_number_id = str(
                metadata.get("phone_number_id", "") if isinstance(metadata, dict) else ""
            )
            profiles = {
                str(c.get("wa_id", "")): (c.get("profile") or {}).get("name")
                for c in value.get("contacts") or []
                if isinstance(c, dict)
            }
            for m in value.get("messages") or []:
                if not isinstance(m, dict) or not m.get("id"):
                    continue  # no id → cannot dedupe; skip
                ts_raw = m.get("timestamp")
                try:
                    ts = datetime.fromtimestamp(int(str(ts_raw)), tz=timezone.utc)
                except (TypeError, ValueError, OverflowError, OSError):
                    ts = datetime.now(timezone.utc)
                body = None
                if m.get("type") == "text" and isinstance(m.get("text"), dict):
                    text_body = m["text"].get("body")
                    body = str(text_body) if text_body else None
                out.append(
                    InboundMessage(
                        phone_number_id=phone_number_id,
                        wa_message_id=str(m["id"]),
                        from_phone=str(m.get("from") or ""),
                        profile_name=profiles.get(str(m.get("from") or "")),
                        body=body,
                        timestamp=ts,
                        mtype=str(m.get("type") or "unknown"),
                    )
                )
    return out


# ---------------------------------------------------------------------------
# Pure helpers
# ---------------------------------------------------------------------------


def suggest_deal_name(body: str | None, phone: str | None) -> str:
    """Capture-to-deal suggestion (FR-503): first non-empty message line,
    truncated; fallback = phone; last resort = generic label."""
    if body:
        first = next((ln.strip() for ln in body.splitlines() if ln.strip()), "")
        if first:
            return first[:MAX_NAME_LEN]
    if phone:
        return phone if phone.startswith("+") else f"+{phone}"
    return "New lead"


def wa_phone_candidates(from_phone: str) -> list[str]:
    """Digit-normalized match candidates: exact, then BD country-code-stripped
    local form (contacts may store +880… or 01… — Bangladesh first)."""
    digits = "".join(ch for ch in from_phone if ch.isdigit())
    if not digits:
        return []
    candidates = [digits]
    if digits.startswith(BD_COUNTRY_CODE) and len(digits) > len(BD_COUNTRY_CODE):
        # BD national form: "8801XXXXXXXXX" ↔ "01XXXXXXXXX" (leading 0 restored)
        candidates.append("0" + digits[len(BD_COUNTRY_CODE) :])
    return candidates


def _fallback_name(phone: str | None) -> str:
    return suggest_deal_name(None, phone)


# ---------------------------------------------------------------------------
# Channel resolution (R-G3) — the one tenant-less lookup
# ---------------------------------------------------------------------------


@lru_cache(maxsize=1)
def _admin_factory() -> async_sessionmaker[AsyncSession]:
    # bypassrls migration role: channel_accounts are tenant-scoped and the app
    # role cannot see them without a GUC; the webhook must find the tenant
    return async_sessionmaker(
        create_async_engine(get_settings().database_url, pool_pre_ping=True),
        expire_on_commit=False,
    )


def reset_webhook_engines() -> None:
    _admin_factory.cache_clear()


async def resolve_channel(external_id: str) -> ChannelAccount | None:
    async with _admin_factory()() as session:
        row = await session.execute(
            select(ChannelAccount)
            .where(
                ChannelAccount.provider == "whatsapp",
                ChannelAccount.external_id == external_id,
                ChannelAccount.status == "connected",
            )
            .limit(1)
        )
        channel: ChannelAccount | None = row.scalars().first()
        return channel


# ---------------------------------------------------------------------------
# Inbound processing
# ---------------------------------------------------------------------------


async def _match_contact(
    session: AsyncSession, channel: ChannelAccount, msg: InboundMessage
) -> Contact:
    """Match by digit-normalized phone in the channel's tenant (R-G2), else
    auto-create (E1); upgrade a previous phone-fallback name from the profile."""
    contact: Contact | None = None
    candidates = wa_phone_candidates(msg.from_phone)
    if candidates:
        norm = func.regexp_replace(Contact.primary_phone, "[^0-9]", "", "g")
        row = await session.execute(
            select(Contact)
            .where(
                Contact.tenant_id == channel.tenant_id,
                Contact.deleted_at.is_(None),
                norm.in_(candidates),
            )
            .limit(1)
        )
        found: Contact | None = row.scalars().first()
        contact = found
    if contact is not None:
        if msg.profile_name and contact.name == _fallback_name(contact.primary_phone):
            contact.name = msg.profile_name
        return contact
    contact = Contact(
        tenant_id=channel.tenant_id,
        name=msg.profile_name or _fallback_name(msg.from_phone),
        primary_phone="+" + wa_phone_candidates(msg.from_phone)[0],
        owner_id=channel.connected_by,
        created_by=channel.connected_by,
    )
    session.add(contact)
    await session.flush()
    return contact


async def process_inbound_message(channel: ChannelAccount, msg: InboundMessage) -> str:
    """One transaction: dedupe → contact → message → lead-inbox park.
    Returns "stored" or "duplicate"."""
    async with SessionLocal() as session:
        try:
            async with session.begin():
                await session.execute(text(tenant_guc_sql(channel.tenant_id)))
                existing = await session.execute(
                    select(Message.id).where(Message.wa_message_id == msg.wa_message_id)
                )
                if existing.first() is not None:
                    return "duplicate"
                contact = await _match_contact(session, channel, msg)
                has_open = (
                    await session.execute(
                        select(Deal.id)
                        .where(
                            Deal.tenant_id == channel.tenant_id,
                            Deal.contact_id == contact.id,
                            Deal.status == "open",
                            Deal.deleted_at.is_(None),
                        )
                        .limit(1)
                    )
                ).first() is not None
                message = Message(
                    tenant_id=channel.tenant_id,
                    channel_account_id=channel.id,
                    contact_id=contact.id,
                    direction="in",
                    wa_message_id=msg.wa_message_id,
                    body=msg.body,
                    status="received",
                    sent_at=msg.timestamp,
                )
                session.add(message)
                await session.flush()
                if not has_open:
                    # AppFlow §3: capture chip fires when there is no open deal
                    session.add(
                        LeadInbox(
                            tenant_id=channel.tenant_id,
                            channel_account_id=channel.id,
                            contact_id=contact.id,
                            message_id=message.id,
                            status="new",
                            suggested_name=suggest_deal_name(msg.body, msg.from_phone),
                            snippet=(msg.body or "")[:MAX_SNIPPET_LEN] or None,
                        )
                    )
                return "stored"
        except IntegrityError as exc:
            # concurrent replay (or same-number race) — the winner committed;
            # idempotent no-op keeps the webhook 200 for Meta (R-G4)
            logger.info("inbound race lost for wa_message_id=%s", msg.wa_message_id)
            if "uq_messages_wa_message_id" not in str(exc):
                raise ApiError("ERR_CONFLICT", "conflicting inbound message", 409) from exc
            return "duplicate"


async def process_webhook(payload: Any) -> dict[str, int]:
    """Route each parsed message to its channel; counts what happened.
    Unroutable (unknown channel) is acked, not failed — Meta retries on
    non-200 and retrying what we cannot route only burns the queue (R-G4)."""
    counts = {"processed": 0, "duplicates": 0, "ignored": 0}
    channels: dict[str, ChannelAccount | None] = {}
    for msg in parse_inbound(payload):
        if msg.phone_number_id not in channels:
            channels[msg.phone_number_id] = await resolve_channel(msg.phone_number_id)
        channel = channels[msg.phone_number_id]
        if channel is None:
            counts["ignored"] += 1
            logger.warning(
                "no connected channel for phone_number_id=%s — ignored",
                msg.phone_number_id,
            )
            continue
        result = await process_inbound_message(channel, msg)
        counts["processed" if result == "stored" else "duplicates"] += 1
    return counts


# ---------------------------------------------------------------------------
# Channel connect (embedded-signup stub)
# ---------------------------------------------------------------------------


async def connect_channel(
    session: AsyncSession,
    repo: TenantRepository,
    connected_by: uuid.UUID,
    *,
    provider: str,
    external_id: str,
    display_name: str | None,
) -> dict[str, Any]:
    existing = await session.execute(
        repo.tenant_filter(
            ChannelAccount,
            select(ChannelAccount.id).where(
                ChannelAccount.provider == provider,
                ChannelAccount.external_id == external_id,
            ),
        )
    )
    if existing.first() is not None:
        raise ApiError("ERR_CONFLICT", "channel already connected", 409)
    row = ChannelAccount(
        tenant_id=repo.tenant_id,
        provider=provider,
        external_id=external_id,
        display_name=display_name,
        status="connected",
        connected_by=connected_by,
        # credentials stay NULL until the real embedded signup lands (CONCERN)
    )
    session.add(row)
    await session.flush()
    return {
        "id": str(row.id),
        "provider": row.provider,
        "external_id": row.external_id,
        "display_name": row.display_name,
        "status": row.status,
    }


# ---------------------------------------------------------------------------
# Outbound (free-form + template) — provider behind the MetaClient protocol
# ---------------------------------------------------------------------------


async def _channel_for_send(session: AsyncSession, repo: TenantRepository) -> ChannelAccount:
    row = await session.execute(
        repo.tenant_filter(
            ChannelAccount,
            select(ChannelAccount)
            .where(
                ChannelAccount.provider == "whatsapp",
                ChannelAccount.status == "connected",
            )
            .limit(1),
        )
    )
    found: ChannelAccount | None = row.scalars().first()
    if found is None:
        raise ApiError("ERR_NOT_FOUND", "no connected whatsapp channel", 404)
    return found


async def _contact_for_send(
    session: AsyncSession, repo: TenantRepository, contact_id: uuid.UUID
) -> tuple[Contact, str]:
    row = await session.execute(
        repo.tenant_filter(
            Contact,
            select(Contact).where(Contact.id == contact_id, Contact.deleted_at.is_(None)),
        )
    )
    found: Contact | None = row.scalars().first()
    contact = found
    if contact is None:
        raise ApiError("ERR_NOT_FOUND", "contact not found", 404)
    phone = contact.primary_phone
    if not phone:
        raise ApiError("ERR_VALIDATION", "contact has no phone number", 400)
    return contact, phone


async def _persist_outbound(
    session: AsyncSession,
    repo: TenantRepository,
    channel: ChannelAccount,
    contact: Contact,
    *,
    wa_message_id: str,
    body: str | None,
    template_name: str | None,
) -> Message:
    message = Message(
        tenant_id=repo.tenant_id,
        channel_account_id=channel.id,
        contact_id=contact.id,
        direction="out",
        wa_message_id=wa_message_id,
        template_name=template_name,
        body=body,
        status="sent",
        sent_at=datetime.now(timezone.utc),
    )
    session.add(message)
    await session.flush()
    return message


def _outbound_data(message: Message, contact: Contact) -> dict[str, Any]:
    return {
        "id": str(message.id),
        "contact_id": str(contact.id),
        "direction": "out",
        "status": message.status,
        "wa_message_id": message.wa_message_id,
    }


async def send_message(
    session: AsyncSession,
    repo: TenantRepository,
    sender_id: uuid.UUID,
    contact_id: uuid.UUID,
    *,
    body: str,
) -> dict[str, Any]:
    if not body or not body.strip():
        raise ApiError("ERR_VALIDATION", "empty message body", 400)
    contact, phone = await _contact_for_send(session, repo, contact_id)
    channel = await _channel_for_send(session, repo)
    del sender_id  # audit-log actor once P2.15 lands
    try:
        wa_message_id = get_meta_client().send_text(channel.external_id, phone, body)
    except ApiError:
        raise
    except Exception as exc:
        raise ApiError("ERR_PROVIDER", "provider send failed", 502) from exc
    message = await _persist_outbound(
        session,
        repo,
        channel,
        contact,
        wa_message_id=wa_message_id,
        body=body,
        template_name=None,
    )
    return _outbound_data(message, contact)


async def send_template(
    session: AsyncSession,
    repo: TenantRepository,
    sender_id: uuid.UUID,
    contact_id: uuid.UUID,
    *,
    template_name: str,
    params: list[str],
    language: str = "en",
) -> dict[str, Any]:
    if not template_name.strip():
        raise ApiError("ERR_VALIDATION", "template name required", 400)
    contact, phone = await _contact_for_send(session, repo, contact_id)
    channel = await _channel_for_send(session, repo)
    del sender_id  # audit-log actor once P2.15 lands
    try:
        wa_message_id = get_meta_client().send_template(
            channel.external_id, phone, template_name, language, params
        )
    except ApiError:
        raise
    except Exception as exc:
        raise ApiError("ERR_PROVIDER", "provider send failed", 502) from exc
    message = await _persist_outbound(
        session,
        repo,
        channel,
        contact,
        wa_message_id=wa_message_id,
        body=" ".join(params),
        template_name=template_name,
    )
    data = _outbound_data(message, contact)
    data["template_name"] = message.template_name
    return data


# ---------------------------------------------------------------------------
# Inbox read + triage (FR-501/503, 02_AppFlow P3.13) — endpoints READ the
# entries parse_inbound parks; triage = convert | resolve | dismiss
# ---------------------------------------------------------------------------

INBOX_STATUSES = ("new", "done", "dismissed")


def _iso(dt: datetime | None) -> str | None:
    return dt.astimezone(timezone.utc).isoformat() if dt else None


async def _inbox_entry(
    session: AsyncSession, repo: TenantRepository, entry_id: uuid.UUID
) -> LeadInbox:
    row = await session.execute(
        repo.tenant_filter(LeadInbox, select(LeadInbox).where(LeadInbox.id == entry_id))
    )
    entry: LeadInbox | None = row.scalars().first()
    if entry is None:
        # other tenant's entry (or none) — indistinguishable 404 (RLS gate)
        raise ApiError("ERR_NOT_FOUND", "inbox entry not found", 404)
    return entry


async def list_inbox(
    session: AsyncSession,
    repo: TenantRepository,
    *,
    status: str | None = None,
    limit: int = 25,
    cursor: str | None = None,
) -> dict[str, Any]:
    """Triage list (02_AppFlow /app/inbox): newest first, optional status
    filter; carries the capture-to-deal suggestion (FR-503 heuristic output)."""
    if status is not None and status not in INBOX_STATUSES:
        raise ApiError("ERR_VALIDATION", "unknown inbox status", 400)
    effective = clamp_limit(limit, MAX_PAGE)
    stmt = repo.tenant_filter(
        LeadInbox,
        select(LeadInbox, Contact.name, Contact.primary_phone).join(
            Contact, Contact.id == LeadInbox.contact_id
        ).where(Contact.deleted_at.is_(None)),
    )
    if status is not None:
        stmt = stmt.where(LeadInbox.status == status)
    stmt = stmt.order_by(LeadInbox.created_at.desc(), LeadInbox.id.desc())
    if cursor:
        ts, rid = decode_cursor(cursor)
        stmt = stmt.where(
            or_(
                LeadInbox.created_at < ts,
                and_(LeadInbox.created_at == ts, LeadInbox.id < rid),
            )
        )
    rows = (await session.execute(stmt.limit(effective))).all()
    items = [
        {
            "id": str(entry.id),
            "status": entry.status,
            "suggested_name": entry.suggested_name,
            "snippet": entry.snippet,
            "contact_id": str(entry.contact_id),
            "contact_name": name,
            "contact_phone": phone,
            "message_id": str(entry.message_id) if entry.message_id else None,
            "created_at": _iso(entry.created_at),
        }
        for entry, name, phone in rows
    ]
    return {"items": items, "next_cursor": _next_cursor_inbox(rows, effective)}


def _next_cursor_inbox(rows: Sequence[Row[Any]], limit: int) -> str | None:
    if len(rows) != limit:
        return None
    entry = rows[-1][0]
    return encode_cursor(entry.created_at, entry.id)


async def get_thread(
    session: AsyncSession,
    repo: TenantRepository,
    entry_id: uuid.UUID,
    *,
    limit: int = 25,
    cursor: str | None = None,
) -> dict[str, Any]:
    """FR-502 thread for an inbox entry's contact — newest first, keyset on
    (sent_at, id) — the same event time the timeline message branch sorts by."""
    entry = await _inbox_entry(session, repo, entry_id)
    effective = clamp_limit(limit, MAX_PAGE)
    ts_col = func.coalesce(Message.sent_at, Message.created_at)
    stmt = repo.tenant_filter(
        Message, select(Message).where(Message.contact_id == entry.contact_id)
    )
    if cursor:
        ts, rid = decode_cursor(cursor)
        stmt = stmt.where(or_(ts_col < ts, and_(ts_col == ts, Message.id < rid)))
    rows = (
        await session.execute(
            stmt.order_by(ts_col.desc(), Message.id.desc()).limit(effective)
        )
    ).scalars().all()
    items = [
        {
            "id": str(m.id),
            "direction": m.direction,
            "body": m.body,
            "status": m.status,
            "template_name": m.template_name,
            "sent_at": _iso(m.sent_at),
            "created_at": _iso(m.created_at),
        }
        for m in rows
    ]
    next_cursor = (
        encode_cursor(rows[-1].sent_at or rows[-1].created_at, rows[-1].id)
        if len(rows) == effective
        else None
    )
    return {"items": items, "next_cursor": next_cursor}


async def _default_pipeline_stage(
    session: AsyncSession, repo: TenantRepository
) -> tuple[Pipeline, Stage]:
    """02_AppFlow §3: a capture-convert lands in the default pipeline, stage 1.
    Default = first non-archived pipeline (position, then oldest)."""
    pipeline: Pipeline | None = (
        await session.execute(
            repo.tenant_filter(
                Pipeline,
                select(Pipeline)
                .where(Pipeline.archived_at.is_(None))
                .order_by(Pipeline.position, Pipeline.created_at, Pipeline.id)
                .limit(1),
            )
        )
    ).scalars().first()
    if pipeline is None:
        raise ApiError("ERR_NO_PIPELINE", "create a pipeline first", 400)
    stage: Stage | None = (
        await session.execute(
            repo.tenant_filter(
                Stage,
                select(Stage)
                .where(Stage.pipeline_id == pipeline.id)
                .order_by(Stage.position, Stage.id)
                .limit(1),
            )
        )
    ).scalars().first()
    if stage is None:
        raise ApiError("ERR_NO_PIPELINE", "pipeline has no stages", 400)
    return pipeline, stage


async def convert_entry(
    session: AsyncSession,
    repo: TenantRepository,
    entry_id: uuid.UUID,
    actor_id: uuid.UUID,
    role: str,
    *,
    name: str | None = None,
) -> dict[str, Any]:
    """Capture-to-deal chip (FR-503, 02_AppFlow §3): confirm/correct the
    suggested name → deal in the default pipeline, stage 1 → entry done."""
    entry = await _inbox_entry(session, repo, entry_id)
    if entry.status != "new":
        raise ApiError("ERR_CONFLICT", "inbox entry already triaged", 409)
    contact: Contact | None = (
        await session.execute(
            repo.tenant_filter(
                Contact,
                select(Contact).where(
                    Contact.id == entry.contact_id, Contact.deleted_at.is_(None)
                ),
            )
        )
    ).scalars().first()
    if contact is None:
        raise ApiError("ERR_NOT_FOUND", "contact not found", 404)
    pipeline, stage = await _default_pipeline_stage(session, repo)
    # editable suggestion: request name wins, then the parked heuristic
    # (message-text first line), then the phone fallback (same heuristic)
    title = (name or "").strip() or entry.suggested_name or suggest_deal_name(
        None, contact.primary_phone
    )
    deal = await deals_service.create_deal(
        session,
        repo.tenant_id,
        actor_id,
        role,
        deals_service.DealCreateIn(
            title=title,
            pipeline_id=pipeline.id,
            stage_id=stage.id,
            contact_id=contact.id,
            owner_id=contact.owner_id,
        ),
    )
    entry.status = "done"
    return {"deal_id": deal["id"], "entry_id": str(entry.id), "status": "done"}


async def resolve_entry(
    session: AsyncSession,
    repo: TenantRepository,
    entry_id: uuid.UUID,
    *,
    dismissed: bool = False,
) -> dict[str, Any]:
    """Triage without a deal: mark handled (done) or archive (dismissed)."""
    entry = await _inbox_entry(session, repo, entry_id)
    if entry.status != "new":
        raise ApiError("ERR_CONFLICT", "inbox entry already triaged", 409)
    entry.status = "dismissed" if dismissed else "done"
    return {"id": str(entry.id), "status": entry.status}
