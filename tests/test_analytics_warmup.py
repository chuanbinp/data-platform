"""Default-view warm-up and ingestion notifications without public write access."""

from queue import Empty, Queue
from threading import Event
from types import SimpleNamespace
from unittest.mock import MagicMock

from data_platform import analytics_refresh
from data_platform.dashboard.cache import ResponseCache
from data_platform.dashboard.warmup import CacheWarmer


class Listener:
    def __init__(self):
        self.messages = Queue()
        self.commands = []
        self.closed = False

    def __enter__(self):
        return self

    def __exit__(self, *args):
        self.closed = True

    def execute(self, command):
        self.commands.append(command)

    def notifies(self, **kwargs):
        try:
            yield self.messages.get(timeout=0.01)
        except Empty:
            pass


def test_startup_notification_schema_isolation_and_shutdown():
    listener = Listener()
    built = Queue()
    cache = ResponseCache()

    def build():
        response = cache.get("page", lambda: b"0")
        built.put(1)
        return response

    warmer = CacheWarmer(
        lambda: listener,
        "gold",
        lambda: [("page", build)],
        invalidate=cache.invalidate,
        debounce=0,
    )
    warmer.start()
    try:
        built.get(timeout=2)  # Startup warms even when there are no visitors.
        listener.messages.put(SimpleNamespace(payload="another_schema"))
        listener.messages.put(SimpleNamespace(payload="gold"))
        built.get(timeout=2)
        assert built.empty()  # The other schema did not cause an extra rebuild.
        assert listener.commands == ["LISTEN analytics_refresh"]
    finally:
        warmer.close()
        cache.invalidate()
    assert listener.closed
    assert not warmer._thread.is_alive()


def test_periodic_fallback_warms_without_notifications_or_visitors():
    listener = Listener()
    built = Queue()

    def build():
        built.put(1)
        return SimpleNamespace(headers={})

    warmer = CacheWarmer(
        lambda: listener,
        "gold",
        lambda: [("page", build)],
        invalidate=MagicMock(),
        interval=0.02,
    )
    warmer.start()
    try:
        built.get(timeout=2)
        built.get(timeout=2)
    finally:
        warmer.close()


def test_failed_page_does_not_prevent_other_pages_or_log_private_details(caplog):
    completed = Event()

    def fail():
        raise ValueError("private SQL and credentials")

    def succeed():
        completed.set()
        return SimpleNamespace(headers={})

    warmer = CacheWarmer(
        None,
        "gold",
        lambda: [("bad", fail), ("good", succeed)],
        invalidate=MagicMock(),
    )
    warmer.warm()
    assert completed.is_set()
    assert "private SQL" not in caplog.text
    assert "view=bad error_type=ValueError" in caplog.text


def test_notification_uses_writer_connection_and_schema(monkeypatch):
    for key, value in {
        "POSTGRES_DB": "warehouse_test",
        "POSTGRES_USER": "writer_test",
        "POSTGRES_PASSWORD": "test-only",
        "DBT_GOLD_SCHEMA": "gold_test",
    }.items():
        monkeypatch.setenv(key, value)
    connect = MagicMock()
    monkeypatch.setattr(analytics_refresh.psycopg, "connect", connect)
    analytics_refresh.notify()
    assert connect.call_args.kwargs["user"] == "writer_test"
    connect.return_value.__enter__.return_value.execute.assert_called_once_with(
        "SELECT pg_notify(%s, %s)", ("analytics_refresh", "gold_test")
    )


def test_notification_failure_is_nonfatal_and_sanitized(monkeypatch, caplog):
    monkeypatch.setenv("POSTGRES_DB", "warehouse_test")
    monkeypatch.setenv("POSTGRES_USER", "writer_test")
    monkeypatch.setenv("POSTGRES_PASSWORD", "test-only")
    monkeypatch.setattr(
        analytics_refresh.psycopg,
        "connect",
        MagicMock(side_effect=ValueError("private credentials")),
    )
    analytics_refresh.notify()
    assert "error_type=ValueError" in caplog.text
    assert "private credentials" not in caplog.text
