from fastapi.testclient import TestClient
from lattice_data.recorded_fixtures import make_recorded_coingecko_adapter, make_recorded_fred_adapter

from app.main import app
from app.provider import DataProvider
from app.studies import get_study_evaluator


def test_signal_backtest_uses_workspace_trial_count(monkeypatch):
    provider = DataProvider([make_recorded_coingecko_adapter(), make_recorded_fred_adapter()], fixture_mode=True)
    monkeypatch.setattr("app.main.get_provider", lambda: provider)
    get_study_evaluator().clear_cache()
    client = TestClient(app)
    pool = "49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6"
    cost = {"pool": pool, "kind": "constant_product", "fee": .001, "reserveUsd": 100_000,
            "asOf": "2025-12-11T00:00:00Z"}
    request = {"studyId": "signal_backtest", "workspaceId": "macro", "record": True, "params": {
        "x": "us10y_real", "y": "btc", "pool": pool, "historicalCost": cost},
        "range": {"from": "2025-12-12", "to": "2026-12-11"}}

    def run(item):
        response = client.post("/studies/run", json=item)
        assert response.status_code == 200, response.text
        return response.json()["payload"]["data"]

    first = run(request)
    assert first["variantCount"] == run(request)["variantCount"] == 1
    variant = {**request, "params": {**request["params"], "positionFraction": 0.5}}
    second = run(variant)
    assert second["variantCount"] == 2
    recalculated = run(request)
    assert recalculated["variantCount"] == 2 and recalculated["deflatedSharpe"] < first["deflatedSharpe"]
    assert recalculated["equity"] == first["equity"]
    assert sorted(row["rerunCount"] for row in client.get("/ledger?workspaceId=macro").json()["runs"]) == [0, 2]
    future = {**request, "params": {**request["params"], "historicalCost": {**cost, "asOf": "2026-12-11T00:00:00Z"}}}
    rejected = client.post("/studies/run", json=future)
    assert rejected.status_code == 400 and "Look-ahead" in rejected.json()["error"]["message"]


def test_weekend_backtest_enters_after_preopen_signal(monkeypatch):
    provider = DataProvider([make_recorded_coingecko_adapter()], fixture_mode=True)
    monkeypatch.setattr("app.main.get_provider", lambda: provider)
    get_study_evaluator().clear_cache()
    pool = "49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6"
    response = TestClient(app).post("/studies/run", json={"studyId": "signal_backtest",
        "range": {"from": "2026-09-02", "to": "2026-12-11"}, "params": {
            "y": "nvdax_monday_gap", "pool": pool, "historicalCost": {"pool": pool,
                "kind": "constant_product", "fee": .001, "reserveUsd": 100_000, "asOf": "2026-08-01T00:00:00Z",
                "base": "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh"}}})
    assert response.status_code == 200, response.text
    result = response.json()
    assert (result["verdict"], result["payload"]["data"]["finding"]) == (
        "conditional", "too few held-out periods for a firm verdict (n = 6)")
    data = result["payload"]["data"]
    assert data["heldOut"] == 6
    assert all(trade["signalAt"] < trade["entry"] < trade["exit"] for trade in data["trades"])
