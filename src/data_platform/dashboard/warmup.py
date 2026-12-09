"""Warm a fixed set of default views, without visitors or a public refresh API."""

import logging
from datetime import datetime, timezone
from threading import Event, Thread
from time import monotonic

from data_platform.analytics_refresh import CHANNEL

logger = logging.getLogger(__name__)


class CacheWarmer:
    def __init__(self, connect, schema, jobs, *, invalidate, interval=900, debounce=10):
        self.connect = connect
        self.schema = schema
        self.jobs = jobs
        self.invalidate = invalidate
        self.interval = interval
        self.debounce = debounce
        self._stop = Event()
        self._thread = Thread(
            target=self._run, name="analytics-cache-warmer", daemon=True
        )

    def start(self):
        self._thread.start()

    def close(self):
        self._stop.set()
        self._thread.join()

    def warm(self):
        completed = 0
        for name, build in self.jobs():
            if self._stop.is_set():
                break
            try:
                response = build()
                if response.headers.get("X-Analytics-Cache") == "bypass":
                    logger.warning(
                        "Analytics warm response exceeds cache limit: view=%s", name
                    )
                else:
                    completed += 1
            except Exception as error:
                # A failed view remains a cache miss; continue with other pages.
                logger.warning(
                    "Analytics warm failed: view=%s error_type=%s",
                    name,
                    type(error).__name__,
                )
        logger.info("Analytics cache warmed: views=%s", completed)

    def _run(self):
        while not self._stop.is_set():
            try:
                # One dedicated read-only connection receives events while queries
                # use the existing pool. LISTEN starts before the initial warm-up.
                with self.connect() as connection:
                    self._listen(connection)
            except Exception as error:
                logger.warning(
                    "Analytics listener reconnecting: error_type=%s",
                    type(error).__name__,
                )
                self._stop.wait(30)

    def _listen(self, connection):
        connection.execute(f"LISTEN {CHANNEL}")
        # Also covers updates missed while the listener was offline.
        self.invalidate()
        hour = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
        self.warm()
        next_warm = monotonic() + self.interval
        while not self._stop.is_set():
            for notification in connection.notifies(timeout=1, stop_after=1):
                if notification.payload == self.schema:
                    self.invalidate()
                    next_warm = min(next_warm, monotonic() + self.debounce)
            current_hour = datetime.now(timezone.utc).replace(
                minute=0, second=0, microsecond=0
            )
            if current_hour != hour or monotonic() >= next_warm:
                self.invalidate()
                self.warm()
                hour = current_hour
                next_warm = monotonic() + self.interval
