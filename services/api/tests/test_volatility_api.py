from fastapi.testclient import TestClient

from app.main import app


def test_volatility_reads_recorded_close_and_pool_candles(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    client = TestClient(app)
    body = {"studyId": "realized_volatility", "workspaceId": "volatility",
            "range": {"from": "2025-06-01", "to": "2026-12-11"}}
    plain = client.post("/studies/run", json=body)
    assert plain.status_code == 200, plain.text
    assert [row["estimator"] for row in plain.json()["payload"]["data"]["estimates"]] == ["close_to_close"]
    pool = client.post("/studies/run", json={**body, "params": {"pool": "49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6"}})
    assert pool.status_code == 200, pool.text
    assert len(pool.json()["payload"]["data"]["estimates"]) == 4
    assert pool.json()["provenance"][0]["sample"] and "/ohlcv/day" in pool.json()["provenance"][0]["endpoint"]
    default_pool = client.post("/studies/run", json={**body, "params": {"asset": "nvdax"}})
    assert default_pool.status_code == 200, default_pool.text
    assert default_pool.json()["payload"] == pool.json()["payload"]
    assert default_pool.json()["params"]["pool"] == pool.json()["params"]["pool"]
    fallback = client.post("/studies/run", json={**body, "params": {"asset": "tslax"}})
    assert fallback.status_code == 200, fallback.text
    assert [row["estimator"] for row in fallback.json()["payload"]["data"]["estimates"]] == ["close_to_close"]
    forecast = client.post("/studies/run", json={**body, "studyId": "garch", "params": {"model": "gjr"}})
    assert forecast.status_code == 200, forecast.text
    assert len(forecast.json()["payload"]["data"]["forecast"]) == 5
    assert client.get("/ledger", params={"workspaceId": "volatility"}).json()["runs"] == []
