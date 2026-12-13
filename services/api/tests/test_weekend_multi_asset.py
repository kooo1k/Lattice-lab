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
    expected_pools = {
        "nvdax": ("NVDA", "49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6", 10.0),
        "tslax": ("TSLA", "8aDaBQkTrS6HVMjyc6EZebgdiaXhLYGriDWKWWp1NpFF", 10.0),
        "aaplx": ("AAPL", "CKwJZwm7oj3nu4653N1EpDrqXbXAYXoPFiPeEnLouF8y", 25.0),
        "spyx": ("SPY", "6truu3rZuiB9rKQg4VYC3Dt3QwV7DgwGqXrYUcrvnDDE", 10.0),
    }
    for asset, (underlying, pool_addr, fee_bps) in expected_pools.items():
        row = by_id[asset]
        assert row["underlying"] == underlying
        assert row["poolAddress"] == pool_addr
        assert row["feeKnown"] is True
        assert row["feeBps"] == fee_bps
        assert row["poolUnavailableReason"] is None
        assert row["eligible"] is True
        assert row["strongVerdictReady"] is True
        assert row["weekendCount"] >= 30
        assert row["activeWeekendCount"] >= 30
        assert row["liquidityCheck"]["passed"] is True
        assert row["ineligibleReason"] is None
        assert row["provenance"]["source"] == "coingecko"

    # Uncaptured tokenized stocks (e.g. msftx, qqqx) are marked ineligible with a concrete reason and no on-chain pool
    for missing_asset in ("msftx", "qqqx"):
        if missing_asset in by_id:
            row = by_id[missing_asset]
            assert row["eligible"] is False
            assert row["poolAddress"] is None
            assert row["poolUnavailableReason"] == "no on-chain pool"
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
                "record": True,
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

    # execution_cost and signal_backtest with real Solana pools + on-chain fees for TSLAx, AAPLx, SPYx
    xstock_pools = [
        ("tslax", "8aDaBQkTrS6HVMjyc6EZebgdiaXhLYGriDWKWWp1NpFF", 10.0),
        ("aaplx", "CKwJZwm7oj3nu4653N1EpDrqXbXAYXoPFiPeEnLouF8y", 25.0),
        ("spyx", "6truu3rZuiB9rKQg4VYC3Dt3QwV7DgwGqXrYUcrvnDDE", 10.0),
    ]
    for asset, pool_addr, expected_fee in xstock_pools:
        ec = client.post(
            "/studies/run",
            json={
                "studyId": "execution_cost",
                "params": {"pool": pool_addr, "notionalUsd": 1000},
                "range": {"from": "2026-11-11T00:00:00Z", "to": "2026-12-11T00:00:00Z"},
            },
        )
        assert ec.status_code == 200, f"execution_cost {asset}: {ec.text}"
        ec_data = ec.json()["payload"]["data"]
        assert ec_data["feeKnown"] is True
        assert ec_data["feeBps"] == expected_fee
        assert ec_data["trades"] >= 21

        bt = client.post(
            "/studies/run",
            json={
                "studyId": "signal_backtest",
                "workspaceId": "weekend",
                "params": {"y": f"{asset}_monday_gap", "x": f"{asset}_weekend_move"},
                "range": {"from": "2025-06-01T00:00:00Z", "to": "2026-12-11T00:00:00Z"},
            },
        )
        assert bt.status_code == 200, f"signal_backtest {asset}: {bt.text}"
        bt_body = bt.json()
        assert bt_body["verdict"] in ("significant", "not_significant", "inconclusive", "conditional")
        assert any(p["source"] == "solana" for p in bt_body["provenance"])

    # Asset with no usable on-chain pool returns a clear "no on-chain pool" reason
    no_pool = client.post(
        "/studies/run",
        json={
            "studyId": "signal_backtest",
            "params": {"y": "msftx_monday_gap", "x": "msftx_weekend_move"},
            "range": {"from": "2025-06-01T00:00:00Z", "to": "2026-12-11T00:00:00Z"},
        },
    )
    assert no_pool.status_code == 422
    assert no_pool.json()["error"]["code"] == "no_onchain_pool"
    assert "no on-chain pool" in no_pool.json()["error"]["message"].lower()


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
