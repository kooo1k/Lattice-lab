"""Tests for hourly tokenized-stock prices and Monday-open proxy (DA-28)."""
from __future__ import annotations

import json
from datetime import UTC, date, datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import httpx
import pytest
from lattice_contracts.models import Provenance, Series
from lattice_data.adapters.coingecko import CoinGeckoAdapter
from lattice_data.coingecko_client import CoinGeckoClient, format_iso_utc
from lattice_data.monday_open import (
    MONDAY_OPEN_ASSUMPTION,
    extract_monday_open_windows,
    is_nyse_trading_day,
    monday_open_proxy_series,
)

FIXTURES_DIR = Path(__file__).resolve().parents[1] / "fixtures" / "coingecko"
NY_TZ = ZoneInfo("America/New_York")


def _make_hourly_rwa_adapter() -> CoinGeckoAdapter:
    now = datetime(2026, 12, 11, 13, 30, 0, tzinfo=UTC)

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        days = request.url.params.get("days")
        interval = request.url.params.get("interval")

        if path.endswith("/rwas/nvidia/market_chart"):
            if days == "1" and interval is None:
                body = json.loads((FIXTURES_DIR / "rwas_nvidia_5m_1d.json").read_text(encoding="utf-8"))
                return httpx.Response(200, json=body)
            if interval == "hourly":
                body = json.loads((FIXTURES_DIR / "rwas_nvidia_hourly_100d.json").read_text(encoding="utf-8"))
                return httpx.Response(200, json=body)
        if path.endswith("/rwas/tesla/market_chart") and interval == "hourly":
            body = json.loads((FIXTURES_DIR / "rwas_tesla_hourly_100d.json").read_text(encoding="utf-8"))
            return httpx.Response(200, json=body)
        return httpx.Response(404, json={"status": {"error_message": f"Unrecorded {path}"}})

    client = CoinGeckoClient(
        api_key="dummy-test-key",
        transport=httpx.MockTransport(handler),
        now_fn=lambda: now,
    )
    return CoinGeckoAdapter(client, now_fn=lambda: now)


@pytest.mark.parametrize("inst_id", ["nvdax", "tslax"])
def test_fetch_hourly_tokenized_stock_prices(inst_id: str) -> None:
    adapter = _make_hourly_rwa_adapter()
    inst = adapter.get_instrument(inst_id)
    start = datetime(2026, 9, 2, 0, 0, tzinfo=UTC)
    end = datetime(2026, 12, 11, 23, 59, tzinfo=UTC)

    series = adapter.fetch(inst, field="price", freq="1h", start=start, end=end)
    validated = Series.model_validate(series.model_dump(by_alias=True))

    assert validated.instrument_id == inst_id
    assert validated.field == "price"
    assert validated.freq == "1h"
    assert len(validated.points) >= 2350
    assert validated.provenance.source == "coingecko"
    assert validated.provenance.endpoint == "/rwas/{id}/market_chart"
    assert validated.provenance.sample is False


def test_monday_open_proxy_on_recorded_100d_hourly_handles_dst_and_labor_day() -> None:
    adapter = _make_hourly_rwa_adapter()
    start = datetime(2026, 9, 2, 0, 0, tzinfo=UTC)
    end = datetime(2026, 12, 11, 23, 59, tzinfo=UTC)

    windows = adapter.fetch_monday_open_windows("nvdax", start=start, end=end)
    assert len(windows) == 14

    # Labor Day 2026 is Monday Sep 7 (NYSE closed); post-weekend open shifts to Tuesday Sep 8
    assert is_nyse_trading_day(date(2026, 9, 7)) is False
    assert is_nyse_trading_day(date(2026, 9, 8)) is True
    first = windows[0]
    assert first.friday_close_at == "2026-09-04T20:00:00Z"  # 16:00 EDT (UTC-4)
    assert first.weekend_close_at == "2026-09-08T13:00:00Z"  # Tue 09:00 EDT pre-open
    assert first.monday_open_at == "2026-09-08T14:00:00Z"  # Tue 10:00 EDT (first hourly bar >= 09:35)
    assert first.exact_0935 is False

    # Post-DST weekend in EST (UTC-5): Fri Dec 4 -> Mon Dec 7, 2026
    last = windows[-1]
    assert last.friday_close_at == "2026-12-04T21:00:00Z"  # 16:00 EST (UTC-5)
    assert last.weekend_close_at == "2026-12-07T14:00:00Z"  # Mon 09:00 EST pre-open
    assert last.monday_open_at == "2026-12-07T15:00:00Z"  # Mon 10:00 EST (first hourly bar >= 09:35)

    for metric, expected_field in (
        ("monday_open_price", "price"),
        ("friday_close_price", "price"),
        ("weekend_return", "return"),
        ("monday_gap", "return"),
    ):
        proxy = adapter.fetch_monday_open_proxy(
            "nvdax",
            start=start,
            end=end,
            metric=metric,  # type: ignore[arg-type]
        )
        validated = Series.model_validate(proxy.model_dump(by_alias=True))
        assert validated.freq == "1w"
        assert validated.field == expected_field
        assert len(validated.points) == 14
        assert any(step.kind == "calendar_align" and step.count == 14 for step in validated.provenance.cleaning)


def test_exact_0935_et_selection_when_5m_observations_exist() -> None:
    # Build deterministic 5-minute points across Fri Dec 4 16:00 EST -> Mon Dec 7 09:40 EST
    pts = [
        (format_iso_utc(datetime(2026, 12, 4, 15, 55, tzinfo=NY_TZ)), 99.0),
        (format_iso_utc(datetime(2026, 12, 4, 16, 0, tzinfo=NY_TZ)), 100.0),
        (format_iso_utc(datetime(2026, 12, 6, 12, 0, tzinfo=NY_TZ)), 102.0),
        (format_iso_utc(datetime(2026, 12, 7, 9, 25, tzinfo=NY_TZ)), 104.0),
        (format_iso_utc(datetime(2026, 12, 7, 9, 30, tzinfo=NY_TZ)), 104.5),
        (format_iso_utc(datetime(2026, 12, 7, 9, 35, tzinfo=NY_TZ)), 103.0),
        (format_iso_utc(datetime(2026, 12, 7, 9, 40, tzinfo=NY_TZ)), 103.5),
    ]
    series = Series(
        instrument_id="nvdax",
        field="price",
        freq="1h",
        points=pts,
        provenance=Provenance(
            source="coingecko",
            endpoint="/rwas/{id}/market_chart",
            fetched_at="2026-12-07T15:00:00Z",
            as_of=pts[-1][0],
            cleaning=[],
            sample=True,
        ),
    )

    assert extract_monday_open_windows(series) == []  # The hourly method cannot substitute a finer bar.
    windows = extract_monday_open_windows(series, include_recent_5m=True)
    assert len(windows) == 1
    w = windows[0]
    assert w.exact_0935 is True
    assert w.friday_close == 100.0
    assert w.friday_close_at == "2026-12-04T21:00:00Z"
    assert w.weekend_close == 104.0
    assert w.weekend_close_at == "2026-12-07T14:25:00Z"
    assert w.monday_open == 103.0
    assert w.monday_open_at == "2026-12-07T14:35:00Z"
    assert pytest.approx(w.weekend_return) == 0.04
    assert pytest.approx(w.monday_gap) == 0.03

    open_series = monday_open_proxy_series(series, metric="monday_open_price", include_recent_5m=True)
    assert open_series.points == [("2026-12-07T14:35:00Z", 103.0)]
    assert MONDAY_OPEN_ASSUMPTION.name == "Monday open proxy"
    assert MONDAY_OPEN_ASSUMPTION.detail == (
        "tokenized price at the 10:00 ET hourly bar (30 minutes after the NYSE open); Friday close at 16:00 ET"
    )


def test_good_friday_uses_thursday_1600_et_close() -> None:
    # Good Friday 2026 is Apr 3, 2026 -> pre-weekend NYSE close is Thu Apr 2, 2026 16:00 EDT
    assert is_nyse_trading_day(date(2026, 4, 3)) is False
    pts = [
        (format_iso_utc(datetime(2026, 4, 2, 16, 0, tzinfo=NY_TZ)), 200.0),
        (format_iso_utc(datetime(2026, 4, 3, 16, 0, tzinfo=NY_TZ)), 205.0),
        (format_iso_utc(datetime(2026, 4, 6, 9, 0, tzinfo=NY_TZ)), 210.0),
        (format_iso_utc(datetime(2026, 4, 6, 10, 0, tzinfo=NY_TZ)), 208.0),
    ]
    series = Series(
        instrument_id="nvdax",
        field="price",
        freq="1h",
        points=pts,
        provenance=Provenance(
            source="coingecko",
            endpoint="/rwas/{id}/market_chart",
            fetched_at="2026-04-06T14:00:00Z",
            as_of=pts[-1][0],
            cleaning=[],
            sample=True,
        ),
    )

    windows = extract_monday_open_windows(series, respect_nyse_holidays=True)
    assert len(windows) == 1
    assert windows[0].friday_close == 200.0
    assert pytest.approx(windows[0].weekend_return) == 0.05
    assert pytest.approx(windows[0].monday_gap) == 0.04


def test_include_recent_5m_merges_recorded_5m_rwa_bars() -> None:
    adapter = _make_hourly_rwa_adapter()
    start = datetime(2026, 9, 2, 0, 0, tzinfo=UTC)
    end = datetime(2026, 12, 11, 23, 59, tzinfo=UTC)

    windows = adapter.fetch_monday_open_windows(
        "nvdax",
        start=start,
        end=end,
        include_recent_5m=True,
    )
    assert len(windows) == 14
    calls = adapter.calls()
    assert len(calls) == 1
    assert calls[0]["endpoint"] == "/rwas/{id}/market_chart"
    assert calls[0]["count"] == 2

