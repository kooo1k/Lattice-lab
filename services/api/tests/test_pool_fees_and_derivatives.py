"""Tests for execution_cost pool trades, on-chain pool fees, and GET /derivatives/snapshot."""
from __future__ import annotations

import base64
from datetime import UTC, datetime

import httpx
from fastapi.testclient import TestClient
from lattice_data.recorded_fixtures import RECORDED_AS_OF, make_recorded_solana_transport
from lattice_data.solana_fees import (
    DEMO_EXECUTION_POOLS,
    SolanaRpcClient,
    fetch_pool_fee,
)

from app.demo import warm_demo
from app.main import app
from app.provider import build_default_provider
from app.studies import StudyEvaluator


def test_execution_cost_both_pools_fit_with_onchain_fees_in_fixture_mode(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    client = TestClient(app)

    expected = [
        ("49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6", 10.0),
        ("Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE", 4.0),
    ]
    for pool_addr, expected_fee in expected:
        resp = client.post(
            "/studies/run",
            json={
                "studyId": "execution_cost",
                "params": {"pool": pool_addr, "notionalUsd": 1000},
                "range": {"from": "2026-11-13T00:00:00Z", "to": "2026-12-13T00:00:00Z"},
            },
        )
        assert resp.status_code == 200, f"{pool_addr}: {resp.text}"
        body = resp.json()
        data = body["payload"]["data"]
        assert data["feeKnown"] is True
        assert data["feeBps"] == expected_fee
        assert data["feeFetchedAt"] == "2026-12-11T14:31:00Z"
        assert data["trades"] >= 21
        cal = data.get("calibration") or {}
        assert cal.get("feeBps") == expected_fee
        assert any(p["source"] == "solana" and p["sample"] is True for p in body["provenance"])
        # Fixture pool trades carry a cleaning-log entry recording the constant timestamp shift offset
        trade_provs = [p for p in body["provenance"] if p["source"] == "coingecko" and "/trades" in p["endpoint"]]
        assert trade_provs
        shift_steps = [
            step
            for step in trade_provs[0]["cleaning"]
            if "shifted by a constant offset" in step["detail"] and "s (" in step["detail"]
        ]
        assert len(shift_steps) == 1


def test_pool_fee_unknown_returns_reason_without_guessing():
    # 1. Account missing on-chain (recorded transport returns value=null for unknown address)
    rpc = SolanaRpcClient(
        rpc_url="https://recorded-fixture.invalid",
        transport=make_recorded_solana_transport(),
        now_fn=lambda: RECORDED_AS_OF,
    )
    missing = fetch_pool_fee("11111111111111111111111111111111", rpc_client=rpc, sample=True)
    assert missing.fee_known is False
    assert missing.fee_bps is None
    assert missing.reason and "not found" in missing.reason.lower()

    # 2. Unsupported program owner
    def unsupported_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={
                "jsonrpc": "2.0",
                "id": 1,
                "result": {
                    "value": {
                        "owner": "UnknownDexProgram11111111111111111111111111",
                        "data": [base64.b64encode(b"\x00" * 128).decode("ascii"), "base64"],
                    }
                },
            },
        )

    rpc_unsupported = SolanaRpcClient(
        rpc_url="https://unsupported.invalid",
        transport=httpx.MockTransport(unsupported_handler),
        now_fn=lambda: datetime(2026, 12, 13, 0, 0, tzinfo=UTC),
    )
    quote = fetch_pool_fee("SomePoolAddress1111111111111111111111111111", rpc_client=rpc_unsupported)
    assert quote.fee_known is False
    assert quote.fee_bps is None
    assert quote.reason and "unsupported" in quote.reason.lower()

    # 3. RPC error
    def failing_handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(503, text="Service Unavailable")

    rpc_failing = SolanaRpcClient(
        rpc_url="https://failing.invalid",
        transport=httpx.MockTransport(failing_handler),
    )
    failed = fetch_pool_fee(DEMO_EXECUTION_POOLS[0], rpc_client=rpc_failing)
    assert failed.fee_known is False
    assert failed.fee_bps is None
    assert failed.reason and "failed" in failed.reason.lower()


def test_derivatives_snapshot_endpoint_and_startup_cache(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    client = TestClient(app)

    resp = client.get("/derivatives/snapshot")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["snapshot"] is True
    assert body["snapshotKind"] == "point_in_time"
    assert body["aggregationMethod"] == "open_interest_weighted"
    assert "open-interest-weighted" in body["aggregationDetail"].lower()
    assert body["fundingRateUnit"] == "percent_per_8h"
    assert body["majorVenues"] == ["Binance", "OKX", "Bybit", "Deribit", "CME", "Bitget", "Hyperliquid"]
    assert "no history" in body["label"].lower()
    assert body["fetchedAt"] == "2026-12-11T14:31:00Z"
    assert body["provenance"]["source"] == "coingecko"
    assert body["provenance"]["endpoint"] == "/derivatives?include_tickers=unexpired"
    assert body["provenance"]["sample"] is True

    assets = {item["asset"]: item for item in body["assets"]}
    assert set(assets.keys()) == {"BTC", "ETH", "SOL"}
    for sym in ("BTC", "ETH", "SOL"):
        row = assets[sym]
        assert row["contractType"] == "perpetual"
        assert row["aggregationMethod"] == "open_interest_weighted"
        assert row["units"]["fundingRate"] == "percent_per_8h"
        assert row["openInterestUsd"] > 0
        assert isinstance(row["fundingRate"], float)
        assert isinstance(row["basis"], float)
        assert len(row["venuesUsed"]) == len(set(row["venuesUsed"]))
        assert len(row["venuesUsed"]) >= 1

        included = [v for v in row["venues"] if v["includedInAggregate"]]
        excluded = [v for v in row["venues"] if not v["includedInAggregate"]]
        assert [v["venue"] for v in included] == row["venuesUsed"]
        assert all(v["majorVenue"] in body["majorVenues"] for v in included)
        assert all(v["majorVenue"] is None and v.get("exclusionReason") for v in excluded)

        # Verify open-interest-weighted average math matches included major venues only
        expected_oi = round(sum(v["openInterestUsd"] for v in included), 2)
        assert abs(row["openInterestUsd"] - expected_oi) <= 0.05
        fr_den = sum(v["openInterestUsd"] for v in included if v["fundingRate"] is not None)
        expected_fr = sum(v["fundingRate"] * v["openInterestUsd"] for v in included if v["fundingRate"] is not None) / fr_den
        assert abs(row["fundingRate"] - expected_fr) < 1e-5

        # Verify Hyperliquid 1h funding interval is explicitly noted and scaled 8x to percent per 8h
        for v in included:
            if v["majorVenue"] == "Hyperliquid":
                assert v["fundingIntervalHours"] == 1
                assert "rawFundingRate" in v and "fundingIntervalNote" in v
                assert abs(v["fundingRate"] - v["rawFundingRate"] * 8.0) < 1e-5
            else:
                assert v["fundingIntervalHours"] == 8

    # Verify warm_demo populates the provider's in-memory derivatives cache
    provider = build_default_provider(fixture_mode=True)
    evaluator = StudyEvaluator()
    assert not provider._derivatives_cache
    warm_demo(provider, evaluator)
    assert None in provider._derivatives_cache
