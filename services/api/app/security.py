"""Server-side security controls for the Lattice API (QA-04).

Provides:
- Strict CORS origin parsing from LATTICE_ALLOWED_ORIGINS (fallback CORS_ORIGINS),
  never allowing wildcards.
- In-memory per-IP sliding-window rate limiting with HTTP 429 and Retry-After.
- Request body size limits on POST routes (HTTP 413).
- Request-ID generation and secret/path scrubbing for error responses and logs.
- Input validation bounds (date range span, no future dates, trade size bounds).
"""
from __future__ import annotations

import math
import os
import re
import threading
import time
import uuid
from collections import deque
from datetime import UTC, datetime, timedelta
from typing import Any

from starlette.requests import Request
from starlette.responses import JSONResponse

DEFAULT_ALLOWED_ORIGINS: tuple[str, ...] = (
    "http://localhost:3000",
    "http://127.0.0.1:3000",
)
DEFAULT_MAX_BODY_BYTES = 1_048_576  # 1 MiB
DEFAULT_MAX_RANGE_DAYS = 3650  # ~10 years
DEFAULT_MAX_TRADE_SIZE_USD = 100_000_000.0  # $100M
DEFAULT_RATE_LIMIT_WINDOW_SECONDS = 60
DEFAULT_RATE_LIMIT_STUDIES = 180
DEFAULT_RATE_LIMIT_SHARE = 30
DEFAULT_RATE_LIMIT_AUTH = 20

_SECRET_ENV_VARS: tuple[str, ...] = (
    "COINGECKO_API_KEY",
    "FRED_API_KEY",
    "SOLANA_RPC_URL",
)
_PATH_PATTERN = re.compile(
    r"(?:[A-Za-z]:\\[^\s\"']+)|(?:/(?:Users|home|app|var|tmp|data|etc|opt)/[^\s\"']+)"
)


def parse_allowed_origins() -> list[str]:
    """Read allowed CORS origins from LATTICE_ALLOWED_ORIGINS (fallback CORS_ORIGINS).

    Wildcards (`*`) are explicitly rejected. Only valid http(s) origins are kept.
    """
    raw = os.getenv("LATTICE_ALLOWED_ORIGINS", "").strip()
    if not raw:
        raw = os.getenv("CORS_ORIGINS", "").strip()
    if not raw:
        return list(DEFAULT_ALLOWED_ORIGINS)

    origins: list[str] = []
    for part in raw.split(","):
        origin = part.strip().rstrip("/")
        if not origin or origin == "*" or "*" in origin:
            continue
        if not (origin.startswith("http://") or origin.startswith("https://")):
            continue
        if origin not in origins:
            origins.append(origin)
    return origins or list(DEFAULT_ALLOWED_ORIGINS)


def max_body_bytes() -> int:
    raw = os.getenv("LATTICE_MAX_BODY_BYTES", "").strip()
    if raw:
        try:
            val = int(raw)
            if val >= 1024:
                return val
        except ValueError:
            pass
    return DEFAULT_MAX_BODY_BYTES


def max_range_days() -> int:
    raw = os.getenv("LATTICE_MAX_RANGE_DAYS", "").strip()
    if raw:
        try:
            val = int(raw)
            if val >= 1:
                return val
        except ValueError:
            pass
    return DEFAULT_MAX_RANGE_DAYS


def max_trade_size_usd() -> float:
    raw = os.getenv("LATTICE_MAX_TRADE_SIZE_USD", "").strip()
    if raw:
        try:
            val = float(raw)
            if math.isfinite(val) and val > 0:
                return val
        except ValueError:
            pass
    return DEFAULT_MAX_TRADE_SIZE_USD


def rate_limit_enabled() -> bool:
    return os.getenv("LATTICE_RATE_LIMIT_ENABLED", "1").strip() != "0"


def _int_env(name: str, default: int, *, minimum: int = 1) -> int:
    raw = os.getenv(name, "").strip()
    if raw:
        try:
            val = int(raw)
            if val >= minimum:
                return val
        except ValueError:
            pass
    return default


def new_request_id(request: Request | None = None) -> str:
    if request is not None:
        existing = getattr(request.state, "request_id", None)
        if isinstance(existing, str) and existing:
            return existing
        header = (request.headers.get("x-request-id") or "").strip()
        if header and len(header) <= 64 and re.fullmatch(r"[A-Za-z0-9._-]+", header):
            return header
    return uuid.uuid4().hex[:16]


def redact_sensitive(text: str) -> str:
    """Scrub configured secret values and host file paths from messages or logs."""
    cleaned = str(text)
    for var in _SECRET_ENV_VARS:
        val = os.getenv(var, "").strip()
        if val and len(val) >= 6:
            cleaned = cleaned.replace(val, "[REDACTED]")
    cleaned = _PATH_PATTERN.sub("[PATH]", cleaned)
    return cleaned


def trust_proxy_enabled() -> bool:
    """Only trust proxy headers (Fly-Client-IP / X-Forwarded-For) when LATTICE_TRUST_PROXY=1."""
    return os.getenv("LATTICE_TRUST_PROXY", "0").strip() == "1"


def client_ip(request: Request) -> str:
    if trust_proxy_enabled():
        fly_ip = (request.headers.get("fly-client-ip") or "").strip()
        if fly_ip:
            return fly_ip
        forwarded = (request.headers.get("x-forwarded-for") or "").strip()
        if forwarded:
            first = forwarded.split(",", 1)[0].strip()
            if first:
                return first
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


class SlidingWindowRateLimiter:
    """Thread-safe in-memory per-IP sliding-window rate limiter."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._hits: dict[tuple[str, str], deque[float]] = {}

    def clear(self) -> None:
        with self._lock:
            self._hits.clear()

    def check(self, bucket: str, ip: str, *, limit: int, window_seconds: int) -> int | None:
        """Record a hit or return Retry-After seconds if the limit is exceeded."""
        now = time.monotonic()
        cutoff = now - float(window_seconds)
        key = (bucket, ip)
        with self._lock:
            q = self._hits.get(key)
            if q is None:
                if len(self._hits) >= 10_000:
                    self._hits.clear()
                q = deque()
                self._hits[key] = q
            while q and q[0] <= cutoff:
                q.popleft()
            if len(q) >= limit:
                retry_after = max(1, math.ceil(float(window_seconds) - (now - q[0])))
                return retry_after
            q.append(now)
            return None


RATE_LIMITER = SlidingWindowRateLimiter()


def rate_limit_rule_for(method: str, path: str) -> tuple[str, int, int] | None:
    """Return `(bucket, limit, window_seconds)` for rate-limited requests, else None."""
    wallet_read = method == "GET" and path.startswith("/portfolio/")
    if method != "POST" and not wallet_read:
        return None
    window = _int_env("LATTICE_RATE_LIMIT_WINDOW_SECONDS", DEFAULT_RATE_LIMIT_WINDOW_SECONDS)
    if wallet_read or path in ("/studies/run", "/studies/run-batch", "/studies/rerun"):
        return ("studies", _int_env("LATTICE_RATE_LIMIT_STUDIES", DEFAULT_RATE_LIMIT_STUDIES), window)
    if path == "/studies/share":
        return ("share", _int_env("LATTICE_RATE_LIMIT_SHARE", DEFAULT_RATE_LIMIT_SHARE), window)
    if path == "/auth/solana":
        return ("auth", _int_env("LATTICE_RATE_LIMIT_AUTH", DEFAULT_RATE_LIMIT_AUTH), window)
    return None


def validate_date_range_bounds(
    start_dt: datetime,
    end_dt: datetime,
    *,
    reference_now: datetime | None = None,
) -> tuple[str, str] | None:
    """Validate range ordering, max span, and no future dates.

    Returns `(error_code, message)` on violation, or `None` if valid.
    """
    if start_dt > end_dt:
        return ("invalid_range", "range.from must be <= range.to")

    span_days = max_range_days()
    if (end_dt - start_dt) > timedelta(days=span_days):
        return ("invalid_range", f"Requested date range exceeds maximum span of {span_days} days")

    ceiling = max(datetime.now(UTC), reference_now or datetime.now(UTC)) + timedelta(days=1)
    if start_dt > ceiling or end_dt > ceiling:
        return ("invalid_range", "Requested date range cannot extend into the future")
    return None


def validate_trade_size_usd(value: Any, *, field_name: str = "notionalUsd") -> tuple[str, str] | None:
    """Validate that a trade size is a finite positive number within configured bounds."""
    if isinstance(value, bool):
        return ("invalid_params", f"Field {field_name!r} must be a positive number")
    try:
        num = float(value)
    except (TypeError, ValueError):
        return ("invalid_params", f"Field {field_name!r} must be a positive number")
    max_usd = max_trade_size_usd()
    if not math.isfinite(num) or num <= 0.0:
        return ("invalid_params", f"Field {field_name!r} must be positive")
    if num > max_usd:
        return ("invalid_params", f"Field {field_name!r} exceeds maximum allowed size of ${max_usd:,.0f}")
    return None


def error_response(
    status_code: int,
    code: str,
    message: str,
    *,
    request_id: str,
    headers: dict[str, str] | None = None,
) -> JSONResponse:
    merged_headers = dict(headers or {})
    merged_headers["X-Request-Id"] = request_id
    return JSONResponse(
        status_code=status_code,
        content={
            "error": {
                "code": code,
                "message": redact_sensitive(message),
                "requestId": request_id,
            }
        },
        headers=merged_headers,
    )
