"""Integration tests for GET /studies and POST /studies/run via lattice_quant (BL-03)."""
from __future__ import annotations

from pathlib import Path

import pytest
from app.main import app
from app.provider import DataProvider, set_provider_for_tests
from app.studies import get_study_evaluator
from fastapi.testclient import TestClient
from lattice_contracts.models import StudyDef, StudyResult
from lattice_data.recorded_fixtures import (
    make_recorded_coingecko_adapter,
    make_recorded_fred_adapter,
)
from lattice_data.storage import SeriesStore
from lattice_quant.registry import catalogue as raw_quant_catalogue


def _configure_isolated_fixture_provider(tmp_path: Path) -> tuple[DataProvider, object, object]:
    get_study_evaluator().clear_cache()
    cg = make_recorded_coingecko_adapter()
    fred = make_recorded_fred_adapter()
    store = SeriesStore(data_dir=tmp_path, prefix="test_fixture__")
    provider = DataProvider([cg, fred], fixture_mode=True, store=store)
    set_provider_for_tests(provider, fixture_mode=True)
    return provider, cg, fred


def test_get_studies_serves_quant_registry_catalogue(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    _configure_isolated_fixture_provider(tmp_path)
    api_client = TestClient(app)
    try:
        res = api_client.get("/studies")
        assert res.status_code == 200
        payload = res.json()
        defs = [StudyDef.model_validate(item) for item in payload]
        ids = {d.id for d in defs}

        expected_registry_ids = {d.id for d in raw_quant_catalogue()}
        assert expected_registry_ids <= ids
        assert {
            "rolling_beta",
            "rolling_corr_multi",
            "weekend_gap",
            "regime_shading",
            "regime_scatter",
            "corr_surface",
            "corr_heatmap",
            "eigen_spectrum",
            "granger",
            "model_fit",
            "compass",
            "onchain_screen",
        } <= ids

        # API enriches copies with Workstation defaults without mutating lattice_quant's definitions
        rb_api = next(d for d in defs if d.id == "rolling_beta")
        rb_inputs = {inp.name: inp for inp in rb_api.inputs}
        assert rb_inputs["x"].default == "us10y_real"
        assert rb_inputs["y"].default == "btc"

        rb_raw = next(d for d in raw_quant_catalogue() if d.id == "rolling_beta")
        assert rb_raw.inputs[0].default is None

        # Every StudyDef whose inputs all carry defaults executes cleanly via POST /studies/run
        for study_def in defs:
            if any(inp.default is None for inp in study_def.inputs):
                continue
            default_params = {
                inp.name: inp.default
                for inp in study_def.inputs
                if inp.default is not None
            }
            run_res = api_client.post(
                "/studies/run",
                json={
                    "studyId": study_def.id,
                    "params": default_params,
                    "range": {"from": "2025-12-12T00:00:00Z", "to": "2026-12-11T23:59:59Z"},
                },
            )
            assert run_res.status_code == 200, f"{study_def.id} failed: {run_res.text}"
            sr = StudyResult.model_validate(run_res.json())
            assert sr.study_id == study_def.id
    finally:
        set_provider_for_tests(None, fixture_mode=True)


def test_post_studies_run_rolling_beta_and_rolling_corr_multi(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    _configure_isolated_fixture_provider(tmp_path)
    api_client = TestClient(app)
    try:
        # 1. rolling_beta across mixed calendars: FRED US10Y_real (release/business days) vs BTC (24x7)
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
        assert rb.study_id == "rolling_beta"
        assert rb.payload.kind == "pane"
        assert len(rb.payload.lines) == 1
        assert len(rb.payload.lines[0].points) >= 180
        assert rb.stats[0].ci is not None
        assert rb.stats[0].p is not None
        assert rb.stats[0].q is not None
        assert rb.verdict is not None
        assert {p.source for p in rb.provenance} == {"fred", "coingecko"}
        assert all(any(c.kind == "calendar_align" for c in p.cleaning) for p in rb.provenance)

        # 2. rolling_corr_multi across ETH vs BTC (7D, 30D, 60D)
        rc_res = api_client.post(
            "/studies/run",
            json={
                "studyId": "rolling_corr_multi",
                "params": {"x": "eth", "y": "btc", "window": "7D,30D,60D"},
                "range": {"from": "2026-06-01T00:00:00Z", "to": "2026-12-11T00:00:00Z"},
            },
        )
        assert rc_res.status_code == 200
        rc = StudyResult.model_validate(rc_res.json())
        assert rc.study_id == "rolling_corr_multi"
        assert rc.payload.kind == "pane"
        assert [line.name for line in rc.payload.lines] == [
            "Pearson 7D",
            "Pearson 30D",
            "Pearson 60D",
        ]
        assert len(rc.stats) == 3
        assert all(s.ci is not None and s.p is not None and s.q is not None for s in rc.stats)
    finally:
        set_provider_for_tests(None, fixture_mode=True)


def test_post_studies_run_honours_requested_range_and_caches_results(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    _configure_isolated_fixture_provider(tmp_path)
    api_client = TestClient(app)
    try:
        req_sub = {
            "studyId": "rolling_beta",
            "params": {"x": "nvdax", "y": "btc", "window": "30D"},
            "range": {"from": "2026-03-01T00:00:00Z", "to": "2026-07-31T00:00:00Z"},
        }
        r1 = api_client.post("/studies/run", json=req_sub)
        assert r1.status_code == 200
        sr1 = StudyResult.model_validate(r1.json())
        assert sr1.range.from_ == "2026-03-01T00:00:00Z"
        assert sr1.range.to == "2026-07-31T00:00:00Z"
        pts = sr1.payload.lines[0].points  # type: ignore[union-attr]
        assert len(pts) > 50
        for ts_iso, _ in pts:
            assert "2026-03-01" <= ts_iso[:10] <= "2026-07-31"

        # Second identical request hits StudyEvaluator cache identically
        r2 = api_client.post("/studies/run", json=req_sub)
        assert r2.status_code == 200
        assert r2.json() == r1.json()

        # Batch endpoint preserves request ordering
        batch = api_client.post(
            "/studies/run-batch",
            json={
                "items": [
                    req_sub,
                    {
                        "studyId": "rolling_corr_multi",
                        "params": {"x": "sol", "y": "btc", "window": "30D"},
                        "range": {"from": "2026-08-01T00:00:00Z", "to": "2026-12-11T00:00:00Z"},
                    },
                ]
            },
        )
        assert batch.status_code == 200
        batch_items = [StudyResult.model_validate(x) for x in batch.json()]
        assert [x.study_id for x in batch_items] == ["rolling_beta", "rolling_corr_multi"]
    finally:
        set_provider_for_tests(None, fixture_mode=True)


def test_post_studies_run_returns_structured_insufficient_data_with_min_obs(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    _configure_isolated_fixture_provider(tmp_path)
    api_client = TestClient(app)
    try:
        res = api_client.post(
            "/studies/run",
            json={
                "studyId": "rolling_beta",
                "params": {"x": "us10y_real", "y": "btc", "window": "60D"},
                "range": {"from": "2026-12-01T00:00:00Z", "to": "2026-12-10T00:00:00Z"},
            },
        )
        assert res.status_code == 200
        refusal = res.json()["refusal"]
        assert refusal["minimumRequired"] == 30
        assert refusal["observationCount"] < 30
    finally:
        set_provider_for_tests(None, fixture_mode=True)


def test_weekend_gap_runs_on_recorded_hourly_prices(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    _configure_isolated_fixture_provider(tmp_path)
    api_client = TestClient(app)
    try:
        # Recent 100-day range uses /rwas/{id}/market_chart (14 complete weekends)
        res_100d = api_client.post(
            "/studies/run",
            json={
                "studyId": "weekend_gap",
                "params": {"asset": "nvdax"},
                "range": {"from": "2026-09-02T00:00:00Z", "to": "2026-12-11T23:59:59Z"},
            },
        )
        assert res_100d.status_code == 200
        wg_100d = StudyResult.model_validate(res_100d.json())
        assert wg_100d.study_id == "weekend_gap"
        assert wg_100d.verdict == "conditional"
        stats_100d = {s.name: s for s in wg_100d.stats}
        assert stats_100d["Complete weekends"].value == 14.0
        assert stats_100d["Held-out weekends"].value == 6.0
        assert stats_100d["10:00 ET hourly observations"].value == 14.0
        assert wg_100d.provenance[0].endpoint == "/rwas/{id}/market_chart"
        assert wg_100d.provenance[0].sample is True

        # Multi-month range backfills 90-day chunks from /coins/{id}/market_chart/range
        res_wg = api_client.post(
            "/studies/run",
            json={
                "studyId": "weekend_gap",
                "params": {"asset": "nvdax"},
                "range": {"from": "2025-06-01T00:00:00Z", "to": "2026-12-11T23:59:59Z"},
            },
        )
        assert res_wg.status_code == 200
        wg = StudyResult.model_validate(res_wg.json())
        assert wg.study_id == "weekend_gap"
        assert wg.payload.kind == "lens"
        assert wg.payload.lens == "scatter"
        stats_by_name = {s.name: s for s in wg.stats}
        assert stats_by_name["Complete weekends"].value >= 70.0
        assert stats_by_name["Held-out weekends"].value >= 60.0
        assert stats_by_name["10:00 ET hourly observations"].value == stats_by_name["Complete weekends"].value
        assert stats_by_name["Monday-gap beta"].ci is not None
        assert stats_by_name["Walk-forward MSE gain over pre-open persistence"].ci is not None
        assert len(wg.payload.data["points"]) == int(stats_by_name["Complete weekends"].value)
        assert wg.provenance[0].source == "coingecko"
        assert wg.provenance[0].endpoint == "/coins/{id}/market_chart/range"
        assert wg.provenance[0].sample is True
    finally:
        set_provider_for_tests(None, fixture_mode=True)

    monkeypatch.setenv("LATTICE_FIXTURES", "0")
    cg_live = make_recorded_coingecko_adapter()
    fred_live = make_recorded_fred_adapter()
    set_provider_for_tests(
        DataProvider(
            [cg_live, fred_live],
            fixture_mode=False,
            store=SeriesStore(data_dir=tmp_path, prefix="live_test__"),
        ),
        fixture_mode=False,
    )
    try:
        live_ok = api_client.post(
            "/studies/run",
            json={
                "studyId": "rolling_beta",
                "params": {"x": "us10y_real", "y": "btc", "window": "60D"},
                "range": {"from": "2026-06-01T00:00:00Z", "to": "2026-12-11T00:00:00Z"},
            },
        )
        assert live_ok.status_code == 200
        live_sr = StudyResult.model_validate(live_ok.json())
        assert all(p.sample is False for p in live_sr.provenance)

        res_live = api_client.post(
            "/studies/run",
            json={
                "studyId": "does_not_exist",
                "params": {},
                "range": {"from": "2025-12-12T00:00:00Z", "to": "2026-12-11T00:00:00Z"},
            },
        )
        assert res_live.status_code == 404
        assert res_live.json()["error"]["code"] == "unknown_study"
    finally:
        set_provider_for_tests(None, fixture_mode=False)

