"""P1.5 auth logic — pure decisions, local TDD (DB flows: CI per R-P06)."""

import uuid
from datetime import datetime, timedelta, timezone

import pytest


def test_password_hash_roundtrip():
    from app.core.security import hash_password, verify_password

    h = hash_password("s3cret!")
    assert h != "s3cret!"
    assert verify_password("s3cret!", h)
    assert not verify_password("wrong", h)


def test_jwt_roundtrip_claims():
    from app.core.security import create_access_token, decode_access_token

    sub, tid = uuid.uuid4(), uuid.uuid4()
    token = create_access_token(sub=sub, tid=tid, role="owner")
    claims = decode_access_token(token)
    assert str(claims["sub"]) == str(sub)
    assert str(claims["tid"]) == str(tid)
    assert claims["role"] == "owner"


def test_jwt_expired_rejected():
    from app.core.security import create_access_token, decode_access_token

    token = create_access_token(
        sub=uuid.uuid4(), tid=uuid.uuid4(), role="owner", expires_in=-1
    )
    with pytest.raises(Exception):
        decode_access_token(token)


def test_refresh_token_hash_is_opaque_and_stable():
    from app.core.security import hash_refresh_token, new_refresh_token

    raw1, raw2 = new_refresh_token(), new_refresh_token()
    assert raw1 != raw2
    assert len(raw1) >= 32
    assert hash_refresh_token(raw1) == hash_refresh_token(raw1)
    assert hash_refresh_token(raw1) != hash_refresh_token(raw2)


def test_otp_code_six_digits():
    from app.core.security import new_otp_code

    code = new_otp_code()
    assert len(code) == 6
    assert code.isdigit()


def test_otp_hash_binds_purpose_target_code():
    from app.core.security import hash_otp_code

    a = hash_otp_code("signup", "+8801700000000", "123456")
    assert a == hash_otp_code("signup", "+8801700000000", "123456")
    assert a != hash_otp_code("login", "+8801700000000", "123456")
    assert a != hash_otp_code("signup", "+8801799999999", "123456")


def _otp_row(*, created_offset_s=0, attempts=0, consumed_at=None, ttl_s=300):
    now = datetime.now(timezone.utc)
    created = now - timedelta(seconds=created_offset_s)
    return {
        "code_hash": "x",
        "created_at": created,
        "expires_at": created + timedelta(seconds=ttl_s),
        "attempts": attempts,
        "consumed_at": consumed_at,
    }


def test_otp_decision_accepts_valid():
    from app.core.security import evaluate_otp

    assert evaluate_otp(_otp_row(), "x", datetime.now(timezone.utc)) == "accept"


def test_otp_decision_rejects_expired():
    from app.core.security import evaluate_otp

    assert (
        evaluate_otp(_otp_row(created_offset_s=400), "x", datetime.now(timezone.utc))
        == "expired"
    )


def test_otp_decision_locks_at_five_attempts():
    from app.core.security import evaluate_otp

    assert evaluate_otp(_otp_row(attempts=5), "x", datetime.now(timezone.utc)) == "locked"


def test_otp_decision_rejects_wrong_code():
    from app.core.security import evaluate_otp

    assert evaluate_otp(_otp_row(), "different", datetime.now(timezone.utc)) == "mismatch"


def test_otp_decision_rejects_consumed():
    from app.core.security import evaluate_otp

    now = datetime.now(timezone.utc)
    assert evaluate_otp(_otp_row(consumed_at=now), "x", now) == "consumed"


def test_refresh_family_rotation_decision():
    from app.core.security import decide_refresh, make_refresh_row

    now = datetime.now(timezone.utc)
    family = uuid.uuid4()
    active = make_refresh_row(
        family_id=family, expires_at=now + timedelta(days=10), revoked_at=None
    )
    assert decide_refresh(active, "presented-raw", now) == ("rotate", active)

    reused = make_refresh_row(
        family_id=family,
        expires_at=now + timedelta(days=10),
        revoked_at=now - timedelta(hours=1),
    )
    assert decide_refresh(reused, "presented-raw", now)[0] == "revoke_family"

    expired = make_refresh_row(
        family_id=family, expires_at=now - timedelta(days=1), revoked_at=None
    )
    assert decide_refresh(expired, "presented-raw", now)[0] == "reject"

    assert decide_refresh(None, "bogus", now)[0] == "reject"
