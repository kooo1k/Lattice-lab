import httpx
from fastapi.testclient import TestClient
from lattice_data.adapters.coingecko import CoinGeckoAdapter
from lattice_data.coingecko_client import CoinGeckoClient
from lattice_data.recorded_fixtures import (
    RECORDED_AS_OF, make_recorded_coingecko_adapter, make_recorded_coingecko_transport,
)
from lattice_data.wallets import RECORDED_FIXTURE_WALLET

from app import main, provider

STRESS = {
    "studyId": "portfolio_stress", "params": {"wallet": RECORDED_FIXTURE_WALLET},
    "range": {"from": "2025-12-12", "to": "2026-12-11"},
}


def snapshot_client(monkeypatch):
    replay = provider.DataProvider([make_recorded_coingecko_adapter()], fixture_mode=False,
                                   snapshot_at=RECORDED_AS_OF)
    monkeypatch.setattr(main, "get_provider", lambda: replay)
    monkeypatch.setattr(provider, "load_dotenv", lambda: None)
    monkeypatch.setenv("LATTICE_SNAPSHOT", "1")
    return TestClient(main.app), replay


def test_wallet_snapshot_refuses_without_coin_gecko_key(monkeypatch):
    client, _ = snapshot_client(monkeypatch)
    monkeypatch.delenv("COINGECKO_API_KEY", raising=False)
    paths = [client.get(f"/portfolio/{RECORDED_FIXTURE_WALLET}"), client.post("/studies/run", json=STRESS)]
    for reply in paths:
        assert reply.status_code == 503
        assert reply.json()["error"]["code"] == "wallet_live_unavailable"
    series = client.get("/series", params={"ids": "btc"})
    assert series.status_code == 200
    assert series.headers["X-Lattice-Data-Mode"] == "snapshot"


def test_wallet_snapshot_uses_live_adapter_and_shares_wallet_cache(monkeypatch):
    client, replay = snapshot_client(monkeypatch)
    monkeypatch.setenv("COINGECKO_API_KEY", "local-mock-key")
    calls = []
    tape = make_recorded_coingecko_transport()

    def upstream(request):
        calls.append(request.url.path)
        assert "x-cg-pro-api-key" in request.headers
        return tape.handle_request(request)

    class LiveAdapter(CoinGeckoAdapter):
        def __init__(self):
            def clock():
                return RECORDED_AS_OF

            super().__init__(CoinGeckoClient(transport=httpx.MockTransport(upstream), now_fn=clock), now_fn=clock)

    monkeypatch.setattr(provider, "CoinGeckoAdapter", LiveAdapter)
    first = client.get(f"/portfolio/{RECORDED_FIXTURE_WALLET}")
    assert first.status_code == 200, first.text
    assert first.headers["X-Lattice-Data-Mode"] == "live"
    assert "X-Lattice-Snapshot-At" not in first.headers
    assert all(not row["sample"] for row in first.json()["provenance"])
    assert client.get(f"/portfolio/{RECORDED_FIXTURE_WALLET}").json() == first.json()
    stress = client.post("/studies/run", json=STRESS)
    assert stress.status_code == 200, stress.text
    assert stress.headers["X-Lattice-Data-Mode"] == "live"
    assert stress.json()["params"]["dataMode"] == "live"
    assert stress.json()["payload"]["data"]["portfolioValueUsd"] == first.json()["totalUsd"]
    batch = client.post("/studies/run-batch", json={"items": [STRESS]})
    assert batch.status_code == 200 and batch.headers["X-Lattice-Data-Mode"] == "live"
    assert sum(path.endswith("/balances") for path in calls) == 1
    assert any("/market_chart" in path for path in calls)
    before = list(calls)
    # Ordinary series still come from the snapshot. Undo the adapter-class override for its recorded client.
    monkeypatch.setattr(provider, "CoinGeckoAdapter", CoinGeckoAdapter)
    series = client.get("/series", params={"ids": "btc"})
    assert series.status_code == 200 and series.headers["X-Lattice-Data-Mode"] == "snapshot"
    assert calls == before
    assert replay.wallet_provider().snapshot_at is None


def test_wallet_get_shares_existing_study_rate_limit(monkeypatch):
    client, _ = snapshot_client(monkeypatch)
    monkeypatch.delenv("COINGECKO_API_KEY", raising=False)
    monkeypatch.setenv("LATTICE_RATE_LIMIT_ENABLED", "1")
    monkeypatch.setenv("LATTICE_RATE_LIMIT_STUDIES", "1")
    assert client.get(f"/portfolio/{RECORDED_FIXTURE_WALLET}").status_code == 503
    limited = client.post("/studies/run", json=STRESS)
    assert limited.status_code == 429
    assert int(limited.headers["Retry-After"]) > 0
