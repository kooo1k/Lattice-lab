"""Tests for DuckDB + Parquet storage and backfill with per-value provenance (DA-11, DA-14)."""
from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

from app.provider import DataProvider
from lattice_contracts.models import CleaningStep, Provenance, Series
from lattice_data.recorded_fixtures import (
    RECORDED_AS_OF,
    make_recorded_coingecko_adapter,
    make_recorded_fred_adapter,
)
from lattice_data.storage import SeriesStore


def test_put_and_load_series_preserves_point_level_provenance(tmp_path: Path) -> None:
    store = SeriesStore(data_dir=tmp_path)

    batch1 = Series(
        instrument_id="btc",
        field="price",
        freq="1d",
        points=[
            ("2026-12-09T00:00:00Z", 97500.0),
            ("2026-12-10T00:00:00Z", 98200.0),
        ],
        provenance=Provenance(
            source="coingecko",
            endpoint="/coins/{id}/market_chart/range",
            fetched_at="2026-12-10T12:00:00Z",
            as_of="2026-12-10T00:00:00Z",
            cleaning=[CleaningStep(kind="gap_fill", count=1, detail="Filled 1 missing interval.")],
            sample=False,
        ),
    )
    pq_path = store.put_series(batch1)
    assert pq_path.is_file()
    assert pq_path.name == "btc__price__1d.parquet"

    # Incremental second batch updates Dec 11 with a later fetched_at while Dec 9-10 keep theirs
    batch2 = Series(
        instrument_id="btc",
        field="price",
        freq="1d",
        points=[
            ("2026-12-11T00:00:00Z", 100400.0),
        ],
        provenance=Provenance(
            source="coingecko",
            endpoint="/coins/{id}/market_chart/range",
            fetched_at="2026-12-11T14:30:00Z",
            as_of="2026-12-11T00:00:00Z",
            cleaning=[],
            sample=False,
        ),
    )
    store.put_series(batch2)

    obs = store.query_observations("btc", "price", "1d")
    assert [o.ts for o in obs] == [
        "2026-12-09T00:00:00Z",
        "2026-12-10T00:00:00Z",
        "2026-12-11T00:00:00Z",
    ]
    assert obs[0].provenance.fetched_at == "2026-12-10T12:00:00Z"
    assert obs[0].provenance.cleaning[0].kind == "gap_fill"
    assert obs[2].provenance.fetched_at == "2026-12-11T14:30:00Z"

    loaded = store.load_series(
        "btc",
        "price",
        "1d",
        start=datetime(2026, 12, 9, 0, 0, tzinfo=UTC),
        end=datetime(2026, 12, 11, 23, 59, tzinfo=UTC),
    )
    assert loaded is not None
    validated = Series.model_validate(loaded.model_dump(by_alias=True))
    assert len(validated.points) == 3
    assert validated.provenance.fetched_at == "2026-12-11T14:30:00Z"
    assert validated.provenance.as_of == "2026-12-11T00:00:00Z"


def test_backfill_populates_parquet_and_serves_provider_without_refetching(tmp_path: Path) -> None:
    store = SeriesStore(data_dir=tmp_path, prefix="fixture__")
    cg = make_recorded_coingecko_adapter()
    fred = make_recorded_fred_adapter()

    report = store.backfill(
        [cg, fred],
        start=datetime(2024, 12, 11, 0, 0, tzinfo=UTC),
        end=RECORDED_AS_OF,
        instrument_ids=["btc", "nvdax", "us10y_real", "reserves"],
        mark_sample=True,
    )
    assert report.stored_series == 4
    assert report.total_points > 1500
    assert all(p.is_file() for p in report.parquet_files)

    # Fresh adapters with zero prior calls: DataProvider must hit DuckDB/Parquet directly
    fresh_cg = make_recorded_coingecko_adapter()
    fresh_fred = make_recorded_fred_adapter()
    provider = DataProvider([fresh_cg, fresh_fred], fixture_mode=True, store=store)

    btc = provider.load_or_fetch_series(
        "btc",
        field="price",
        freq="1d",
        start=datetime(2025, 12, 12, 0, 0, tzinfo=UTC),
        end=datetime(2026, 12, 11, 0, 0, tzinfo=UTC),
    )
    tips = provider.load_or_fetch_series(
        "us10y_real",
        field="yield",
        freq="1d",
        start=datetime(2025, 12, 12, 0, 0, tzinfo=UTC),
        end=datetime(2026, 12, 11, 0, 0, tzinfo=UTC),
    )
    assert len(btc.points) >= 360
    assert len(tips.points) >= 240
    assert btc.provenance.sample is True
    assert fresh_cg.calls() == []
    assert fresh_fred.calls() == []


def test_backfill_xstocks_hourly_stores_full_launch_history_in_90d_chunks(tmp_path: Path) -> None:
    from lattice_data.adapters.coingecko import XSTOCKS_LAUNCH_START
    from lattice_data.monday_open import extract_monday_open_windows

    store = SeriesStore(data_dir=tmp_path, prefix="xstock_test__")
    cg = make_recorded_coingecko_adapter()

    report = store.backfill_xstocks_hourly(
        cg,
        start=XSTOCKS_LAUNCH_START,
        end=RECORDED_AS_OF,
        instrument_ids=["nvdax"],
        mark_sample=True,
    )
    assert report.stored_series == 1
    assert report.total_points > 12_000
    assert store.covers_range("nvdax", "price", "1h", XSTOCKS_LAUNCH_START, RECORDED_AS_OF)

    # Requested multiple 90-day chunks from /coins/{id}/market_chart/range
    calls = {c["endpoint"]: c["count"] for c in cg.calls()}
    assert calls.get("/coins/{id}/market_chart/range", 0) >= 6

    loaded = store.load_series("nvdax", "price", "1h", XSTOCKS_LAUNCH_START, RECORDED_AS_OF)
    assert loaded is not None
    windows = extract_monday_open_windows(loaded)
    assert len(windows) >= 70
