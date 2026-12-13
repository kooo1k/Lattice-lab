"""Tests for isolated reversing-spike cleaning (AAPLx vs NVDAx) and optional ledger hypothesis notes."""
from __future__ import annotations

from fastapi.testclient import TestClient
from lattice_data.adapters.coingecko import XSTOCKS_LAUNCH_START
from lattice_data.cleaning import CleaningConfig, clean_series
from lattice_data.recorded_fixtures import RECORDED_AS_OF, make_recorded_coingecko_adapter

from app.main import app
from app.provider import _PROVIDERS


def test_reversing_spike_rule_catches_aaplx_bad_tick_and_preserves_nvdax_rally():
    adapter = make_recorded_coingecko_adapter()
    by_id = {i.id: i for i in adapter.instruments()}

    # 1. AAPLx has an isolated single-hour bad tick on 2025-07-03T11:00:00Z (214.17 -> 236.72 -> 214.46)
    aaplx_raw = adapter.fetch(by_id["aaplx"], field="price", freq="1h", start=XSTOCKS_LAUNCH_START, end=RECORDED_AS_OF)
    raw_ts = {ts for ts, _ in aaplx_raw.points}
    assert "2025-07-03T11:00:00Z" in raw_ts

    aaplx_clean = clean_series(
        aaplx_raw,
        instrument=by_id["aaplx"],
        config=CleaningConfig(fill_gaps=False, cap_outliers=False, drop_stale_prices=False, drop_reversing_spikes=True),
    )
    clean_ts = {ts for ts, _ in aaplx_clean.points}
    assert "2025-07-03T11:00:00Z" not in clean_ts
    spike_steps = [
        s for s in aaplx_clean.provenance.cleaning if "reversing bad tick" in s.detail
    ]
    assert len(spike_steps) == 1
    assert spike_steps[0].count == 1
    assert "2025-07-03T11:00:00Z" in spike_steps[0].detail

    # 2. NVDAx 23 Nov 2026 (+20% weekend move, +28% log Monday gap) is a sustained multi-hour rally, NOT a bad tick
    nvdax_raw = adapter.fetch(by_id["nvdax"], field="price", freq="1h", start=XSTOCKS_LAUNCH_START, end=RECORDED_AS_OF)
    nvdax_clean = clean_series(
        nvdax_raw,
        instrument=by_id["nvdax"],
        config=CleaningConfig(fill_gaps=False, cap_outliers=False, drop_stale_prices=False, drop_reversing_spikes=True),
    )
    nvdax_ts = {ts for ts, _ in nvdax_clean.points}
    assert "2026-11-23T14:00:00Z" in nvdax_ts
    assert "2026-11-23T15:00:00Z" in nvdax_ts
    assert not any("reversing bad tick" in s.detail for s in nvdax_clean.provenance.cleaning)


def test_post_studies_run_stores_escaped_hypothesis_in_ledger_and_enforces_bounds(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    _PROVIDERS.clear()
    client = TestClient(app)

    rng = {"from": "2026-06-01T00:00:00Z", "to": "2026-12-11T00:00:00Z"}

    # 1. Valid hypothesis with HTML characters is escaped and persisted in GET /ledger
    note = 'BTC beta < 0 when US10Y real > 2% & "risk-off" <script>alert(1)</script>'
    ok = client.post(
        "/studies/run",
        json={
            "studyId": "rolling_beta",
            "workspaceId": "hyp_test",
            "record": True,
            "hypothesis": note,
            "params": {"x": "us10y_real", "y": "btc", "window": "60D"},
            "range": rng,
        },
    )
    assert ok.status_code == 200, ok.text

    # 2. Run without hypothesis returns None in GET /ledger
    no_hyp = client.post(
        "/studies/run",
        json={
            "studyId": "rolling_beta",
            "workspaceId": "hyp_test",
            "record": True,
            "params": {"x": "us10y_real", "y": "btc", "window": "90D"},
            "range": rng,
        },
    )
    assert no_hyp.status_code == 200, no_hyp.text

    ledger_resp = client.get("/ledger", params={"workspaceId": "hyp_test"})
    assert ledger_resp.status_code == 200
    runs = ledger_resp.json()["runs"]
    assert len(runs) == 2
    assert runs[0]["hypothesis"] is None
    assert "&lt;script&gt;" in runs[1]["hypothesis"]
    assert "<script>" not in runs[1]["hypothesis"]
    assert "&amp;" in runs[1]["hypothesis"]

    # 3. Hypothesis > 500 characters rejected with 400
    too_long = client.post(
        "/studies/run",
        json={
            "studyId": "rolling_beta",
            "workspaceId": "hyp_test",
            "hypothesis": "x" * 501,
            "params": {"x": "us10y_real", "y": "btc", "window": "60D"},
            "range": rng,
        },
    )
    assert too_long.status_code == 400
    assert too_long.json()["error"]["code"] == "invalid_params"

    # 4. Non-string hypothesis rejected with 400
    non_str = client.post(
        "/studies/run",
        json={
            "studyId": "rolling_beta",
            "workspaceId": "hyp_test",
            "hypothesis": 12345,
            "params": {"x": "us10y_real", "y": "btc", "window": "60D"},
            "range": rng,
        },
    )
    assert non_str.status_code == 400
    assert non_str.json()["error"]["code"] == "invalid_params"
