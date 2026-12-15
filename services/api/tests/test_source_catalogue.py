import json
from datetime import UTC, datetime
from types import SimpleNamespace

from fastapi.testclient import TestClient

from app import main
from app.source_calls import SourceCalls
from app.source_catalogue import GROUPS, snapshot_endpoint_counts


def test_legacy_snapshot_counts_each_distinct_response():
    keys = [
        ["/api/v3/coins/bitcoin/market_chart/range", {"interval": "daily"}],
        ["/api/v3/coins/solana/market_chart/range", {"interval": "daily"}],
        ["/api/v3/onchain/networks/solana/pools/example/ohlcv/day", {}],
        ["/api/v3/onchain/networks/solana/pools/example/trades", {}],
        ["/fred/release/dates", {"release_id": "50"}],
        ["solana_rpc", "getAccountInfo", "example"],
    ]
    responses = {json.dumps(key): {} for key in keys}
    counts = snapshot_endpoint_counts(responses)
    assert counts == {
        ("coingecko", "/coins/{id}/market_chart/range"): 2,
        ("coingecko", "/onchain/networks/solana/pools/{address}/ohlcv/day"): 1,
        ("coingecko", "/onchain/networks/solana/pools/{address}/trades"): 1,
        ("fred", "/fred/release/dates"): 1,
        ("solana", "solana:getAccountInfo"): 1,
    }
    actual = snapshot_endpoint_counts(responses, {key: 5 for key in responses})
    assert actual == {pair: value * 5 for pair, value in counts.items()}


def test_catalogue_lists_optional_endpoints_without_a_recorded_call():
    inventory = {(source, endpoint) for source, _, rows in GROUPS for endpoint, _ in rows}
    assert ("coingecko", "/coins/markets") in inventory
    assert ("coingecko", "/rwas/list") in inventory
    assert ("coingecko", "/onchain/networks/{network}/wallets/{address}/transfers") in inventory
    assert ("coingecko", "/derivatives") in inventory


def test_source_health_uses_capture_status_without_recent_calls(monkeypatch):
    captured = datetime(2026, 12, 14, tzinfo=UTC)
    provider = SimpleNamespace(
        snapshot_at=captured, snapshot_tags=lambda: {"dataMode": "snapshot", "snapshotAt": captured.isoformat()},
        snapshot_endpoint_counts={("coingecko", "/coins/markets"): 1, ("solana", "solana:getAccountInfo"): 1},
        source_calls=SourceCalls(snapshot_at=captured), adapters=[],
    )
    monkeypatch.setattr(main, "get_provider", lambda: provider)
    monkeypatch.setenv("LATTICE_SNAPSHOT", "1")
    rows = {row["source"]: row for row in TestClient(main.app).get("/sources").json()}
    assert rows["coingecko"]["status"] == rows["solana"]["status"] == "snapshot"
    assert rows["coingecko"]["capturedAt"] == rows["solana"]["capturedAt"] == captured.isoformat()
    assert rows["fred"]["status"] == "not_in_snapshot" and rows["fred"]["capturedAt"] is None
    assert rows["solana"]["calls"] == []


def test_live_source_health_keeps_existing_wire_shape(monkeypatch):
    monkeypatch.setattr(main, "get_provider", lambda: SimpleNamespace(source_calls=SourceCalls(), adapters=[]))
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    monkeypatch.setenv("LATTICE_FIXTURES", "0")
    rows = TestClient(main.app).get("/sources").json()
    expected = [row for row in main.fixture("sources") if row["source"] != "solana"]
    assert rows[:-1] == expected
    assert rows[-1]["source"] == "solana" and rows[-1]["status"] == "not_connected"
    assert "capturedAt" not in rows[-1]
