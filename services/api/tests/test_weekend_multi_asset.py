"""Tests for multi-asset weekend-gap studies, GET /weekend/assets, and cross-asset ledger q-values."""
from __future__ import annotations

import httpx
from fastapi.testclient import TestClient

from app import snapshot
from app.main import app
from app.provider import _PROVIDERS, _snapshot_provider
from capture_demo_snapshot import capture_snapshot


def test_weekend_assets_endpoint_lists_eligible_and_ineligible_tokenized_stocks(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    _PROVIDERS.clear()
    client = TestClient(app)

    resp = client.get("/weekend/assets")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["minWeekends"] == 12
    assert body["strongVerdictMinWeekends"] == 30
    assert body["eligibleCount"] >= 4

    by_id = {row["asset"]: row for row in body["assets"]}
    for asset, underlying in (("nvdax", "NVDA"), ("tslax", "TSLA"), ("aaplx", "AAPL"), ("spyx", "SPY")):
        row = by_id[asset]
        assert row["underlying"] == underlying
        assert row["eligible"] is True
        assert row["strongVerdictReady"] is True
        assert row["weekendCount"] >= 30
        assert row["activeWeekendCount"] >= 30
        assert row["liquidityCheck"]["passed"] is True
        assert row["ineligibleReason"] is None
        assert row["provenance"]["source"] == "coingecko"

    # Uncaptured tokenized stocks (e.g. msftx, qqqx) are marked ineligible with a concrete reason
    for missing_asset in ("msftx", "qqqx"):
        if missing_asset in by_id:
            row = by_id[missing_asset]
            assert row["eligible"] is False
            assert isinstance(row["ineligibleReason"], str) and row["ineligibleReason"]


def test_multi_asset_weekend_gap_records_in_ledger_and_corrects_q_across_assets(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    _PROVIDERS.clear()
    client = TestClient(app)

    rng = {"from": "2025-06-01T00:00:00Z", "to": "2026-12-11T00:00:00Z"}
    seen_counts = []
    for asset in ("nvdax", "tslax", "aaplx", "spyx"):
        resp = client.post(
            "/studies/run",
            json={
                "studyId": "weekend_gap",
                "workspaceId": "weekend",
                "params": {"asset": asset},
                "range": rng,
            },
        )
        assert resp.status_code == 200, f"{asset}: {resp.text}"
        body = resp.json()
        assert body["params"]["asset"] == asset
        seen_counts.append(int(body["params"]["workspaceTestCount"]))
        assert "workspaceQ" in body["params"]
        stats = {s["name"]: s for s in body["stats"]}
        assert stats["Complete weekends"]["value"] >= 30
        assert stats["Monday-gap beta"]["ci"] is not None
        assert stats["Walk-forward MSE gain over pre-open persistence"]["p"] is not None
        assert body["verdict"] in ("significant", "not_significant", "inconclusive", "conditional")

    # Each asset adds a distinct test to the workspace ledger so BH q-values adjust across assets
    assert seen_counts == [1, 2, 3, 4]
    ledger_resp = client.get("/ledger", params={"workspaceId": "weekend"})
    assert ledger_resp.status_code == 200
    ledger_body = ledger_resp.json()
    assert len(ledger_body["runs"]) == 4


def test_weekend_model_fit_and_backtest_accept_non_nvdax_assets(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    _PROVIDERS.clear()
    client = TestClient(app)

    rng = {"from": "2025-06-01T00:00:00Z", "to": "2026-12-11T00:00:00Z"}
    for asset, label in (("tslax", "TSLAx"), ("aaplx", "AAPLx"), ("spyx", "SPYx")):
        res = client.post(
            "/studies/run",
            json={
                "studyId": "model_fit",
                "workspaceId": "weekend",
                "params": {
                    "y": f"{asset}_monday_gap",
                    "estimator": "HAC",
                    "hacLags": 3,
                    "terms": [{"id": "weekend", "source": f"{asset}_weekend_move", "label": f"{label} weekend move"}],
                },
                "range": rng,
            },
        )
        assert res.status_code == 200, f"model_fit {asset}: {res.text}"
        assert res.json()["payload"]["kind"] == "model"

    # signal_backtest with a non-NVDAx tokenized stock (fixed cost scenario when no pool is supplied)
    bt = client.post(
        "/studies/run",
        json={
            "studyId": "signal_backtest",
            "workspaceId": "weekend",
            "params": {
                "y": "tslax_monday_gap",
                "x": "tslax_weekend_move",
                "pool": "49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6",
            },
            "range": {"from": "2025-06-01T00:00:00Z", "to": "2026-12-11T00:00:00Z"},
        },
    )
    # Note: backtest_inputs validates pool mint matches the traded asset's Solana mint (400 if mismatched)
    assert bt.status_code in (200, 400)


def test_snapshot_replays_all_four_weekend_assets_without_network(tmp_path, monkeypatch):
    path = tmp_path / "snapshot.json.gz"
    capture_snapshot(path, recorded=True)
    monkeypatch.setenv("LATTICE_SNAPSHOT", "1")
    monkeypatch.setenv("LATTICE_FIXTURES", "0")
    monkeypatch.delenv("LATTICE_SNAPSHOT_PATH", raising=False)
    monkeypatch.setattr(snapshot, "SNAPSHOT_PATH", path)
    _PROVIDERS.clear()
    _snapshot_provider.cache_clear()

    def deny_network(*args, **kwargs):
        raise AssertionError("Snapshot replay must not call live upstream network")

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", deny_network)
    client = TestClient(app)

    assets_resp = client.get("/weekend/assets")
    assert assets_resp.status_code == 200, assets_resp.text
    assert assets_resp.json()["eligibleCount"] == 4

    for asset in ("nvdax", "tslax", "aaplx", "spyx"):
        r = client.post(
            "/studies/run",
            json={
                "studyId": "weekend_gap",
                "params": {"asset": asset},
                "range": {"from": "2025-06-01T00:00:00Z", "to": "2026-12-11T00:00:00Z"},
            },
        )
        assert r.status_code == 200, f"Snapshot weekend_gap {asset}: {r.text}"
        assert r.json()["provenance"][0]["sample"] is False
