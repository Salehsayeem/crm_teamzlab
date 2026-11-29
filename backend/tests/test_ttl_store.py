"""P1.5 store logic — cooldown/rate-limit counters (local TDD)."""


def test_ttl_store_counts_within_window():
    from app.core.stores import InMemoryTTLStore

    s = InMemoryTTLStore()
    assert s.hit("k", 60) == 1
    assert s.hit("k", 60) == 2
    assert s.hit("other", 60) == 1


def test_ttl_store_window_resets(monkeypatch):
    import app.core.stores as stores_mod

    clock = {"v": 1000.0}
    monkeypatch.setattr(stores_mod.time, "monotonic", lambda: clock["v"])
    s = stores_mod.InMemoryTTLStore()
    assert s.hit("k", 10) == 1
    clock["v"] += 5
    assert s.hit("k", 10) == 2
    clock["v"] += 11
    assert s.hit("k", 10) == 1
