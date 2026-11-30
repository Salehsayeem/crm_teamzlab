"""P1.5 auth logic — pure decisions, local TDD (DB flows: CI per R-P06)."""

import os
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import text

from tests.db_fixture import migrated_db, pg_engines  # noqa: F401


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


# ---------------------------------------------------------------------------
# P2.15 login audit (FR-905) — DB-bound (R-P06): a successful OTP login must
# append an auth.login audit row with actor + ip.
# ---------------------------------------------------------------------------

LOGIN_TENANT = "11111111-1111-4111-8111-111111111111"
LOGIN_USER = "33333333-3333-4333-8333-333333333333"
LOGIN_PHONE = "+8801700000042"


@pytest.fixture()
def login_seed(migrated_db, pg_engines):  # noqa: F811
    admin, _app = pg_engines
    os.environ["DATABASE_URL"] = os.environ["TEST_DATABASE_URL"]
    os.environ["APP_DATABASE_URL"] = os.environ["TEST_APP_DATABASE_URL"]
    from app.core.config import get_settings
    from app.db.session import reset_engines

    get_settings.cache_clear()
    reset_engines()
    with admin.begin() as conn:
        conn.execute(text("DELETE FROM audit_logs"))
        conn.execute(
            text(
                "INSERT INTO workspaces (id, name) VALUES (:a, 'A') "
                "ON CONFLICT (id) DO NOTHING"
            ),
            {"a": LOGIN_TENANT},
        )
        conn.execute(
            text(
                "INSERT INTO users (id, phone) VALUES (:u, :p) "
                "ON CONFLICT (id) DO NOTHING"
            ),
            {"u": LOGIN_USER, "p": LOGIN_PHONE},
        )
        conn.execute(
            text(
                "INSERT INTO user_memberships (tenant_id, user_id, role, joined_at) "
                "VALUES (:a, :u, 'owner', now()) ON CONFLICT DO NOTHING"
            ),
            {"a": LOGIN_TENANT, "u": LOGIN_USER},
        )
    yield
    with admin.begin() as conn:
        for stmt in (
            "DELETE FROM audit_logs",
            "DELETE FROM refresh_tokens",
            "DELETE FROM otp_codes",
            "DELETE FROM user_memberships",
            "DELETE FROM users",
            "DELETE FROM workspaces",
        ):
            conn.execute(text(stmt))
    os.environ.pop("DATABASE_URL", None)
    os.environ.pop("APP_DATABASE_URL", None)
    from app.core.config import get_settings
    from app.db.session import reset_engines

    get_settings.cache_clear()
    reset_engines()


def test_login_writes_auth_login_audit(login_seed, pg_engines):  # noqa: F811
    import asyncio

    from sqlalchemy import text as _text

    from app.core.security import hash_otp_code
    from app.db.session import SessionLocal
    from app.services import auth_service

    admin, _app = pg_engines
    code = "654321"
    with admin.begin() as conn:
        conn.execute(
            _text(
                "INSERT INTO otp_codes (purpose, target, code_hash, expires_at) "
                "VALUES ('login', :t, :h, now() + interval '5 minutes')"
            ),
            {"t": LOGIN_PHONE, "h": hash_otp_code("login", LOGIN_PHONE, code)},
        )

    async def scenario():
        async with SessionLocal() as session:
            async with session.begin():
                # R-H6 (pre-existing, out of P2.15 scope): _default_membership
                # reads user_memberships across RLS, but auth flows run outside
                # tenant_session with no tenant GUC — on a fresh connection the
                # lookup sees zero rows and login 403s (ERR_NO_WORKSPACE). The
                # 05_Schema §3 contract needs a user-scoped visibility rule;
                # until that lands, the DB-bound login path needs the GUC set
                # here. The audit hook itself is GUC-independent (bare-session
                # write asserted below).
                from app.core.tenant import tenant_guc_sql

                await session.execute(
                    _text(tenant_guc_sql(uuid.UUID(LOGIN_TENANT)))
                )
                tokens, user, tid, role, new_user = await auth_service.verify_otp(
                    session, LOGIN_PHONE, "login", code, ip="203.0.113.9"
                )
                assert str(tid) == LOGIN_TENANT
                assert role == "owner"
                assert new_user is False
                assert tokens["access_token"]

    asyncio.run(scenario())

    # bare get_db shape (NO GUC): log() must set the tenant GUC itself or the
    # RLS WITH CHECK would reject the audit insert
    from app.services import audit_service

    async def bare_write():
        async with SessionLocal() as session:
            async with session.begin():
                await audit_service.log(
                    session,
                    uuid.UUID(LOGIN_TENANT),
                    "auth.login",
                    ip="203.0.113.9",
                )

    asyncio.run(bare_write())

    with admin.connect() as conn:
        rows = conn.execute(
            _text("SELECT action, actor_type, actor_id, ip FROM audit_logs")
        ).fetchall()
    assert len(rows) == 2
    login_row = next(r for r in rows if r[2] is not None)  # actor from verify_otp
    bare_row = next(r for r in rows if r[2] is None)  # hook wrote it without GUC
    assert login_row[0] == "auth.login"
    assert login_row[1] == "user"
    assert str(login_row[2]) == LOGIN_USER
    assert str(login_row[3]) == "203.0.113.9"
    assert bare_row[0] == "auth.login"
    assert bare_row[1] == "user"
    assert str(bare_row[3]) == "203.0.113.9"
