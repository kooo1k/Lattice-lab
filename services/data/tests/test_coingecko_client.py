"""Unit tests for CoinGecko Pro HTTP client (DA-01)."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx
import pytest
from lattice_data.coingecko_client import (
    PRO_BASE_URL,
    CoinGeckoAPIError,
    CoinGeckoClient,
    CoinGeckoRateLimitError,
    load_dotenv,
)


def test_reads_pro_key_from_env_and_never_leaks_secret(monkeypatch: pytest.MonkeyPatch) -> None:
    fake_secret = "CG-TEST-PLACEHOLDER-DO-NOT-PRINT"
    monkeypatch.setenv("COINGECKO_API_KEY", fake_secret)
    seen_headers: list[httpx.Headers] = []
    seen_urls: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen_headers.append(request.headers)
        seen_urls.append(str(request.url))
        if request.url.path.endswith("/boom"):
            return httpx.Response(
                401,
                json={"status": {"error_message": f"Invalid key {fake_secret}"}},
            )
        return httpx.Response(200, json={"gecko_says": "(V3) To the Moon!"})

    client = CoinGeckoClient(transport=httpx.MockTransport(handler))
    assert client.has_api_key is True
    assert fake_secret not in repr(client)
    assert fake_secret not in str(client)

    payload = client.get("/ping")
    assert payload == {"gecko_says": "(V3) To the Moon!"}
    assert seen_urls[0].startswith(PRO_BASE_URL + "/ping")
    assert seen_headers[0].get("x-cg-pro-api-key") == fake_secret

    with pytest.raises(CoinGeckoAPIError) as exc_info:
        client.get("/boom")
    assert exc_info.value.status_code == 401
    assert fake_secret not in str(exc_info.value)
    assert "[REDACTED]" in str(exc_info.value)


def test_retry_with_exponential_backoff_on_429() -> None:
    attempts = 0
    sleeps: list[float] = []

    def handler(_: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        if attempts == 1:
            return httpx.Response(429, json={"status": {"error_message": "Rate limit"}})
        if attempts == 2:
            return httpx.Response(
                429,
                headers={"Retry-After": "4.5"},
                json={"status": {"error_message": "Rate limit"}},
            )
        return httpx.Response(200, json={"ok": True})

    client = CoinGeckoClient(
        api_key="dummy",
        max_retries=3,
        backoff_base=1.5,
        backoff_max=10.0,
        transport=httpx.MockTransport(handler),
        sleep_fn=sleeps.append,
    )
    assert client.get("/key") == {"ok": True}
    assert attempts == 3
    assert sleeps == [1.5, 4.5]


def test_429_exhaustion_raises_rate_limit_error() -> None:
    sleeps: list[float] = []

    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(429, json={"status": {"error_message": "Too Many Requests"}})

    client = CoinGeckoClient(
        api_key="dummy",
        max_retries=2,
        backoff_base=1.0,
        backoff_max=10.0,
        transport=httpx.MockTransport(handler),
        sleep_fn=sleeps.append,
    )
    with pytest.raises(CoinGeckoRateLimitError) as exc_info:
        client.get("/rwas/list")
    assert exc_info.value.status_code == 429
    assert sleeps == [1.0, 2.0]
    assert client.consecutive_failures == 1


def test_response_cache_ttl_and_immutability() -> None:
    transport_hits = 0
    clock = 100.0
    now = datetime(2026, 12, 11, 12, 0, 0, tzinfo=UTC)

    def handler(_: httpx.Request) -> httpx.Response:
        nonlocal transport_hits
        transport_hits += 1
        return httpx.Response(200, json={"items": [1, 2, 3], "hit": transport_hits})

    client = CoinGeckoClient(
        api_key="dummy",
        cache_ttl_seconds=60.0,
        transport=httpx.MockTransport(handler),
        clock_fn=lambda: clock,
        now_fn=lambda: now,
    )

    first = client.get_with_meta("/rwas/list", params={"b": 2, "a": 1})
    assert first.from_cache is False
    assert first.data["hit"] == 1
    first.data["items"].append(999)

    clock += 30.0
    now = now + timedelta(seconds=30)
    second = client.get_with_meta("/rwas/list", params={"a": "1", "b": "2"})
    assert second.from_cache is True
    assert second.fetched_at == first.fetched_at
    assert second.data["items"] == [1, 2, 3]
    assert transport_hits == 1
    assert len(client.calls()) == 1
    assert client.calls()[0]["count"] == 1

    clock += 31.0
    third = client.get_with_meta("/rwas/list", params={"a": 1, "b": 2})
    assert third.from_cache is False
    assert third.data["hit"] == 2
    assert transport_hits == 2
    assert client.calls()[0]["count"] == 2


def test_call_log_aggregates_by_endpoint_template() -> None:
    step = 0
    base_time = datetime(2026, 12, 11, 14, 0, 0, tzinfo=UTC)

    def now_fn() -> datetime:
        return base_time + timedelta(minutes=step)

    def handler(_: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"prices": []})

    client = CoinGeckoClient(
        api_key="dummy",
        transport=httpx.MockTransport(handler),
        now_fn=now_fn,
    )
    client.get(
        "/coins/bitcoin/market_chart/range",
        params={"vs_currency": "usd"},
        endpoint_template="/coins/{id}/market_chart/range",
    )
    step = 5
    client.get(
        "/coins/ethereum/market_chart/range",
        params={"vs_currency": "usd"},
        endpoint_template="/coins/{id}/market_chart/range",
    )
    step = 10
    client.get(
        "/rwas/nvidia/market_chart",
        params={"days": "100", "interval": "hourly"},
        endpoint_template="/rwas/{id}/market_chart",
    )

    calls = client.calls()
    assert calls == [
        {
            "endpoint": "/coins/{id}/market_chart/range",
            "source": "coingecko",
            "count": 2,
            "lastAt": "2026-12-11T14:05:00Z",
        },
        {
            "endpoint": "/rwas/{id}/market_chart",
            "source": "coingecko",
            "count": 1,
            "lastAt": "2026-12-11T14:10:00Z",
        },
    ]


def test_load_dotenv_sets_only_unset_vars(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    env_file = tmp_path / ".env"
    env_file.write_text("# comment\nFOO_TEST_VAR='alpha'\nBAR_TEST_VAR=beta\n", encoding="utf-8")
    monkeypatch.delenv("FOO_TEST_VAR", raising=False)
    monkeypatch.setenv("BAR_TEST_VAR", "existing")

    load_dotenv(env_file)
    assert Path(env_file).exists()
    import os

    assert os.environ["FOO_TEST_VAR"] == "alpha"
    assert os.environ["BAR_TEST_VAR"] == "existing"
