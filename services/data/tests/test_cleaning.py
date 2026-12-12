"""Tests for the DA-24 automatic cleaning pipeline and CleaningStep provenance."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from app.main import app
from app.provider import DataProvider, set_provider_for_tests
from fastapi.testclient import TestClient
from lattice_contracts.models import Instrument, Provenance, Series, StudyResult
from lattice_data.cleaning import CleaningConfig, clean_onchain_pools, clean_series
from lattice_data.coingecko_client import format_iso_utc
from lattice_data.recorded_fixtures import (
    make_recorded_coingecko_adapter,
    make_recorded_fred_adapter,
)
from lattice_data.storage import SeriesStore


def _base_prov() -> Provenance:
    return Provenance(
        source="coingecko",
        endpoint="/coins/{id}/market_chart/range",
        fetched_at="2026-12-11T14:31:00Z",
        as_of="2026-12-11T00:00:00Z",
        cleaning=[],
        sample=True,
    )


def test_clean_series_handles_gaps_outliers_stale_prices_and_calendar() -> None:
    inst = Instrument(
        id="thin_tok",
        symbol="THIN",
        name="Thin Token",
        asset_class="crypto",
        calendar="24x7",
    )
    t0 = datetime(2026, 10, 1, 0, 0, tzinfo=UTC)
    points: list[tuple[str, float]] = []

    # 25 normal days with ~1-2% oscillation
    for i in range(25):
        px = 100.0 + (1.2 if i % 2 == 0 else -0.9) * ((i % 5) + 1) * 0.4
        # Off-midnight timestamp on day 2 to trigger calendar_align snapping
        ts = t0 + timedelta(days=i, minutes=17 if i == 2 else 0)
        points.append((format_iso_utc(ts), round(px, 4)))

    # Bad-tick spike at day 25 (jumps from ~100 to 450, then reverts on day 26)
    points.append((format_iso_utc(t0 + timedelta(days=25)), 450.0))
    points.append((format_iso_utc(t0 + timedelta(days=26)), 101.0))

    # 6 consecutive identical stale prints on days 27..32 (max_stale_run=4 -> drops 2)
    for k in range(27, 33):
        points.append((format_iso_utc(t0 + timedelta(days=k)), 102.5))

    # 2-day missing gap (days 33 & 34 omitted), resuming at day 35
    points.append((format_iso_utc(t0 + timedelta(days=35)), 104.0))

    raw = Series(
        instrument_id="thin_tok",
        field="price",
        freq="1d",
        points=points,
        provenance=_base_prov(),
    )

    cleaned = clean_series(
        raw,
        instrument=inst,
        config=CleaningConfig(
            fill_gaps=True,
            max_gap_bars=3,
            drop_stale_prices=True,
            max_stale_run=4,
            cap_outliers=True,
            outlier_window=20,
            outlier_mad_z=5.0,
        ),
    )

    validated = Series.model_validate(cleaned.model_dump(by_alias=True))
    kinds = {step.kind: step for step in validated.provenance.cleaning}

    assert kinds["calendar_align"].count == 1
    assert kinds["thin_pool_filter"].count == 2
    assert kinds["outlier_cap"].count == 1
    # Gap fill repairs the missing days between the 4th stale print (day 30) and day 35 -> 4 days > max_gap_bars=3,
    # so verify no over-long hole is fabricated across >3 missing days!
    assert "gap_fill" not in kinds

    # Verify spike on day 25 was capped well below 450 while day 26 stayed 101.0 (zero cascading drift)
    by_ts = dict(validated.points)
    assert by_ts[format_iso_utc(t0 + timedelta(days=25))] < 130.0
    assert by_ts[format_iso_utc(t0 + timedelta(days=26))] == 101.0


def test_clean_series_causally_forward_fills_short_gaps_only() -> None:
    inst = Instrument(
        id="btc",
        symbol="BTC",
        name="Bitcoin",
        asset_class="crypto",
        calendar="24x7",
    )
    t0 = datetime(2026, 11, 1, 0, 0, tzinfo=UTC)
    # Day 0, Day 1, [missing Day 2 & Day 3], Day 4, [missing Days 5..10 = 6 days > max 3], Day 11
    raw = Series(
        instrument_id="btc",
        field="price",
        freq="1d",
        points=[
            (format_iso_utc(t0), 90000.0),
            (format_iso_utc(t0 + timedelta(days=1)), 91000.0),
            (format_iso_utc(t0 + timedelta(days=4)), 95000.0),
            (format_iso_utc(t0 + timedelta(days=11)), 99000.0),
        ],
        provenance=_base_prov(),
    )

    cleaned = clean_series(raw, instrument=inst, config=CleaningConfig(max_gap_bars=3))
    by_ts = dict(cleaned.points)
    # Days 2 & 3 forward-filled strictly from Day 1 (91000.0), NEVER linearly interpolated toward 95000.0
    assert by_ts[format_iso_utc(t0 + timedelta(days=2))] == 91000.0
    assert by_ts[format_iso_utc(t0 + timedelta(days=3))] == 91000.0
    # 6-day gap is NOT filled
    assert format_iso_utc(t0 + timedelta(days=6)) not in by_ts

    gap_steps = [s for s in cleaned.provenance.cleaning if s.kind == "gap_fill"]
    assert len(gap_steps) == 1 and gap_steps[0].count == 2


def test_clean_onchain_pools_emits_honeypot_thin_wash_and_cross_pool_steps() -> None:
    pools = [
        {
            "address": "pool_hp",
            "base_token_address": "mint_a",
            "base_token_price_usd": 1.0,
            "reserve_in_usd": 50000.0,
            "volume_24h_usd": 10000.0,
            "is_honeypot": True,
        },
        {
            "address": "pool_thin",
            "base_token_address": "mint_b",
            "base_token_price_usd": 1.0,
            "reserve_in_usd": 2500.0,
            "volume_24h_usd": 1000.0,
            "is_honeypot": False,
        },
        {
            "address": "pool_wash",
            "base_token_address": "mint_c",
            "base_token_price_usd": 1.0,
            "reserve_in_usd": 15000.0,
            "volume_24h_usd": 2_000_000.0,
            "is_honeypot": False,
        },
        {
            "address": "pool_ok_1",
            "base_token_address": "mint_d",
            "base_token_price_usd": 10.0,
            "reserve_in_usd": 80000.0,
            "volume_24h_usd": 120000.0,
            "is_honeypot": False,
        },
        {
            "address": "pool_ok_2",
            "base_token_address": "mint_d",
            "base_token_price_usd": 11.2,
            "reserve_in_usd": 45000.0,
            "volume_24h_usd": 60000.0,
            "is_honeypot": False,
        },
    ]

    kept, steps = clean_onchain_pools(pools, min_liquidity_usd=10_000.0)
    assert [p["address"] for p in kept] == ["pool_ok_1", "pool_ok_2"]
    by_kind = {s.kind: s.count for s in steps}
    assert by_kind == {
        "honeypot_exclude": 1,
        "thin_pool_filter": 1,
        "wash_trade_filter": 1,
        "cross_pool_gap": 1,
    }


def test_real_recorded_feeds_populate_cleaning_log_via_api(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    provider = DataProvider(
        [make_recorded_coingecko_adapter(), make_recorded_fred_adapter()],
        fixture_mode=True,
        store=SeriesStore(data_dir=tmp_path, prefix="clean_api__"),
    )
    set_provider_for_tests(provider, fixture_mode=True)
    api_client = TestClient(app)
    try:
        # 1. GET /series on US10Y_real fills US bond-market weekday holidays and logs gap_fill
        s_res = api_client.get(
            "/series",
            params={
                "ids": "us10y_real,nvdax",
                "field": "price",
                "freq": "1d",
                "from": "2025-12-12T00:00:00Z",
                "to": "2026-12-11T00:00:00Z",
            },
        )
        assert s_res.status_code == 200
        series_items = [Series.model_validate(x) for x in s_res.json()]
        tips_cleaning = series_items[0].provenance.cleaning
        assert any(step.kind == "gap_fill" and step.count > 0 for step in tips_cleaning)

        # 2. POST /studies/run populates real calendar_align (and any outlier_cap) entries
        rb_res = api_client.post(
            "/studies/run",
            json={
                "studyId": "rolling_beta",
                "params": {"x": "us10y_real", "y": "btc", "window": "60D"},
                "range": {"from": "2025-12-12T00:00:00Z", "to": "2026-12-11T00:00:00Z"},
            },
        )
        assert rb_res.status_code == 200
        rb = StudyResult.model_validate(rb_res.json())
        all_steps = [step for p in rb.provenance for step in p.cleaning]
        assert len(all_steps) >= 2
        assert any(step.kind == "calendar_align" and step.count > 50 for step in all_steps)
    finally:
        set_provider_for_tests(None, fixture_mode=True)
