"""Key-expiry stores for OTP cooldowns and rate limits.

Deploy uses Redis (04_TRD §1); the in-memory store covers dev/tests and is
the default until the Redis wiring lands with messaging (P2)."""

import time
from typing import Protocol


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


_store: TTLStore | None = None


def get_ttl_store() -> TTLStore:
    global _store
    if _store is None:
        _store = InMemoryTTLStore()
    return _store


def set_ttl_store(store: TTLStore) -> None:
    global _store
    _store = store
