"""P2.17 push service spec (FR-403, 02_AppFlow §5).

Table ruled in (R-J1 — 05_Schema §2 has no push_subscriptions table): id /
tenant_id / user_id / endpoint TEXT UNIQUE / keys_p256dh / keys_auth /
platform ('win'|'android'|'ios-install') / user_agent / created_at /
last_used_at, index (tenant_id, user_id). Subscribe is an upsert keyed by
endpoint (R-J6); unsubscribe is idempotent; send prunes subscriptions the
push service reports as gone (404/410, R-J7) and touches last_used_at on
delivery. Payloads carry structured data only — the service worker composes
the user-visible notification (i18n stays frontend, hard rule 4).

R-J3: tests generate a throwaway VAPID keypair with cryptography (transitive
dep of pywebpush); py_vapid is NOT added to requirements.
"""

import asyncio
import base64
import json
import uuid
from datetime import datetime, timedelta, timezone

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.core.responses import ApiError
from app.core.tenant import tenant_guc_sql
from app.db.repository import TenantRepository
from app.db.session import SessionLocal, SyncSessionLocal
from tests.db_fixture import migrated_db, pg_engines  # noqa: F401

TENANT_A = "11111111-1111-4111-8111-111111111111"
TENANT_B = "22222222-2222-4222-8222-222222222222"
USER_A = "33333333-3333-4333-8333-333333333333"
USER_B = "44444444-4444-4444-8444-444444444444"
CONTACT = "55555555-5555-4555-8555-555555555555"


# ---------------------------------------------------------------------------
# R-J3: throwaway VAPID keypair — raw base64url P-256 private key, the same
# format the PUSH_VAPID_PRIVATE_KEY env carries (public key is for the
# browser subscribe call, P3 frontend slice).
# ---------------------------------------------------------------------------


def gen_vapid() -> tuple[str, str]:
    from cryptography.hazmat.primitives.asymmetric import ec

    def b64(raw: bytes) -> str:
        return base64.urlsafe_b64encode(raw).rstrip(b"=").decode()

    key = ec.generate_private_key(ec.SECP256R1())
    priv = key.private_numbers().private_value.to_bytes(32, "big")
    pn = key.public_key().public_numbers()
    point = b"\x04" + pn.x.to_bytes(32, "big") + pn.y.to_bytes(32, "big")
    return b64(priv), b64(point)


VAPID_PRIV, VAPID_PUB = gen_vapid()

SUBJECT = "mailto:test@example.com"


@pytest.fixture()
def vapid_env(monkeypatch):
    monkeypatch.setenv("PUSH_VAPID_PRIVATE_KEY", VAPID_PRIV)
    monkeypatch.setenv("PUSH_VAPID_SUBJECT", SUBJECT)
    from app.core.config import get_settings

    get_settings.cache_clear()
    yield
    get_settings.cache_clear()


class FakePush:
    """pywebpush.webpush stand-in: records calls; per-endpoint status codes
    raise with a fake response (410/404 = gone, 500 = transient)."""

    def __init__(self, failures: dict[str, int] | None = None) -> None:
        self.calls: list[dict[str, object]] = []
        self.failures = failures or {}

    def __call__(
        self, subscription_info, data=None, vapid_private_key=None, vapid_claims=None, **kw
    ) -> None:
        endpoint = subscription_info["endpoint"]
        self.calls.append(
            {
                "endpoint": endpoint,
                "keys": subscription_info.get("keys"),
                "data": data,
                "vapid": vapid_private_key,
                "claims": vapid_claims,
            }
        )
        status = self.failures.get(endpoint)
        if status:
            from pywebpush import WebPushException

            response = type("R", (), {"status_code": status, "text": "boom"})()
            raise WebPushException(f"endpoint said {status}", response=response)


@pytest.fixture()
def seeded(migrated_db, pg_engines):  # noqa: F811
    admin, _app = pg_engines
    with admin.begin() as conn:
        conn.execute(
            text("INSERT INTO workspaces (id, name) VALUES (:a, 'A'), (:b, 'B')"),
            {"a": TENANT_A, "b": TENANT_B},
        )
        conn.execute(
            text(
                "INSERT INTO users (id, phone) VALUES"
                " (:ua, '+8801700000001'), (:ub, '+8801700000002')"
            ),
            {"ua": USER_A, "ub": USER_B},
        )
        conn.execute(
            text(
                "INSERT INTO contacts (id, tenant_id, name, primary_phone, owner_id, created_by)"
                " VALUES (:c, :a, 'C', '+8801700000099', :ua, :ua)"
            ),
            {"c": CONTACT, "a": TENANT_A, "ua": USER_A},
        )
    yield admin
    with admin.begin() as conn:
        for stmt in (
            "DELETE FROM push_subscriptions",
            "DELETE FROM activities",
            "DELETE FROM contacts",
            "DELETE FROM users",
            "DELETE FROM workspaces",
        ):
            conn.execute(text(stmt))


def _subscribe(
    tid: str,
    uid: str,
    endpoint: str,
    platform: str = "android",
    keys: dict[str, str] | None = None,
    user_agent: str | None = None,
) -> dict:
    from app.services import push_service

    async def run() -> dict:
        async with SessionLocal() as session, session.begin():
            await session.execute(text(tenant_guc_sql(uuid.UUID(tid))))
            repo = TenantRepository(session, uuid.UUID(tid))
            return await push_service.subscribe(
                session,
                repo,
                uuid.UUID(uid),
                push_service.SubscribeIn(
                    endpoint=endpoint,
                    keys=keys or {"p256dh": "p256dh-key", "auth": "auth-key"},
                    platform=platform,
                    user_agent=user_agent,
                ),
            )

    return asyncio.run(run())


def _unsubscribe(tid: str, endpoint: str) -> dict:
    from app.services import push_service

    async def run() -> dict:
        async with SessionLocal() as session, session.begin():
            await session.execute(text(tenant_guc_sql(uuid.UUID(tid))))
            repo = TenantRepository(session, uuid.UUID(tid))
            return await push_service.unsubscribe(session, repo, endpoint)

    return asyncio.run(run())


def _send_sync(payload: dict, tid: str = TENANT_A) -> dict[str, int]:
    from app.services import push_service

    with SyncSessionLocal() as session, session.begin():
        session.execute(text(tenant_guc_sql(uuid.UUID(tid))))
        return push_service.send_to_tenant(session, uuid.UUID(tid), payload)


def _remind_sync(tid: str = TENANT_A) -> dict[str, int]:
    from app.services import push_service

    with SyncSessionLocal() as session, session.begin():
        session.execute(text(tenant_guc_sql(uuid.UUID(tid))))
        return push_service.send_task_reminders(session, uuid.UUID(tid))


# ---------------------------------------------------------------------------
# Validation at the trust boundary (no DB)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad",
    [
        {
            "endpoint": "http://push.example.com/x",
            "keys": {"p256dh": "k", "auth": "a"},
            "platform": "android",
        },
        {
            "endpoint": "https://push.example.com/x",
            "keys": {"p256dh": "", "auth": "a"},
            "platform": "android",
        },
        {
            "endpoint": "https://push.example.com/x",
            "keys": {"p256dh": "k"},
            "platform": "android",
        },
        {
            "endpoint": "https://push.example.com/x",
            "keys": {"p256dh": "k", "auth": "a"},
            "platform": "windows",
        },
        {
            "endpoint": "ftp://push.example.com/x",
            "keys": {"p256dh": "k", "auth": "a"},
            "platform": "ios-install",
        },
    ],
)
def test_subscribe_rejects_bad_envelopes(bad):
    from app.services import push_service

    with pytest.raises(ValueError):
        push_service.SubscribeIn(**bad)


def test_subscribe_accepts_leased_platforms():
    from app.services import push_service

    for platform in ("win", "android", "ios-install"):
        ok = push_service.SubscribeIn(
            endpoint="https://push.example.com/x",
            keys={"p256dh": "k", "auth": "a"},
            platform=platform,
        )
        assert ok.platform == platform


def test_send_requires_vapid_configured(seeded):  # noqa: F811
    # no vapid_env fixture → settings defaults empty → fail closed
    _subscribe(TENANT_A, USER_A, "https://push.example.com/no-vapid")
    with pytest.raises(ApiError) as excinfo:
        _send_sync({"kind": "ping"})
    assert excinfo.value.status == 503
    assert excinfo.value.code == "ERR_PROVIDER"


# ---------------------------------------------------------------------------
# Subscribe / unsubscribe (app-role engine + RLS GUC)
# ---------------------------------------------------------------------------


def test_subscribe_persists_endpoint_keys_platform(seeded, pg_engines):  # noqa: F811
    data = _subscribe(
        TENANT_A,
        USER_A,
        "https://push.example.com/ep-1",
        platform="ios-install",
        user_agent="Mozilla/5.0 iPhone",
    )
    assert data["endpoint"] == "https://push.example.com/ep-1"
    assert data["platform"] == "ios-install"
    admin, _app = pg_engines
    with admin.begin() as conn:
        row = conn.execute(
            text(
                "SELECT tenant_id, user_id, keys_p256dh, keys_auth, platform, user_agent"
                " FROM push_subscriptions"
            )
        ).mappings().one()
        assert str(row["tenant_id"]) == TENANT_A
        assert str(row["user_id"]) == USER_A
        assert row["keys_p256dh"] == "p256dh-key"
        assert row["keys_auth"] == "auth-key"
        assert row["platform"] == "ios-install"
        assert row["user_agent"] == "Mozilla/5.0 iPhone"


def test_subscribe_upserts_rotated_keys_same_endpoint(seeded, pg_engines):  # noqa: F811
    # R-J6: PushManager.subscribe returns the same endpoint with fresh keys
    _subscribe(TENANT_A, USER_A, "https://push.example.com/ep-1")
    data = _subscribe(
        TENANT_A,
        USER_A,
        "https://push.example.com/ep-1",
        keys={"p256dh": "rotated", "auth": "rot2"},
    )
    assert data["updated"] is True
    admin, _app = pg_engines
    with admin.begin() as conn:
        rows = conn.execute(text("SELECT keys_p256dh FROM push_subscriptions")).fetchall()
        assert len(rows) == 1
        assert rows[0][0] == "rotated"


def test_subscribe_other_tenant_same_endpoint_conflicts(seeded):  # noqa: F811
    # endpoint is globally unique (R-J1); tenant B claiming tenant A's endpoint
    # must surface as a clean conflict, not a raw IntegrityError
    _subscribe(TENANT_A, USER_A, "https://push.example.com/ep-shared")
    with pytest.raises(ApiError) as excinfo:
        _subscribe(TENANT_B, USER_B, "https://push.example.com/ep-shared")
    assert excinfo.value.code == "ERR_CONFLICT"
    assert excinfo.value.status == 409


def test_platform_check_enforced_in_db(seeded):  # noqa: F811
    admin = seeded
    with admin.begin() as conn, pytest.raises(IntegrityError):
        conn.execute(
            text(
                "INSERT INTO push_subscriptions (tenant_id, user_id, endpoint,"
                " keys_p256dh, keys_auth, platform)"
                " VALUES (:t, :u, 'https://push.example.com/x', 'k', 'a', 'linux')"
            ),
            {"t": TENANT_A, "u": USER_A},
        )


def test_unsubscribe_removes_and_is_idempotent(seeded, pg_engines):  # noqa: F811
    _subscribe(TENANT_A, USER_A, "https://push.example.com/ep-1")
    out = _unsubscribe(TENANT_A, "https://push.example.com/ep-1")
    assert out == {"endpoint": "https://push.example.com/ep-1", "deleted": True}
    out2 = _unsubscribe(TENANT_A, "https://push.example.com/ep-1")
    assert out2 == {"endpoint": "https://push.example.com/ep-1", "deleted": False}
    admin, _app = pg_engines
    with admin.begin() as conn:
        assert conn.execute(text("SELECT count(*) FROM push_subscriptions")).scalar() == 0


# ---------------------------------------------------------------------------
# Send path (worker context: sync session + tenant GUC, like run_in_tenant)
# ---------------------------------------------------------------------------


def test_send_to_tenant_iterates_and_touches_last_used(seeded, pg_engines, monkeypatch, vapid_env):  # noqa: F811
    _subscribe(TENANT_A, USER_A, "https://push.example.com/ep-1")
    _subscribe(TENANT_A, USER_B, "https://push.example.com/ep-2")
    admin, _app = pg_engines
    old = datetime.now(timezone.utc) - timedelta(days=1)
    with admin.begin() as conn:
        conn.execute(text("UPDATE push_subscriptions SET last_used_at = :ts"), {"ts": old})

    fake = FakePush()
    from app.services import push_service

    monkeypatch.setattr(push_service, "webpush", fake)
    counts = _send_sync({"kind": "ping"})
    assert counts == {"sent": 2, "pruned": 0}
    assert {c["endpoint"] for c in fake.calls} == {
        "https://push.example.com/ep-1",
        "https://push.example.com/ep-2",
    }
    call = fake.calls[0]
    assert json.loads(str(call["data"])) == {"kind": "ping"}
    assert call["vapid"] == VAPID_PRIV
    assert call["claims"] == {"sub": SUBJECT}
    assert call["keys"] == {"p256dh": "p256dh-key", "auth": "auth-key"}
    with admin.begin() as conn:
        for ts in conn.execute(text("SELECT last_used_at FROM push_subscriptions")).fetchall():
            assert ts[0] > old


def test_send_prunes_gone_subscriptions(seeded, pg_engines, monkeypatch, vapid_env):  # noqa: F811
    # R-J7: 410 Gone (and 404) mean the subscription is dead — delete it
    _subscribe(TENANT_A, USER_A, "https://push.example.com/ep-gone")
    _subscribe(TENANT_A, USER_B, "https://push.example.com/ep-live")
    fake = FakePush(failures={"https://push.example.com/ep-gone": 410})
    from app.services import push_service

    monkeypatch.setattr(push_service, "webpush", fake)
    counts = _send_sync({"kind": "ping"})
    assert counts == {"sent": 1, "pruned": 1}
    admin, _app = pg_engines
    with admin.begin() as conn:
        rows = conn.execute(text("SELECT endpoint FROM push_subscriptions")).fetchall()
        remaining = {r[0] for r in rows}
        assert remaining == {"https://push.example.com/ep-live"}


def test_send_prunes_404_too(seeded, pg_engines, monkeypatch, vapid_env):  # noqa: F811
    _subscribe(TENANT_A, USER_A, "https://push.example.com/ep-gone")
    fake = FakePush(failures={"https://push.example.com/ep-gone": 404})
    from app.services import push_service

    monkeypatch.setattr(push_service, "webpush", fake)
    assert _send_sync({"kind": "ping"}) == {"sent": 0, "pruned": 1}


def test_send_keeps_subscription_on_transient_error(seeded, pg_engines, monkeypatch, vapid_env):  # noqa: F811
    _subscribe(TENANT_A, USER_A, "https://push.example.com/ep-flaky")
    _subscribe(TENANT_A, USER_B, "https://push.example.com/ep-live")
    fake = FakePush(failures={"https://push.example.com/ep-flaky": 500})
    from app.services import push_service

    monkeypatch.setattr(push_service, "webpush", fake)
    assert _send_sync({"kind": "ping"}) == {"sent": 1, "pruned": 0}
    admin, _app = pg_engines
    with admin.begin() as conn:
        assert conn.execute(text("SELECT count(*) FROM push_subscriptions")).scalar() == 2


def test_send_scoped_to_tenant(seeded, monkeypatch, vapid_env):  # noqa: F811
    _subscribe(TENANT_A, USER_A, "https://push.example.com/ep-a")
    fake = FakePush()
    from app.services import push_service

    monkeypatch.setattr(push_service, "webpush", fake)
    assert _send_sync({"kind": "ping"}, tid=TENANT_B) == {"sent": 0, "pruned": 0}
    assert fake.calls == []


# ---------------------------------------------------------------------------
# Reminder send: overdue open tasks → push to the assignee's subscriptions
# ---------------------------------------------------------------------------


def _add_activity(
    admin, aid: str, subject: str, assignee: str, due_offset_hours: float, status: str = "open"
) -> None:
    due = datetime.now(timezone.utc) + timedelta(hours=due_offset_hours)
    with admin.begin() as conn:
        conn.execute(
            text(
                "INSERT INTO activities (id, tenant_id, type, subject, status, due_at,"
                " assignee_id, contact_id, created_by)"
                " VALUES (:i, :t, 'task', :s, :st, :d, :asg, :c, :cb)"
            ),
            {
                "i": aid,
                "t": TENANT_A,
                "s": subject,
                "st": status,
                "d": due,
                "asg": assignee,
                "c": CONTACT,
                "cb": USER_A,
            },
        )


def test_send_task_reminders_targets_assignee_subscriptions(seeded, monkeypatch, vapid_env):  # noqa: F811
    admin = seeded
    _subscribe(TENANT_A, USER_A, "https://push.example.com/ep-a")
    _subscribe(TENANT_B, USER_B, "https://push.example.com/ep-b")
    _add_activity(admin, str(uuid.uuid4()), "Overdue one", USER_A, -2)
    _add_activity(admin, str(uuid.uuid4()), "Overdue two", USER_A, -1)
    _add_activity(admin, str(uuid.uuid4()), "Due later", USER_A, 24)
    _add_activity(admin, str(uuid.uuid4()), "Overdue done", USER_A, -3, status="done")

    fake = FakePush()
    from app.services import push_service

    monkeypatch.setattr(push_service, "webpush", fake)
    counts = _remind_sync(TENANT_A)
    assert counts == {"sent": 1, "pruned": 0}
    assert len(fake.calls) == 1
    payload = json.loads(str(fake.calls[0]["data"]))
    assert payload["kind"] == "task_reminder"
    assert payload["count"] == 2
    assert sorted(payload["subjects"]) == ["Overdue one", "Overdue two"]
    assert payload["url"] == "/activities?view=today"


def test_send_task_reminders_no_overdue_no_send(seeded, monkeypatch, vapid_env):  # noqa: F811
    admin = seeded
    _subscribe(TENANT_A, USER_A, "https://push.example.com/ep-a")
    _add_activity(admin, str(uuid.uuid4()), "Due later", USER_A, 24)
    fake = FakePush()
    from app.services import push_service

    monkeypatch.setattr(push_service, "webpush", fake)
    assert _remind_sync(TENANT_A) == {"sent": 0, "pruned": 0}
    assert fake.calls == []


def test_send_task_reminders_prunes_gone(seeded, monkeypatch, vapid_env):  # noqa: F811
    admin = seeded
    _subscribe(TENANT_A, USER_A, "https://push.example.com/ep-gone")
    _add_activity(admin, str(uuid.uuid4()), "Overdue", USER_A, -1)
    fake = FakePush(failures={"https://push.example.com/ep-gone": 410})
    from app.services import push_service

    monkeypatch.setattr(push_service, "webpush", fake)
    assert _remind_sync(TENANT_A) == {"sent": 0, "pruned": 1}
