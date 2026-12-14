from fastapi.testclient import TestClient
from lattice_data.wallets import RECORDED_FIXTURE_WALLET

from app.main import app


def test_wallet_stress_uses_actual_recorded_holdings(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    client = TestClient(app)
    portfolio = client.get(f"/portfolio/{RECORDED_FIXTURE_WALLET}").json()
    response = client.post("/studies/run", json={
        "studyId": "portfolio_stress", "params": {"wallet": RECORDED_FIXTURE_WALLET},
        "range": {"from": "2025-12-11", "to": "2026-12-11"},
    })
    assert response.status_code == 200, response.text
    result = response.json()
    data = result["payload"]["data"]
    assert data["portfolioValueUsd"] == portfolio["totalUsd"]
    assert 0 < data["pricedCoverage"] <= 1
    assert set(data["holdings"]) <= {holding["instrumentId"] for holding in portfolio["holdings"]}
    assert data["lossDistribution"]["stress"]["n"] > 0
    assert any("wallets" in source["endpoint"] for source in result["provenance"])
    assert client.get("/ledger").json()["testCount"] == 0
