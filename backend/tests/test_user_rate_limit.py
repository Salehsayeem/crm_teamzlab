"""T5 — per-user API rate limit (04_TRD §4.6 / SRS NFR-10): 60 req/min/user.

Fail-before: on the unfixed tree no limiter middleware exists — the probe
route always answers 404, so every case expecting a 429 (and the still-limited
checks that presuppose one) is red without the middleware.
"""

import uuid

import pytest
from fastapi.testclient import TestClient

from app.core.security import create_access_token
from app.main import app

WINDOW_SECONDS = 60  # "60 req/min" — TRD §4.6 / NFR-10
PROBE = "/api/v1/_rate_limit_probe"  # unmatched route — middleware still runs
USER_A = uuid.uuid5(uuid.NAMESPACE_URL, "rate-limit-user-a")
USER_B = uuid.uuid5(uuid.NAMESPACE_URL, "rate-limit-user-b")


def _headers(sub: uuid.UUID) -> dict[str, str]:
    token = create_access_token(sub=sub, tid=uuid.uuid4(), role="owner")
    return {"Authorization": f"Bearer {token}"}


def _get(client: TestClient, headers: dict[str, str]) -> int:
    return client.get(PROBE, headers=headers).status_code


@pytest.fixture()
def limiter_env(monkeypatch):
    """Fresh store + frozen clock per test; window resets are simulated."""
    import app.core.stores as stores_mod

    clock = {"v": 1000.0}
    monkeypatch.setattr(stores_mod.time, "monotonic", lambda: clock["v"])
    stores_mod.set_ttl_store(stores_mod.InMemoryTTLStore())
    yield clock
    stores_mod.set_ttl_store(stores_mod.InMemoryTTLStore())


@pytest.mark.parametrize(
    ("requests_sent", "expect_429"),
    [
        (59, False),  # within budget — every request passes
        (60, False),  # budget boundary — the 60th in-window request passes
        (61, True),  # the 61st in-window request → 429
    ],
    ids=["within-budget", "budget-boundary", "61st-breaches"],
)
def test_budget_boundary(
    limiter_env, requests_sent: int, expect_429: bool
) -> None:
    client = TestClient(app)
    statuses = [_get(client, _headers(USER_A)) for _ in range(requests_sent)]
    assert statuses[:WINDOW_SECONDS] == [404] * min(requests_sent, WINDOW_SECONDS)
    tail = statuses[WINDOW_SECONDS:]
    if expect_429:
        assert tail and all(s == 429 for s in tail)
    else:
        assert tail == []


def test_429_envelope_shape(limiter_env) -> None:
    # docs silent on breach shape — house convention: the same envelope the
    # auth limiter raises (ERR_RATE_LIMIT / "too many requests", 429)
    client = TestClient(app)
    resp = None
    for _ in range(61):
        resp = client.get(PROBE, headers=_headers(USER_A))
    assert resp is not None
    assert resp.status_code == 429
    assert resp.json() == {
        "ok": False,
        "error": {"code": "ERR_RATE_LIMIT", "message": "too many requests"},
    }
    assert resp.headers["content-type"].startswith("application/json")


def test_window_resets(limiter_env) -> None:
    client = TestClient(app)
    for _ in range(61):
        status = _get(client, _headers(USER_A))
    assert status == 429  # presupposes the limiter — red on the unfixed tree
    limiter_env["v"] += WINDOW_SECONDS + 1
    assert _get(client, _headers(USER_A)) != 429  # fresh window → passes


def test_per_user_isolation(limiter_env) -> None:
    client = TestClient(app)
    for _ in range(61):
        _get(client, _headers(USER_A))
    assert _get(client, _headers(USER_A)) == 429  # A is spent
    # user B's budget is untouched by user A's breach (per-USER keying)
    assert _get(client, _headers(USER_B)) != 429


def test_unauthenticated_requests_not_limited(limiter_env) -> None:
    # scope decision (docs silent): the budget is per-USER — a request with no
    # user cannot consume it; login/OTP paths carry their own 5/min/IP limiter
    client = TestClient(app)
    statuses = [client.get(PROBE).status_code for _ in range(70)]
    assert statuses == [404] * 70


def test_invalid_token_bypasses_and_spends_no_budget(limiter_env) -> None:
    client = TestClient(app)
    bad = {"Authorization": "Bearer not-a-jwt"}
    sent = [client.get(PROBE, headers=bad).status_code for _ in range(70)]
    assert sent == [404] * 70
    # invalid tokens never reached the counter — A's full budget is intact
    assert [_get(client, _headers(USER_A)) for _ in range(60)] == [404] * 60


def test_healthz_exempt_even_with_token(limiter_env) -> None:
    # /healthz is the uptime probe (04_TRD §6: no auth, no DB) — it must
    # answer even when a stray bearer token would otherwise charge a user
    client = TestClient(app)
    for _ in range(61):
        resp = client.get("/healthz", headers=_headers(USER_A))
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}


@pytest.mark.parametrize(
    ("backend", "expected_cls"),
    [("memory", "InMemoryTTLStore"), ("redis", "RedisTTLStore")],
)
def test_store_backend_selection(monkeypatch, backend: str, expected_cls: str) -> None:
    import app.core.config as config_mod
    import app.core.stores as stores_mod

    settings = config_mod.get_settings()
    monkeypatch.setattr(settings, "ttl_store_backend", backend)
    stores_mod.set_ttl_store(None)
    store = stores_mod.get_ttl_store()
    stores_mod.set_ttl_store(None)
    assert type(store).__name__ == expected_cls


def test_redis_store_fails_open_when_unreachable() -> None:
    # Redis outage degrades to the per-process in-memory budget (fail-open):
    # the limit is an abuse guard, not a boundary — it must not 500 the API
    import app.core.stores as stores_mod

    store = stores_mod.RedisTTLStore("redis://localhost:1/0")
    assert store.hit("k", 60) == 1
    assert store.hit("k", 60) == 2
