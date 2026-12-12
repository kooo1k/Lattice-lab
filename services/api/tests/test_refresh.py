"""Tests for DO-03 scheduled live background refresh."""
from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path
import time

from fastapi.testclient import TestClient
from lattice_data.recorded_fixtures import (
    make_recorded_coingecko_adapter,
    make_recorded_fred_adapter,
)
from lattice_data.storage import SeriesStore
import pytest

from app.main import app
from app.provider import DataProvider, set_provider_for_tests
from app.refresh import (
    DEFAULT_REFRESH_SECONDS,
    refresh_demo_cache,
    refresh_interval_seconds,
    should_enable_refresh,
)
from app.studies import get_study_evaluator


def test_refresh_disabled_in_fixture_and_snapshot_modes_and_configurable(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("LATTICE_REFRESH_SECONDS", raising=False)
    assert refresh_interval_seconds() == DEFAULT_REFRESH_SECONDS

    fixture_provider = DataProvider(
        [make_recorded_coingecko_adapter(), make_recorded_fred_adapter()],
        fixture_mode=True,
    )
    assert should_enable_refresh(fixture_provider) is False

    snapshot_provider = DataProvider(
        [make_recorded_coingecko_adapter(), make_recorded_fred_adapter()],
        fixture_mode=False,
        snapshot_at=datetime(2026, 12, 12, 15, 0, tzinfo=UTC),
    )
    assert should_enable_refresh(snapshot_provider) is False

    live_provider = DataProvider(
        [make_recorded_coingecko_adapter(), make_recorded_fred_adapter()],
        fixture_mode=False,
    )
    assert should_enable_refresh(live_provider) is True

    monkeypatch.setenv("LATTICE_REFRESH_SECONDS", "0")
    assert refresh_interval_seconds() == 0.0
    assert should_enable_refresh(live_provider) is False

    monkeypatch.setenv("LATTICE_REFRESH_SECONDS", "300")
    assert refresh_interval_seconds() == 300.0
    assert should_enable_refresh(live_provider) is True


def test_refresh_demo_cache_updates_live_series_studies_and_logs_source_calls(
    tmp_path: Path,
) -> None:
    cg = make_recorded_coingecko_adapter()
    fred = make_recorded_fred_adapter()
    store = SeriesStore(data_dir=tmp_path, prefix="refresh_live__")
    live_provider = DataProvider([cg, fred], fixture_mode=False, store=store)
    evaluator = get_study_evaluator()
    evaluator.clear_cache()

    try:
        report = refresh_demo_cache(live_provider, evaluator, pace_seconds=0.0)
        assert report.skipped is False
        # 19 compass assets + NVDAx hourly + US10Y_real + reserves (BTC/SOL hourly may 404 on daily-only cassettes)
        assert report.refreshed_series >= 20
        assert report.refreshed_studies >= 5

        recent = live_provider.source_calls.recent("workstation")
        fed_labels = {
            call["fed"]
            for row in recent
            for call in row.get("calls", [])
        }
        assert any(label.startswith("Scheduled refresh:") for label in fed_labels)
        assert "Scheduled refresh: NVDAx hourly" in fed_labels
        assert "Scheduled refresh: US 10Y real" in fed_labels
        assert "Scheduled refresh: Fed reserves" in fed_labels
        assert "Scheduled refresh: compass universe" in fed_labels

        # Fixture provider refuses refresh cleanly
        fix_provider = DataProvider([make_recorded_coingecko_adapter()], fixture_mode=True)
        skipped = refresh_demo_cache(fix_provider, evaluator, pace_seconds=0.0)
        assert skipped.skipped is True
        assert skipped.refreshed_series == 0
    finally:
        evaluator.clear_cache()


def test_lifespan_starts_and_cancels_refresh_loop_only_in_live_mode(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    ticks: list[str] = []

    def fake_refresh(provider, evaluator, *, pace_seconds=0.15):
        ticks.append("tick")
        return None

    monkeypatch.setattr("app.refresh.refresh_demo_cache", fake_refresh)
    monkeypatch.setattr("app.main.warm_demo", lambda *args, **kwargs: None)

    # Fixture mode: loop must NOT run
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.setenv("LATTICE_REFRESH_SECONDS", "0.02")
    monkeypatch.setenv("COINGECKO_API_KEY", "dummy-key")
    monkeypatch.setenv("FRED_API_KEY", "dummy-key")
    fix_provider = DataProvider(
        [make_recorded_coingecko_adapter(), make_recorded_fred_adapter()],
        fixture_mode=True,
    )
    set_provider_for_tests(fix_provider, fixture_mode=True)
    try:
        with TestClient(app):
            time.sleep(0.08)
        assert ticks == []
    finally:
        set_provider_for_tests(None, fixture_mode=True)

    # Live mode: loop runs on configured interval and cancels cleanly on exit
    monkeypatch.setenv("LATTICE_FIXTURES", "0")
    monkeypatch.setenv("LATTICE_REFRESH_SECONDS", "0.02")
    live_provider = DataProvider(
        [make_recorded_coingecko_adapter(), make_recorded_fred_adapter()],
        fixture_mode=False,
    )
    set_provider_for_tests(live_provider, fixture_mode=False)
    try:
        with TestClient(app):
            time.sleep(0.09)
        count_at_exit = len(ticks)
        assert count_at_exit >= 1
        time.sleep(0.06)
        assert len(ticks) == count_at_exit
    finally:
        set_provider_for_tests(None, fixture_mode=False)
