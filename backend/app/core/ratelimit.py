"""Per-user API rate limit — 60 req/min (04_TRD §4.6, SRS NFR-10).

Scope decision (docs silent): only requests carrying a VALID bearer token are
counted, keyed on the JWT sub — an unauthenticated request has no user to
charge, and its paths are covered separately (auth 5/min/IP in auth_service,
signature-verified webhooks, the no-auth /healthz probe). Invalid/absent
tokens pass through untouched; the endpoint dependencies still answer 401 as
before. Breach shape is the house envelope (docs silent on it): the same
ERR_RATE_LIMIT 429 the auth limiter raises."""

import uuid
from collections.abc import Awaitable, Callable

import jwt
from fastapi import Request, Response
from fastapi.responses import JSONResponse

from app.core.responses import err
from app.core.security import decode_access_token
from app.core.stores import get_ttl_store

REQUESTS_PER_MIN = 60  # 04_TRD §4.6 / SRS NFR-10
WINDOW_SECONDS = 60


def _bearer_sub(request: Request) -> str | None:
    auth = request.headers.get("Authorization", "")
    if not auth.startswith("Bearer "):
        return None
    try:
        payload = decode_access_token(auth[7:])
        return str(uuid.UUID(payload["sub"]))  # same validation as get_claims
    except (jwt.PyJWTError, KeyError, ValueError):
        return None


async def user_rate_limit(
    request: Request, call_next: Callable[[Request], Awaitable[Response]]
) -> Response:
    sub = _bearer_sub(request)
    # /healthz is the uptime probe (04_TRD §6: no auth, no DB) — it must
    # answer even when a stray bearer token would otherwise charge a user;
    # docs name no other exemption
    if sub is None or request.url.path == "/healthz":
        return await call_next(request)
    count = get_ttl_store().hit(f"rl:user:{sub}", WINDOW_SECONDS)
    if count > REQUESTS_PER_MIN:
        return JSONResponse(
            status_code=429, content=err("ERR_RATE_LIMIT", "too many requests")
        )
    return await call_next(request)
