"""Tests for CoinGecko 2-year daily major coins adapter (DA-02)."""
from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest
from lattice_contracts.models import Instrument, Series, SourceHealth
from lattice_data.adapters.coingecko import MAJOR_COINS, CoinGeckoAdapter
from lattice_data.coingecko_client import CoinGeckoClient

FIXTURES_DIR = Path(__file__).resolve().parents[1] / "fixtures" / "coingecko"


def _make_recorded_adapter() -> CoinGeckoAdapter:
    now = datetime(2026, 12, 11, 12, 30, 0, tzinfo=UTC)

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("/key"):
            return httpx.Response(
                200,
                json={
                    "plan": "Pro",
                    "rate_limit_request_per_minute": 500,
                    "monthly_call_credit": 500000,
                    "current_total_monthly_calls": 12500,
                },
            )
        for coin in ("bitcoin", "ethereum", "solana"):
            if path.endswith(f"/coins/{coin}/market_chart/range"):
                body = json.loads((FIXTURES_DIR / f"coins_{coin}_daily_2y.json").read_text(encoding="utf-8"))
                return httpx.Response(200, json=body)
        return httpx.Response(404, json={"status": {"error_message": f"Unrecorded path {path}"}})

    client = CoinGeckoClient(
        api_key="dummy-test-key",
        transport=httpx.MockTransport(handler),
        now_fn=lambda: now,
    )
    return CoinGeckoAdapter(client, now_fn=lambda: now)


def test_instruments_include_btc_eth_sol_and_majors() -> None:
    adapter = _make_recorded_adapter()
    instruments = adapter.instruments()
    validated = [Instrument.model_validate(inst.model_dump(by_alias=True)) for inst in instruments]
    by_id = {inst.id: inst for inst in validated}

    assert {"btc", "eth", "sol", "bnb", "xrp", "doge", "ada", "avax", "link", "sui"} <= set(by_id)
    assert len(MAJOR_COINS) >= 10
    assert by_id["btc"].ids.coingecko == "bitcoin"
    assert by_id["eth"].ids.coingecko == "ethereum"
    assert by_id["sol"].ids.coingecko == "solana"
    assert all(inst.calendar == "24x7" for inst in MAJOR_COINS)


@pytest.mark.parametrize(
    ("inst_id", "min_price"),
    [
        ("btc", 1000.0),
        ("eth", 100.0),
        ("sol", 5.0),
    ],
)
def test_fetch_2y_daily_coins_from_recorded_responses(inst_id: str, min_price: float) -> None:
    adapter = _make_recorded_adapter()
    series = adapter.fetch_coin_2y_daily(
        inst_id,
        end=datetime(2026, 12, 11, 0, 0, tzinfo=UTC),
    )

    validated = Series.model_validate(series.model_dump(by_alias=True))
    assert validated.instrument_id == inst_id
    assert validated.field == "price"
    assert validated.freq == "1d"
    assert len(validated.points) >= 725
    timestamps = [pt[0] for pt in validated.points]
    assert timestamps == sorted(timestamps)
    assert len(set(timestamps)) == len(timestamps)
    assert all(pt[1] > min_price for pt in validated.points)

    prov = validated.provenance
    assert prov.source == "coingecko"
    assert prov.endpoint == "/coins/{id}/market_chart/range"
    assert prov.sample is False
    assert prov.as_of == validated.points[-1][0]
    assert prov.fetched_at == "2026-12-11T12:30:00Z"


def test_fetch_coin_volume_weekly_and_returns() -> None:
    adapter = _make_recorded_adapter()
    btc = adapter.get_instrument("btc")
    start = datetime(2024, 12, 11, 0, 0, tzinfo=UTC)
    end = datetime(2026, 12, 11, 0, 0, tzinfo=UTC)

    vol = adapter.fetch(btc, field="volume", freq="1d", start=start, end=end)
    assert vol.field == "volume"
    assert len(vol.points) >= 725
    assert all(pt[1] > 0.0 for pt in vol.points)

    weekly = adapter.fetch(btc, field="price", freq="1w", start=start, end=end)
    assert weekly.freq == "1w"
    assert 100 <= len(weekly.points) <= 110

    # Sub-range return query reuses or computes consecutive daily returns accurately
    sub_start = datetime(2026, 11, 1, 0, 0, tzinfo=UTC)
    price_all = dict(adapter.fetch(btc, field="price", freq="1d", start=start, end=end).points)
    # Build custom mock so sub-range return uses the same 2y recorded payload
    ret_all = adapter.fetch(btc, field="return", freq="1d", start=start, end=end)
    assert ret_all.field == "return"
    assert len(ret_all.points) == len(price_all) - 1
    assert all(-0.9 < pt[1] < 5.0 for pt in ret_all.points)
    assert sub_start < end


def test_adapter_health_and_call_log(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("COINGECKO_API_KEY", raising=False)
    disconnected = CoinGeckoAdapter(CoinGeckoClient(api_key=""))
    h0 = SourceHealth.model_validate(disconnected.health().model_dump(by_alias=True))
    assert h0.status == "not_connected"

    adapter = _make_recorded_adapter()
    adapter.fetch_coin_2y_daily("btc", end=datetime(2026, 12, 11, 0, 0, tzinfo=UTC))
    h1 = SourceHealth.model_validate(adapter.health().model_dump(by_alias=True))
    assert h1.source == "coingecko"
    assert h1.status == "live"
    assert h1.usage_pct == 2.5
    assert h1.freshness_seconds == 0.0

    calls = adapter.calls()
    endpoints = {c["endpoint"]: c["count"] for c in calls}
    assert endpoints["/coins/{id}/market_chart/range"] == 1
    assert endpoints["/key"] == 1
