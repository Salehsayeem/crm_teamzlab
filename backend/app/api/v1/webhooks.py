"""Meta webhook endpoints (FR-501) — NO auth dependency: the X-Hub-Signature-
256 check IS the auth and runs BEFORE any body parsing (04_TRD §3). Rate
limiting intentionally skipped — traffic is Meta's infrastructure. Not wired
into app.main — the controller mounts it."""

import hmac
import json
from typing import Any

from fastapi import APIRouter, Request
from fastapi.responses import PlainTextResponse, Response

from app.core.config import get_settings
from app.core.responses import ApiError, ok
from app.integrations.whatsapp import verify_signature
from app.services import whatsapp_service

router = APIRouter(prefix="/webhooks", tags=["webhooks"])


@router.get("/whatsapp")
async def verify_subscription(request: Request) -> Response:
    """Meta subscription handshake. The challenge must be echoed as the bare
    response body — an envelope would fail Graph's handshake check."""
    params = request.query_params
    settings = get_settings()
    mode = params.get("hub.mode") or ""
    token = params.get("hub.verify_token") or ""
    challenge = params.get("hub.challenge") or ""
    if (
        mode != "subscribe"
        or not challenge
        or not settings.whatsapp_verify_token
        or not hmac.compare_digest(token, settings.whatsapp_verify_token)
    ):
        raise ApiError("ERR_FORBIDDEN", "webhook verification failed", 403)
    return PlainTextResponse(challenge)


@router.post("/whatsapp")
async def receive(request: Request) -> dict[str, Any]:
    raw = await request.body()
    if not verify_signature(
        get_settings().whatsapp_app_secret,
        raw,
        request.headers.get("X-Hub-Signature-256"),
    ):
        raise ApiError("ERR_UNAUTHORIZED", "invalid signature", 401)
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise ApiError("ERR_VALIDATION", "invalid JSON body", 400) from exc
    counts = await whatsapp_service.process_webhook(payload)
    return ok(counts)
