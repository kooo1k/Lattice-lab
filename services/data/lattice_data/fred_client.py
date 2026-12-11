"""FRED HTTP client with 429 retry, TTL caching, and credential scrubbing (DA-05, DA-06)."""
from __future__ import annotations

import json
import os
import threading
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Self

import httpx

from lattice_data.coingecko_client import format_iso_utc

FRED_BASE_URL = "https://api.stlouisfed.org/fred"


class FredAPIError(RuntimeError):
    """Sanitized FRED HTTP/network error that never exposes FRED_API_KEY."""

    def __init__(self, status_code: int | None, endpoint: str, detail: str) -> None:
        self.status_code = status_code
        self.endpoint = endpoint
        self.detail = detail
        label = str(status_code) if status_code is not None else "network_error"
        super().__init__(f"FRED API error ({label}) on {endpoint}: {detail}")


class FredRateLimitError(FredAPIError):
    """Raised when HTTP 429 persists after exhausting backoff retries."""


@dataclass(frozen=True)
class FredResponse:
    """Decoded FRED JSON payload with provenance metadata."""

    data: Any
    endpoint: str
    fetched_at: str
    from_cache: bool


@dataclass
class _CacheEntry:
    expires_at: float
    fetched_at: str
    raw_json: str


@dataclass
class _CallLogEntry:
    endpoint: str
    count: int
    last_at: str


class FredClient:
    """HTTP client for St. Louis Fed FRED / ALFRED API."""

    def __init__(
        self,
        api_key: str | None = None,
        *,
        base_url: str = FRED_BASE_URL,
        timeout: float = 20.0,
        max_retries: int = 3,
        backoff_base: float = 1.0,
        backoff_max: float = 30.0,
        cache_ttl_seconds: float = 600.0,
        transport: httpx.BaseTransport | None = None,
        sleep_fn: Callable[[float], None] = time.sleep,
        clock_fn: Callable[[], float] = time.monotonic,
        now_fn: Callable[[], datetime] | None = None,
    ) -> None:
        raw_key = os.getenv("FRED_API_KEY") if api_key is None else api_key
        self._api_key: str | None = raw_key.strip() if raw_key and raw_key.strip() else None
        self._base_url = base_url.rstrip("/")
        self._max_retries = max(0, int(max_retries))
        self._backoff_base = max(0.0, float(backoff_base))
        self._backoff_max = max(self._backoff_base, float(backoff_max))
        self._cache_ttl_seconds = max(0.0, float(cache_ttl_seconds))
        self._sleep_fn = sleep_fn
        self._clock_fn = clock_fn
        self._now_fn = now_fn or (lambda: datetime.now(UTC))

        self._client = httpx.Client(
            base_url=self._base_url,
            timeout=timeout,
            transport=transport,
        )
        self._lock = threading.Lock()
        self._cache: dict[tuple[str, tuple[tuple[str, str], ...]], _CacheEntry] = {}
        self._calls: dict[str, _CallLogEntry] = {}
        self._last_success_at: str | None = None
        self._last_error_at: str | None = None

    def __repr__(self) -> str:
        return f"FredClient(base_url={self._base_url!r}, has_api_key={self.has_api_key})"

    @property
    def has_api_key(self) -> bool:
        return self._api_key is not None

    @property
    def last_success_at(self) -> str | None:
        with self._lock:
            return self._last_success_at

    def close(self) -> None:
        self._client.close()

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def clear_cache(self) -> None:
        with self._lock:
            self._cache.clear()

    def calls(self) -> list[dict[str, Any]]:
        with self._lock:
            return [
                {
                    "endpoint": entry.endpoint,
                    "source": "fred",
                    "count": entry.count,
                    "lastAt": entry.last_at,
                }
                for entry in self._calls.values()
            ]

    def get_with_meta(
        self,
        path: str,
        params: Mapping[str, Any] | None = None,
        *,
        endpoint_template: str | None = None,
        ttl_seconds: float | None = None,
    ) -> FredResponse:
        norm_path = "/" + path.lstrip("/")
        logged_endpoint = endpoint_template or f"/fred{norm_path}"
        clean_params = self._normalize_params(params)
        cache_key = (norm_path, tuple(sorted(clean_params.items())))
        effective_ttl = (
            self._cache_ttl_seconds if ttl_seconds is None else max(0.0, float(ttl_seconds))
        )

        if effective_ttl > 0.0:
            with self._lock:
                cached = self._cache.get(cache_key)
                if cached is not None and self._clock_fn() < cached.expires_at:
                    return FredResponse(
                        data=json.loads(cached.raw_json),
                        endpoint=logged_endpoint,
                        fetched_at=cached.fetched_at,
                        from_cache=True,
                    )

        call_ts = format_iso_utc(self._now_fn())
        self._record_call(logged_endpoint, call_ts)

        outbound_params = dict(clean_params)
        outbound_params["file_type"] = "json"
        if self._api_key is not None:
            outbound_params["api_key"] = self._api_key

        for attempt in range(self._max_retries + 1):
            try:
                response = self._client.get(
                    norm_path,
                    params=outbound_params,
                    headers={"Accept": "application/json"},
                )
            except httpx.HTTPError as exc:
                self._record_failure(format_iso_utc(self._now_fn()))
                raise FredAPIError(None, logged_endpoint, self._scrub(type(exc).__name__)) from None

            now_iso = format_iso_utc(self._now_fn())

            if response.status_code == 429 or response.status_code >= 500:
                if attempt < self._max_retries:
                    delay = self._compute_retry_delay(response, attempt)
                    self._sleep_fn(delay)
                    continue
                self._record_failure(now_iso)
                if response.status_code == 429:
                    raise FredRateLimitError(429, logged_endpoint, self._extract_error_detail(response))
                raise FredAPIError(
                    response.status_code, logged_endpoint, self._extract_error_detail(response)
                )

            if 200 <= response.status_code < 300:
                try:
                    payload = response.json()
                except ValueError:
                    self._record_failure(now_iso)
                    raise FredAPIError(
                        response.status_code, logged_endpoint, "Invalid JSON in FRED response"
                    ) from None

                raw_json = json.dumps(payload)
                with self._lock:
                    self._last_success_at = now_iso
                    entry = self._calls.get(logged_endpoint)
                    if entry is not None:
                        entry.last_at = now_iso
                    if effective_ttl > 0.0:
                        self._cache[cache_key] = _CacheEntry(
                            expires_at=self._clock_fn() + effective_ttl,
                            fetched_at=now_iso,
                            raw_json=raw_json,
                        )
                return FredResponse(
                    data=json.loads(raw_json),
                    endpoint=logged_endpoint,
                    fetched_at=now_iso,
                    from_cache=False,
                )

            self._record_failure(now_iso)
            raise FredAPIError(
                response.status_code, logged_endpoint, self._extract_error_detail(response)
            )

        raise FredRateLimitError(429, logged_endpoint, "FRED rate-limit retries exhausted")

    @staticmethod
    def _normalize_params(params: Mapping[str, Any] | None) -> dict[str, str]:
        if not params:
            return {}
        out: dict[str, str] = {}
        for k, v in params.items():
            if v is None:
                continue
            key_str = str(k)
            if key_str.lower() == "api_key":
                continue
            out[key_str] = str(v)
        return out

    def _record_call(self, endpoint: str, ts: str) -> None:
        with self._lock:
            existing = self._calls.get(endpoint)
            if existing is None:
                self._calls[endpoint] = _CallLogEntry(endpoint=endpoint, count=1, last_at=ts)
            else:
                existing.count += 1
                existing.last_at = ts

    def _record_failure(self, ts: str) -> None:
        with self._lock:
            self._last_error_at = ts

    def _compute_retry_delay(self, response: httpx.Response, attempt: int) -> float:
        retry_after = response.headers.get("Retry-After")
        if retry_after is not None:
            try:
                parsed = float(retry_after.strip())
                if parsed >= 0:
                    return min(self._backoff_max, parsed)
            except ValueError:
                pass
        return min(self._backoff_max, self._backoff_base * (2**attempt))

    def _extract_error_detail(self, response: httpx.Response) -> str:
        detail = f"HTTP {response.status_code}"
        try:
            body = response.json()
            if isinstance(body, dict) and body.get("error_message"):
                detail = str(body["error_message"]).strip()
        except ValueError:
            pass
        return self._scrub(detail)

    def _scrub(self, text: str) -> str:
        if self._api_key and self._api_key in text:
            return text.replace(self._api_key, "[REDACTED]")
        return text
