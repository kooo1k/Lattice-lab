import math

import pytest
from fastapi.testclient import TestClient

from app.main import app


def test_formula_series_from_observed_market_data(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    client = TestClient(app)
    response = client.post("/studies/run", json={
        "studyId": "formula_series", "params": {
            "expression": "btc_ret - 0.5 * lag(sol_ret, 1)", "name": "BTC less lagged SOL",
        },
        "range": {"from": "2026-11-01", "to": "2026-12-11"},
    })
    assert response.status_code == 200, response.text
    result = response.json()
    raw = client.get("/series", params={"ids": "btc,sol", "from": "2026-10-26", "to": "2026-12-11"}).json()
    histories = {item["instrumentId"]: dict(item["points"]) for item in raw}
    dates = sorted(set(histories["btc"]) & set(histories["sol"]))
    assert len(result["provenance"]) == 2
    assert result["params"]["unit"] == "%"
    assert result["payload"]["title"] == "BTC less lagged SOL"
    points = {stamp.replace("+00:00", "Z"): value for stamp, value in result["payload"]["lines"][0]["points"]}
    i = dates.index("2026-11-05T00:00:00Z")
    btc, sol = histories["btc"], histories["sol"]
    expected = 100 * math.log(btc[dates[i]] / btc[dates[i - 1]]) - 50 * math.log(sol[dates[i - 1]] / sol[dates[i - 2]])
    assert points[dates[i]] == pytest.approx(expected)
    assert client.get("/ledger").json()["testCount"] == 0


def test_model_regressor_uses_the_validated_formula_values(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    client = TestClient(app)
    bounds = {"from": "2026-08-01", "to": "2026-12-11"}
    expression = "eth_ret - 0.5 * lag(sol_ret, 1)"
    preview = client.post("/studies/run", json={"studyId": "formula_series", "range": bounds,
                                               "params": {"expression": expression}}).json()
    points = dict(preview["payload"]["lines"][0]["points"])
    request = {"studyId": "model_fit", "range": bounds,
               "params": {"y": "btc", "terms": [{"id": "spread", "label": "ETH less lagged SOL", "formula": expression}]}}
    response = client.post("/studies/run", json=request)
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["payload"]["spec"]["terms"][0]["label"] == "ETH less lagged SOL (%)"
    for point in result["payload"]["series"]:
        assert point["x"]["spread"] == pytest.approx(points[point["date"]])
    assert len(result["provenance"]) == 3
    request["params"]["terms"][0]["formula"] = "btc_ret - sol_ret"
    refusal = client.post("/studies/run", json=request)
    assert refusal.status_code == 400
    assert "cannot use the outcome" in refusal.json()["error"]["message"]
