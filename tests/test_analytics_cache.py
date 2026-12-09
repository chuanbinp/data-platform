"""Memory bounds and concurrency for the analytics response cache."""

from concurrent.futures import ThreadPoolExecutor
from threading import Event, Lock

import pytest

from data_platform.dashboard.cache import MIB, ResponseCache


def test_defaults_and_serialized_response_reuse():
    cache = ResponseCache()
    body = b'{"exact":"123.000000001","fetched_at":"original"}'
    assert cache.ttl == 900
    assert cache.max_bytes == 16 * MIB
    assert cache.max_entry_bytes == 2 * MIB
    first = cache.get("page", lambda: body)
    repeat = cache.get("page", lambda: pytest.fail("fresh entry rebuilt"))
    assert first.body is repeat.body is body
    assert first.headers["X-Analytics-Cache"] == "miss"
    assert repeat.headers["X-Analytics-Cache"] == "hit"
    assert repeat.headers["content-type"] == "application/json"
    assert cache.size_bytes == len(body)
    cache.invalidate()
    assert cache.size_bytes == 0


def test_byte_budget_evicts_least_recently_used_without_clearing_everything():
    cache = ResponseCache(max_bytes=12, max_entry_bytes=6)
    cache.get("a", lambda: b'"aaaa"')
    cache.get("b", lambda: b'"bbbb"')
    cache.get("a", lambda: pytest.fail("a was evicted early"))
    cache.get("c", lambda: b'"cccc"')
    assert cache.size_bytes == 12
    assert cache.get("a", lambda: b'"aaaa"').headers["X-Analytics-Cache"] == "hit"
    assert cache.get("b", lambda: b'"bbbb"').headers["X-Analytics-Cache"] == "miss"
    assert cache.size_bytes == 12


def test_oversized_responses_are_served_but_not_retained():
    cache = ResponseCache()
    body = b'"' + b"x" * (2 * MIB) + b'"'
    for _ in range(2):
        response = cache.get("large", lambda: body)
        assert response.body is body
        assert response.headers["X-Analytics-Cache"] == "bypass"
        assert cache.size_bytes == 0


def test_small_entries_cannot_exceed_metadata_count_limit():
    cache = ResponseCache(max_entries=2)
    for key in ("a", "b", "c"):
        cache.get(key, lambda: b"0")
    assert cache.size_bytes == 2
    assert cache.get("a", lambda: b"0").headers["X-Analytics-Cache"] == "miss"


def test_hard_expiry_removes_old_bodies_even_while_another_entry_is_fresh():
    clock = [0]
    cache = ResponseCache(ttl=30, clock=lambda: clock[0])
    cache.get("old", lambda: b'"old"')
    clock[0] = 25
    cache.get("recent", lambda: b'"recent"')
    clock[0] = 31
    assert cache.get("recent", lambda: b"0").headers["X-Analytics-Cache"] == "hit"
    assert cache.size_bytes == len(b'"recent"')
    assert cache.get("old", lambda: b'"new"').headers["X-Analytics-Cache"] == "miss"


def test_freshness_starts_after_build_finishes():
    clock = [0]
    cache = ResponseCache(clock=lambda: clock[0])

    def slow_build():
        clock[0] = 90
        return b"0"

    cache.get("page", slow_build)
    clock[0] = 90 + cache.ttl - 1
    assert cache.get("page", lambda: b"1").headers["X-Analytics-Cache"] == "hit"


@pytest.mark.parametrize("result", ["success", "oversized", "failure"])
def test_concurrent_misses_share_result_or_error(monkeypatch, result):
    cache = ResponseCache(max_bytes=10, max_entry_bytes=5)
    started, release, waiter_joined = Event(), Event(), Event()
    calls = []
    body = b"0" if result == "success" else b'"too large"'

    def build():
        calls.append(1)
        started.set()
        assert release.wait(2)
        if result == "failure":
            raise ValueError("query failed")
        return body

    with ThreadPoolExecutor(max_workers=2) as workers:
        first = workers.submit(cache.get, "same", build)
        assert started.wait(1)
        # Observe the waiter entering the shared build before releasing the owner.
        pending = cache._pending["same"]
        original_wait = pending.done.wait

        def tracked_wait():
            waiter_joined.set()
            return original_wait(timeout=2)

        monkeypatch.setattr(pending.done, "wait", tracked_wait)
        second = workers.submit(cache.get, "same", build)
        assert waiter_joined.wait(1)
        release.set()
        if result == "failure":
            for future in (first, second):
                with pytest.raises(ValueError, match="query failed"):
                    future.result(timeout=2)
            assert cache.size_bytes == 0
            assert cache.get("same", lambda: b"1").body == b"1"
        else:
            assert first.result(timeout=2).body is second.result(timeout=2).body
            assert second.result().headers["X-Analytics-Cache"] == "coalesced"
            assert cache.size_bytes == (len(body) if result == "success" else 0)
    assert len(calls) == 1


def test_different_cold_keys_do_not_build_in_parallel():
    cache = ResponseCache()
    started, release, second_started = Event(), Event(), Event()
    count_lock = Lock()
    active = peak = 0

    def build(first):
        nonlocal active, peak
        with count_lock:
            active += 1
            peak = max(peak, active)
        if first:
            started.set()
            assert release.wait(2)
        else:
            second_started.set()
        with count_lock:
            active -= 1
        return b"0"

    with ThreadPoolExecutor(max_workers=2) as workers:
        first = workers.submit(cache.get, "a", lambda: build(True))
        assert started.wait(1)
        second = workers.submit(cache.get, "b", lambda: build(False))
        assert not second_started.wait(0.05)
        release.set()
        first.result(timeout=2)
        second.result(timeout=2)
    assert peak == 1


def test_router_preserves_json_and_clears_cache_before_pool_shutdown(monkeypatch):
    from contextlib import asynccontextmanager, contextmanager
    from decimal import Decimal
    from types import SimpleNamespace

    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from data_platform.dashboard import analytics
    from data_platform.dashboard.app import encode

    clock = [0]
    cache = ResponseCache(clock=lambda: clock[0])
    queries = []
    pool_open = [True]

    @contextmanager
    def transaction():
        assert pool_open[0]
        yield
        assert pool_open[0]

    connection = SimpleNamespace(transaction=transaction, execute=queries.append)

    @contextmanager
    def acquire():
        assert pool_open[0]
        yield connection

    @asynccontextmanager
    async def lifespan(app):
        app.state.pool = SimpleNamespace(connection=acquire)
        try:
            yield
        finally:
            assert cache.size_bytes == 0
            pool_open[0] = False

    builds = [0]

    def market_data(connection, window):
        builds[0] += 1
        return {"price": Decimal("123.000000001")}

    monkeypatch.setattr(analytics, "ResponseCache", lambda: cache)
    monkeypatch.setattr(analytics, "market_data", market_data)
    monkeypatch.setattr(analytics, "schemas", lambda: ["gold_test"])
    app = FastAPI(lifespan=lifespan)
    app.include_router(analytics.make_router(encode))
    url = "/api/analytics/energy?start=2025-01-01T00:00:00Z&end=2025-01-02T00:00:00Z"
    with TestClient(app) as client:
        first = client.get(url)
        assert first.json()["price"] == "123.000000001"
        repeat = client.get(url)
        assert repeat.content == first.content
        assert repeat.headers["X-Analytics-Cache"] == "hit"
        clock[0] = cache.ttl + 1
        refreshed = client.get(url)
        assert refreshed.json()["price"] == "123.000000001"
        assert refreshed.headers["X-Analytics-Cache"] == "miss"
    assert not pool_open[0]
    assert builds[0] == 2
    assert queries == ["SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY"] * 2


def test_invalidation_removes_default_and_custom_snapshots():
    cache = ResponseCache()
    for key in ("default", "custom"):
        cache.get(key, lambda: b'"old"')
    cache.invalidate()
    assert cache.size_bytes == 0
    for key in ("default", "custom"):
        response = cache.get(key, lambda: b'"new"')
        assert response.headers["X-Analytics-Cache"] == "miss"
        assert response.body == b'"new"'


def test_invalidation_retries_a_query_already_in_progress():
    cache = ResponseCache()
    started, release = Event(), Event()
    calls = []

    def build():
        calls.append(1)
        if len(calls) == 1:
            started.set()
            assert release.wait(2)
            return b'"before update"'
        return b'"after update"'

    with ThreadPoolExecutor(max_workers=1) as workers:
        pending = workers.submit(cache.get, "custom", build)
        assert started.wait(2)
        cache.invalidate()
        release.set()
        assert pending.result(timeout=2).body == b'"after update"'
    assert len(calls) == 2
    assert cache.get("custom", build).body == b'"after update"'
    assert len(calls) == 2


@pytest.mark.parametrize("fails", [False, True])
def test_expired_response_waits_for_query_and_never_falls_back_to_old_body(fails):
    clock = [0]
    cache = ResponseCache(clock=lambda: clock[0])
    cache.get("custom", lambda: b'"old"')
    clock[0] = cache.ttl
    started, release = Event(), Event()

    def build():
        started.set()
        assert release.wait(2)
        if fails:
            raise ValueError("query unavailable")
        return b'"new"'

    with ThreadPoolExecutor(max_workers=1) as workers:
        pending = workers.submit(cache.get, "custom", build)
        assert started.wait(2)
        assert not pending.done()
        assert cache.size_bytes == 0
        release.set()
        if fails:
            with pytest.raises(ValueError, match="query unavailable"):
                pending.result(timeout=2)
            assert cache.size_bytes == 0
        else:
            response = pending.result(timeout=2)
            assert response.body == b'"new"'
            assert response.headers["X-Analytics-Cache"] == "miss"
