"""CoinGecko Pro HTTP client (DA-01).

Provides authenticated access via COINGECKO_API_KEY, retry with exponential
backoff on HTTP 429, thread-safe TTL response caching, and an endpoint call
log for the Data Sources API calls panel. Never prints or logs API keys.
"""
from __future__ import annotations

import json
import os
import threading
import time
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Self

import httpx

PRO_BASE_URL = "https://pro-api.coingecko.com/api/v3"


def format_iso_utc(dt: datetime) -> str:
    """Format a datetime as an ISO-8601 UTC timestamp with Z suffix."""
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    else:
        dt = dt.astimezone(UTC)
    return dt.strftime("%Y-%m-%dT%H:%M:%SZ")


def load_dotenv(dotenv_path: Path | str | None = None) -> None:
    """Populate unset environment variables from a .env file without logging values."""
    path = Path(dotenv_path) if dotenv_path is not None else Path(".env")
    if not path.is_file():
        return
    for raw_line in path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, val = line.split("=", 1)
        key = key.strip()
        val = val.strip()
        if len(val) >= 2 and val[0] == val[-1] and val[0] in ("'", '"'):
            val = val[1:-1]
        if key and key not in os.environ:
            os.environ[key] = val


class CoinGeckoAPIError(RuntimeError):
    """Sanitized CoinGecko HTTP/network error that never exposes credentials."""

    def __init__(self, status_code: int | None, endpoint: str, detail: str) -> None:
        self.status_code = status_code
        self.endpoint = endpoint
        self.detail = detail
        code_label = str(status_code) if status_code is not None else "network_error"
        super().__init__(f"CoinGecko API error ({code_label}) on {endpoint}: {detail}")


class CoinGeckoRateLimitError(CoinGeckoAPIError):
    """Raised when HTTP 429 persists after exhausting backoff retries."""


@dataclass(frozen=True)
class CoinGeckoResponse:
    """Parsed JSON payload together with provenance metadata."""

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


class CoinGeckoClient:
    """HTTP client for CoinGecko Pro API v3."""

    def __init__(
        self,
        api_key: str | None = None,
        *,
        base_url: str = PRO_BASE_URL,
        timeout: float = 20.0,
        max_retries: int = 3,
        backoff_base: float = 1.0,
        backoff_max: float = 30.0,
        cache_ttl_seconds: float = 300.0,
        transport: httpx.BaseTransport | None = None,
        sleep_fn: Callable[[float], None] = time.sleep,
        clock_fn: Callable[[], float] = time.monotonic,
        now_fn: Callable[[], datetime] | None = None,
    ) -> None:
        raw_key = os.getenv("COINGECKO_API_KEY") if api_key is None else api_key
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
        self._consecutive_failures: int = 0

    def __repr__(self) -> str:
        return f"CoinGeckoClient(base_url={self._base_url!r}, has_api_key={self.has_api_key})"

    @property
    def has_api_key(self) -> bool:
        return self._api_key is not None

    @property
    def last_success_at(self) -> str | None:
        with self._lock:
            return self._last_success_at

    @property
    def last_error_at(self) -> str | None:
        with self._lock:
            return self._last_error_at

    @property
    def consecutive_failures(self) -> int:
        with self._lock:
            return self._consecutive_failures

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
        """Return logged API endpoints called since start for the API calls panel."""
        with self._lock:
            return [
                {
                    "endpoint": entry.endpoint,
                    "source": "coingecko",
                    "count": entry.count,
                    "lastAt": entry.last_at,
                }
                for entry in self._calls.values()
            ]

    def get(
        self,
        path: str,
        params: Mapping[str, Any] | None = None,
        *,
        endpoint_template: str | None = None,
        ttl_seconds: float | None = None,
    ) -> Any:
        """Execute a cached GET request and return the decoded JSON payload."""
        return self.get_with_meta(
            path,
            params=params,
            endpoint_template=endpoint_template,
            ttl_seconds=ttl_seconds,
        ).data

    def get_with_meta(
        self,
        path: str,
        params: Mapping[str, Any] | None = None,
        *,
        endpoint_template: str | None = None,
        ttl_seconds: float | None = None,
    ) -> CoinGeckoResponse:
        """Execute a cached GET request and return data with provenance timestamps."""
        norm_path = "/" + path.lstrip("/")
        logged_endpoint = endpoint_template or norm_path
        clean_params = self._normalize_params(params)
        cache_key = (norm_path, tuple(sorted(clean_params.items())))
        effective_ttl = self._cache_ttl_seconds if ttl_seconds is None else max(0.0, float(ttl_seconds))

        if effective_ttl > 0.0:
            with self._lock:
                cached = self._cache.get(cache_key)
                if cached is not None and self._clock_fn() < cached.expires_at:
                    return CoinGeckoResponse(
                        data=json.loads(cached.raw_json),
                        endpoint=logged_endpoint,
                        fetched_at=cached.fetched_at,
                        from_cache=True,
                    )

        call_ts = format_iso_utc(self._now_fn())
        self._record_call(logged_endpoint, call_ts)

        headers = {"Accept": "application/json"}
        if self._api_key is not None:
            headers["x-cg-pro-api-key"] = self._api_key

        for attempt in range(self._max_retries + 1):
            try:
                response = self._client.get(norm_path, params=clean_params, headers=headers)
            except httpx.HTTPError as exc:
                err_ts = format_iso_utc(self._now_fn())
                self._record_failure(err_ts)
                raise CoinGeckoAPIError(None, logged_endpoint, self._scrub(type(exc).__name__)) from None

            now_iso = format_iso_utc(self._now_fn())

            if response.status_code == 429:
                if attempt < self._max_retries:
                    delay = self._compute_retry_delay(response, attempt)
                    self._sleep_fn(delay)
                    continue
                self._record_failure(now_iso)
                detail = self._extract_error_detail(response)
                raise CoinGeckoRateLimitError(429, logged_endpoint, detail)

            if 200 <= response.status_code < 300:
                try:
                    payload = response.json()
                except ValueError:
                    self._record_failure(now_iso)
                    raise CoinGeckoAPIError(
                        response.status_code, logged_endpoint, "Invalid JSON in response"
                    ) from None

                raw_json = json.dumps(payload)
                with self._lock:
                    self._last_success_at = now_iso
                    self._consecutive_failures = 0
                    if norm_path in self._calls or logged_endpoint in self._calls:
                        entry = self._calls.get(logged_endpoint)
                        if entry is not None:
                            entry.last_at = now_iso
                    if effective_ttl > 0.0:
                        self._cache[cache_key] = _CacheEntry(
                            expires_at=self._clock_fn() + effective_ttl,
                            fetched_at=now_iso,
                            raw_json=raw_json,
                        )

                return CoinGeckoResponse(
                    data=json.loads(raw_json),
                    endpoint=logged_endpoint,
                    fetched_at=now_iso,
                    from_cache=False,
                )

            self._record_failure(now_iso)
            detail = self._extract_error_detail(response)
            raise CoinGeckoAPIError(response.status_code, logged_endpoint, detail)

        raise CoinGeckoRateLimitError(429, logged_endpoint, "Rate limit retries exhausted")

    def key_usage(self) -> dict[str, Any]:
        """Query CoinGecko Pro /key endpoint for quota and rate-limit usage."""
        data = self.get("/key", endpoint_template="/key", ttl_seconds=60.0)
        return data if isinstance(data, dict) else {}

    def _normalize_params(self, params: Mapping[str, Any] | None) -> dict[str, str]:
        if not params:
            return {}
        out: dict[str, str] = {}
        for k, v in params.items():
            if v is None:
                continue
            key_str = str(k)
            if key_str.lower() in ("x-cg-pro-api-key", "x_cg_pro_api_key", "x-cg-demo-api-key"):
                continue
            out[key_str] = str(v)
        return out

    def _record_call(self, endpoint: str, timestamp_iso: str) -> None:
        with self._lock:
            existing = self._calls.get(endpoint)
            if existing is None:
                self._calls[endpoint] = _CallLogEntry(
                    endpoint=endpoint,
                    count=1,
                    last_at=timestamp_iso,
                )
            else:
                existing.count += 1
                existing.last_at = timestamp_iso

    def _record_failure(self, timestamp_iso: str) -> None:
        with self._lock:
            self._last_error_at = timestamp_iso
            self._consecutive_failures += 1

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
            if isinstance(body, dict):
                status_obj = body.get("status")
                if isinstance(status_obj, dict) and status_obj.get("error_message"):
                    detail = str(status_obj["error_message"]).strip()
                elif body.get("error"):
                    detail = str(body["error"]).strip()
        except ValueError:
            pass
        return self._scrub(detail)

    def _scrub(self, text: str) -> str:
        if self._api_key and self._api_key in text:
            return text.replace(self._api_key, "[REDACTED]")
        return text
