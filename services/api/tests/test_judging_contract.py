from pathlib import Path

import numpy as np
import pandas as pd
from fastapi.testclient import TestClient
from lattice_contracts.models import StudyResult
from lattice_quant.registry import ModelContext

from app import ledger
from app.main import app


def test_workspaces_and_counts_are_isolated_even_in_a_mixed_batch(monkeypatch):
    path = Path(__file__).resolve().parents[3] / "contracts/fixtures/study_weekend_gap.json"
    sample = StudyResult.model_validate_json(path.read_text(encoding="utf-8"))

    def evaluate(item):
        result = sample.model_copy(deep=True)
        result.params["dataHash"] = ledger.digest(item["params"])
        result.stats[0].p = .005
        return result

    monkeypatch.setattr("app.main._evaluate_study_item", evaluate)
    client = TestClient(app)
    body = {"studyId": "rolling_beta", "record": True}
    reply = client.post("/studies/run-batch", json={"workspaceId": "weekend", "items": [
        {**body, "params": {"y": "nvdax"}},
        {**body, "workspaceId": "macro", "params": {"y": "btc"}},
        {**body, "workspaceId": "regime", "params": {"y": "sol"}},
    ]})
    assert reply.status_code == 200
    assert [item["params"]["workspaceId"] for item in reply.json()] == ["weekend", "macro", "regime"]
    orphan = client.post("/studies/run", json={**body, "params": {"y": "us10y_real"}}).json()
    assert orphan["params"]["workspaceId"] == "unassigned"
    assert orphan["params"]["workspaceQ"] == "unavailable"
    assert orphan["params"]["workspaceTestCount"] == 0
    for workspace in ("weekend", "macro", "regime", "unassigned"):
        result = client.get("/ledger", params={"workspaceId": workspace}).json()
        assert len(result["runs"]) == 1
        assert result["distinctTestCount"] == result["survivorCount"] == int(workspace != "unassigned")


def test_model_regime_refusal_counts_and_exposure(monkeypatch):
    from app.studies import get_study_evaluator

    dates = pd.date_range("2026-01-01", periods=40, tz="UTC")
    x = np.linspace(-2, 2, len(dates))
    inputs = {"y": pd.Series(x + np.sin(x * 7), index=dates), "x": pd.Series(x, index=dates),
              "regime": pd.Series(["calm"] * 23 + ["normal"] * 10 + ["stressed"] * 7, index=dates)}

    def context(provider, params, start, end, range_from, range_to):
        return ModelContext(inputs, params, range_from, range_to)

    monkeypatch.setattr("app.studies.build_model_context", context)
    get_study_evaluator().clear_cache()
    request = {"studyId": "model_fit", "range": {"from": "2026-01-01", "to": "2026-02-28"}}
    params = {"y": "y", "terms": ["x"], "notionalUsd": 1000, "accountSizeUsd": 10_000}
    client = TestClient(app)
    refused = client.post("/studies/run", json={**request, "params": {**params, "regime": "stressed"}})
    assert refused.status_code == 200, refused.text
    counts = {"calm": 23, "normal": 10, "stressed": 7}
    assert refused.json()["refusal"] == {"reason": "Model fit needs at least 12 selected observations",
                                        "observationCount": 7, "minimumRequired": 12, "regime": "stressed",
                                        "regimeCounts": counts}
    fitted = client.post("/studies/run", json={**request, "params": {**params, "regime": "calm"}})
    assert fitted.status_code == 200, fitted.text
    assert fitted.json()["payload"]["regimeCounts"] == counts
    assert fitted.json()["payload"]["exposure"]["label"] == "$1,000 per trade, 10% of a $10,000 account"


def test_weekend_methods_are_utf8_on_the_http_wire(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    client = TestClient(app)
    response = client.post("/studies/run", json={"studyId": "weekend_gap", "params": {"asset": "nvdax"},
                           "range": {"from": "2025-06-01", "to": "2026-12-11"}})
    assert response.status_code == 200, response.text
    decoded = response.content.decode("utf-8", errors="strict")
    assert "Bai–Perron" in decoded and "Newey–West" in decoded
    assert "BaiÃ" not in decoded and "NeweyÃ" not in decoded


def test_solana_rpc_source_shows_pool_fee_calls(monkeypatch):
    from app.provider import build_default_provider

    provider = build_default_provider(fixture_mode=True)
    monkeypatch.setattr("app.main.get_provider", lambda: provider)
    client = TestClient(app)
    response = client.post("/studies/run", json={"studyId": "execution_cost",
                           "params": {"pool": "49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6"},
                           "range": {"from": "2026-11-11", "to": "2026-12-11"}})
    assert response.status_code == 200, response.text
    source = next(row for row in client.get("/sources").json() if row["source"] == "solana")
    assert source["lastSuccess"] is not None
    assert source["calls"][0]["endpoint"] == "solana:getAccountInfo"
    assert source["calls"][0]["count"] >= 1
    assert source["calls"] == [row for row in client.get("/sources/calls").json() if row["source"] == "solana"]
