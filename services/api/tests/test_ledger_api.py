from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from lattice_contracts.models import StudyResult
from statsmodels.stats.multitest import multipletests

from app import ledger
from app.main import app


def test_ledger_logs_repeat_requests_but_corrects_distinct_primary_tests(monkeypatch):
    path = Path(__file__).resolve().parents[3] / "contracts/fixtures/study_weekend_gap.json"
    sample = StudyResult.model_validate_json(path.read_bytes())

    def evaluate(body):
        result = sample.model_copy(deep=True)
        result.params["dataHash"] = ledger.digest("fixed input")
        result.stats = result.stats[:1]
        result.stats[0].p = body["params"]["p"]
        result.stats[0].q = 0.15
        return result

    monkeypatch.setattr("app.main._evaluate_study_item", evaluate)
    client = TestClient(app)
    items = [{"studyId": "weekend_gap", "params": {"p": p}} for p in (0.01, 0.04, None)]
    response = client.post("/studies/run-batch", json={"workspaceId": "research", "items": items})
    assert response.status_code == 200, response.text
    first, second, no_test = response.json()
    expected = multipletests([0.01, 0.04], method="fdr_bh")[1]
    assert [item["params"]["workspaceQ"] for item in (first, second)] == pytest.approx(expected)
    assert all(item["params"]["workspaceTestCount"] == 2 for item in (first, second, no_test))
    assert first["stats"][0]["q"] == 0.15 and no_test["params"]["workspaceQ"] == "unavailable"
    assert client.post("/studies/run", json={**items[0], "workspaceId": "research"}).json() == first
    client.post("/studies/run", json={**items[0], "workspaceId": "other"}).raise_for_status()
    rows = client.get("/ledger", params={"workspaceId": "research"}).json()
    assert len(rows["runs"]) == 4 and rows["testCount"] == 2
    assert rows["runs"][0]["p"] == 0.01 and rows["runs"][0]["q"] == 0.15
    assert rows["runs"][0]["workspaceQ"] == pytest.approx(expected[0])
    assert rows["runs"][0]["codeVersion"] == ledger.code_version()
    assert rows["runs"][0]["dataHash"] == first["params"]["dataHash"]
    assert rows["runs"][0]["timestamp"] and rows["runs"][0]["verdict"] == first["verdict"]
    assert ledger.count_variants("research", "weekend_gap") == 3
    assert client.get("/ledger", params={"workspaceId": "other"}).json()["testCount"] == 1
