"""Bounded journal of completed upstream requests and their consumers."""
from collections import deque
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import UTC, datetime
from functools import wraps
from threading import Lock

from lattice_data.coingecko_client import CoinGeckoAPIError
from lattice_data.adapters.public_macro import PublicMacroError
from lattice_data.fred_client import FredAPIError

_consumer: ContextVar[tuple[str, str]] = ContextVar("source_consumer", default=("other", "Data provider"))


@contextmanager
def source_feed(screen: str, consumer: str):
    token = _consumer.set((screen, consumer))
    try:
        yield
    finally:
        _consumer.reset(token)


class SourceCalls:
    def __init__(self, *, snapshot_at: datetime | None = None):
        self._recent = deque(maxlen=256)
        self._lock = Lock()
        self._snapshot_at = snapshot_at

    def bind(self, client, source: str) -> None:
        call = client.get_with_meta

        @wraps(call)
        def observe(path, *args, **kwargs):
            template = kwargs.get("endpoint_template")
            # Adapters supply endpoint templates. Raw paths and query parameters are private.
            endpoint = template if isinstance(template, str) and "?" not in template else "upstream request"
            try:
                response = call(path, *args, **kwargs)
            except (CoinGeckoAPIError, FredAPIError, PublicMacroError) as exc:
                self._append(source, endpoint, exc.status_code or "upstream_error")
                raise
            if not response.from_cache:
                self._append(source, endpoint, "snapshot" if self._snapshot_at else "ok")
            return response

        client.get_with_meta = observe

    def bind_solana(self, client) -> None:
        call = client.get_account_info

        @wraps(call)
        def observe(pubkey):
            try:
                response = call(pubkey)
            except RuntimeError:
                self._append("solana", "solana:getAccountInfo", "upstream_error")
                raise
            self._append("solana", "solana:getAccountInfo", "snapshot" if self._snapshot_at else "ok")
            return response

        client.get_account_info = observe

    def _append(self, source: str, endpoint: str, status: str | int) -> None:
        screen, consumer = _consumer.get()
        time = (self._snapshot_at or datetime.now(UTC)).isoformat()
        with self._lock:
            self._recent.append({"source": source, "endpoint": endpoint, "status": status,
                                 "time": time, "screen": screen, "fed": consumer})

    def recent(self, screen: str | None) -> list[dict]:
        with self._lock:
            events = list(reversed(self._recent))
        rows = {}
        for event in events:
            if screen and event["screen"] != screen:
                continue
            key = (event["source"], event["endpoint"])
            row = rows.setdefault(key, {**event, "lastAt": event["time"], "count": 0, "calls": []})
            row["count"] += 1
            row["calls"].append({key: event[key] for key in ("time", "status", "fed")})
        return list(rows.values())
