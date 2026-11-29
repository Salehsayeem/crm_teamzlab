"""Auth primitives: argon2id passwords (04_TRD §4.1), JWT access tokens,
opaque refresh tokens (sha256-hashed at rest), OTP codes, and the pure
decision functions for OTP verification and refresh rotation."""

import hashlib
import secrets
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Literal

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError

from app.core.config import get_settings

_pwd = PasswordHasher()

OtpDecision = Literal["accept", "expired", "locked", "mismatch", "consumed"]


def hash_password(password: str) -> str:
    return _pwd.hash(password)


def verify_password(password: str, password_hash: str) -> bool:
    try:
        return _pwd.verify(password_hash, password)
    except VerifyMismatchError:
        return False


def create_access_token(
    *,
    sub: uuid.UUID,
    tid: uuid.UUID,
    role: str,
    expires_in: int | None = None,
) -> str:
    s = get_settings()
    now = datetime.now(timezone.utc)
    seconds = expires_in if expires_in is not None else s.access_ttl_minutes * 60
    payload = {
        "sub": str(sub),
        "tid": str(tid),
        "role": role,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(seconds=seconds)).timestamp()),
    }
    return jwt.encode(payload, s.jwt_secret, algorithm=s.jwt_alg)


def decode_access_token(token: str) -> dict[str, Any]:
    s = get_settings()
    payload: dict[str, Any] = jwt.decode(token, s.jwt_secret, algorithms=[s.jwt_alg])
    return payload


def new_refresh_token() -> str:
    return secrets.token_urlsafe(48)


def hash_refresh_token(raw: str) -> str:
    return hashlib.sha256(raw.encode()).hexdigest()


def new_otp_code() -> str:
    return f"{secrets.randbelow(1000000):06d}"


def hash_otp_code(purpose: str, target: str, code: str) -> str:
    return hashlib.sha256(f"{purpose}:{target}:{code}".encode()).hexdigest()


def evaluate_otp(row: dict[str, Any], code_hash: str, now: datetime) -> OtpDecision:
    # 5-attempt cap (SRS: 5 failures max; counter reaching 5 locks — R-P10)
    if row["consumed_at"] is not None:
        return "consumed"
    if row["expires_at"] < now:
        return "expired"
    if row["attempts"] >= 5:
        return "locked"
    if row["code_hash"] != code_hash:
        return "mismatch"
    return "accept"


def make_refresh_row(
    *, family_id: uuid.UUID, expires_at: datetime, revoked_at: datetime | None
) -> dict[str, Any]:
    return {"family_id": family_id, "expires_at": expires_at, "revoked_at": revoked_at}


def decide_refresh(
    row: dict[str, Any] | None, presented_raw: str, now: datetime
) -> tuple[str, dict[str, Any] | None]:
    """Pure rotation decision: rotate | revoke_family | reject (05_Schema §3 —
    reuse of a revoked token revokes the whole family)."""
    if row is None:
        return "reject", None
    if row["revoked_at"] is not None:
        return "revoke_family", row
    if row["expires_at"] < now:
        return "reject", row
    return "rotate", row


def create_invite_token(
    *,
    tid: uuid.UUID,
    role: str,
    target: str,
    expires_in: int | None = None,
) -> str:
    s = get_settings()
    now = datetime.now(timezone.utc)
    seconds = expires_in if expires_in is not None else s.invite_ttl_hours * 3600
    payload = {
        "purpose": "invite",
        "tid": str(tid),
        "role": role,
        "target": target,
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(seconds=seconds)).timestamp()),
    }
    return jwt.encode(payload, s.jwt_secret, algorithm=s.jwt_alg)


def decode_invite_token(token: str) -> dict[str, Any]:
    s = get_settings()
    payload: dict[str, Any] = jwt.decode(token, s.jwt_secret, algorithms=[s.jwt_alg])
    if payload.get("purpose") != "invite":
        raise jwt.InvalidTokenError("not an invite token")
    return payload
