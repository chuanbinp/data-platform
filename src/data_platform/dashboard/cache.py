"""A bounded analytics response cache with one rebuild at a time."""

from collections import OrderedDict
from collections.abc import Callable, Hashable
from dataclasses import dataclass, field
from threading import Event, Lock
from time import monotonic

from starlette.responses import Response

MIB = 1024 * 1024


@dataclass(slots=True)
class Entry:
    body: bytes
    created_at: float


@dataclass(slots=True)
class PendingBuild:
    done: Event = field(default_factory=Event)
    body: bytes | None = None
    error: Exception | None = None


class ResponseCache:
    """Keep JSON bytes and share concurrent builds until expiry or invalidation.

    The byte budget covers retained response bodies, not query working memory.
    Expired entries are never served. An entry-count limit bounds key/metadata
    overhead for unusually small responses.
    """

    def __init__(
        self,
        *,
        max_bytes=16 * MIB,
        max_entry_bytes=2 * MIB,
        max_entries=128,
        ttl=900,
        clock=monotonic,
    ):
        self.max_bytes = max_bytes
        self.max_entry_bytes = max_entry_bytes
        self.max_entries = max_entries
        self.ttl = ttl
        self.clock = clock
        self._entries: OrderedDict[Hashable, Entry] = OrderedDict()
        self._pending: dict[Hashable, PendingBuild] = {}
        self._size = 0
        self._generation = 0
        self._lock = Lock()
        self._build_lock = Lock()

    @property
    def size_bytes(self):
        with self._lock:
            return self._size

    def invalidate(self):
        """Drop all snapshots after an update, including results still building."""
        with self._lock:
            self._generation += 1
            self._entries.clear()
            self._size = 0

    def _remove(self, key):
        entry = self._entries.pop(key, None)
        if entry is not None:
            self._size -= len(entry.body)

    def _expire(self, now):
        for key, entry in list(self._entries.items()):
            if now - entry.created_at >= self.ttl:
                self._remove(key)

    def _store(self, key, body):
        now = self.clock()
        self._expire(now)
        self._remove(key)
        if len(body) > min(self.max_entry_bytes, self.max_bytes):
            return
        while self._entries and (
            self._size + len(body) > self.max_bytes
            or len(self._entries) >= self.max_entries
        ):
            self._remove(next(iter(self._entries)))
        self._entries[key] = Entry(body, now)
        self._size += len(body)

    @staticmethod
    def _response(body, state):
        return Response(
            body,
            media_type="application/json",
            headers={"X-Analytics-Cache": state},
        )

    def get(self, key: Hashable, build: Callable[[], bytes]):
        with self._lock:
            now = self.clock()
            self._expire(now)
            entry = self._entries.get(key)
            if entry is not None:
                self._entries.move_to_end(key)
                return self._response(entry.body, "hit")

            pending = self._pending.get(key)
            is_builder = pending is None
            if is_builder:
                pending = PendingBuild()
                self._pending[key] = pending

        if is_builder:
            body = self._build(key, build, pending)
            state = (
                "miss"
                if len(body) <= min(self.max_entry_bytes, self.max_bytes)
                else "bypass"
            )
            return self._response(body, state)
        pending.done.wait()
        if pending.error is not None:
            raise pending.error
        return self._response(pending.body, "coalesced")

    def _build(self, key, build, pending):
        try:
            # Includes foreground misses: cold requests cannot multiply query RAM.
            with self._build_lock:
                while True:
                    with self._lock:
                        generation = self._generation
                    body = build()
                    with self._lock:
                        if generation != self._generation:
                            # An ingestion completed during this query. Read again
                            # before publishing or returning its snapshot.
                            continue
                        self._store(key, body)
                        pending.body = body
                        return body
        except Exception as error:
            with self._lock:
                pending.error = error
            raise
        finally:
            with self._lock:
                del self._pending[key]
                pending.done.set()
