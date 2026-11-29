"""P1.6 members logic — seat limits (BRS §6) and invite tokens, local TDD."""

import uuid

import pytest


def test_free_plan_seat_cap():
    from app.services.members_service import can_add_user

    assert can_add_user("free", 1) is True
    assert can_add_user("free", 2) is False


def test_starter_seat_cap():
    from app.services.members_service import can_add_user

    assert can_add_user("starter", 4) is True
    assert can_add_user("starter", 5) is False


def test_paid_unlimited_plans():
    from app.services.members_service import can_add_user

    assert can_add_user("pro", 500) is True
    assert can_add_user("business", 500) is True


def test_unknown_plan_is_treated_as_free():
    from app.services.members_service import can_add_user

    assert can_add_user("mystery", 2) is False


def test_invite_token_roundtrip():
    from app.core.security import create_invite_token, decode_invite_token

    tid = uuid.uuid4()
    token = create_invite_token(tid=tid, role="member", target="+8801700000000")
    claims = decode_invite_token(token)
    assert claims["purpose"] == "invite"
    assert claims["tid"] == str(tid)
    assert claims["role"] == "member"
    assert claims["target"] == "+8801700000000"


def test_invite_token_expiry():
    from app.core.security import create_invite_token, decode_invite_token

    token = create_invite_token(
        tid=uuid.uuid4(), role="member", target="a@b.test", expires_in=-1
    )
    with pytest.raises(Exception):
        decode_invite_token(token)
