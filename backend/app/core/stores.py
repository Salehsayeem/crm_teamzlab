"""Key-expiry stores for OTP cooldowns and rate limits.

The in-memory store covers dev/tests and is the default. TTL_STORE_BACKEND=redis
switches every TTL consumer (rate limiter, OTP limiter, plan-limit cache) to the
shared Redis counter so the budget holds across workers (04_TRD §4.6)."""

import time
from typing import Protocol

import redis

from app.core.config import get_settings


class TTLStore(Protocol):
    def hit(self, key: str, window_seconds: int) -> int: ...


class InMemoryTTLStore:
    """Single-process store — dev/tests only; not shared across workers."""

    def __init__(self) -> None:
        self._hits: dict[str, tuple[int, float]] = {}

    def hit(self, key: str, window_seconds: int) -> int:
        now = time.monotonic()
        count, expiry = self._hits.get(key, (0, 0.0))
        if now >= expiry:
            count, expiry = 0, now + window_seconds
        count += 1
        self._hits[key] = (count, expiry)
        return count


class RedisTTLStore:
    """Shared fixed-window counter — one budget across all workers.

    shortcut: INCR+EXPIRE fixed window, not the "Redis token bucket" TRD §4.6
    names (TTLStore carries no bucket state); swap this class, not its callers,
    when smooth burst control is needed. Ops-gated: TTL_STORE_BACKEND=redis."""

    def __init__(self, url: str) -> None:
        self._r: redis.Redis = redis.Redis.from_url(url, decode_responses=True)
        self._fallback = InMemoryTTLStore()

    def hit(self, key: str, window_seconds: int) -> int:
        name = f"ttl:{key}"
        try:
            with self._r.pipeline() as pipe:
                pipe.incr(name)
                pipe.expire(name, window_seconds, nx=True)
                # MULTI/EXEC — atomic INCR+EXPIRE (no immortal-key crash window)
                return int(pipe.execute()[0])  # type: ignore[no-untyped-call]
        except redis.RedisError:
            # fail-open: a Redis outage degrades to per-process budgets, it
            # does not 500 the API (limit is an abuse guard, not a boundary)
            return self._fallback.hit(key, window_seconds)


_store: TTLStore | None = None


def get_ttl_store() -> TTLStore:
    global _store
    if _store is None:
        if get_settings().ttl_store_backend == "redis":
            _store = RedisTTLStore(get_settings().redis_url)
        else:
            _store = InMemoryTTLStore()
    return _store


def set_ttl_store(store: TTLStore) -> None:
    global _store
    _store = store
