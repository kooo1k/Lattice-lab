from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from lattice_contracts.models import StudyResult
from statsmodels.stats.multitest import multipletests
import pandas as pd

from app import ledger
from app.main import app
from lattice_quant.registry import ModelContext


def test_visitors_have_independent_correction_families(monkeypatch):
    path = Path(__file__).resolve().parents[3] / "contracts/fixtures/study_weekend_gap.json"
    sample = StudyResult.model_validate_json(path.read_bytes())
    monkeypatch.setattr("app.main._evaluate_study_item", lambda _: sample.model_copy(deep=True))
    client = TestClient(app)
    first = "weekend.11111111-1111-1111-1111-111111111111"
    second = "weekend.22222222-2222-2222-2222-222222222222"
    runs = {"items": [
        {"workspaceId": workspace, "studyId": "weekend_gap", "params": {"variant": variant}, "record": True}
        for workspace, variant in [(first, 1), (first, 2), (second, 1), ("weekend", 1)]
    ]}
    reply = client.post("/studies/run-batch", json=runs)
    assert reply.status_code == 200, reply.text
    assert [result["params"]["workspaceTestCount"] for result in reply.json()] == [2, 2, 1, 1]
    for workspace, count in [(first, 2), (second, 1), ("weekend", 1), ("unassigned", 0)]:
        listing = client.get("/ledger", params={"workspaceId": workspace}).json()
        assert listing["correctionTestCount"] == len(listing["runs"]) == count


@pytest.mark.parametrize("name", ["weekend.bad", "Weekend." + "a" * 36, "weekend/" + "a" * 36, ""])
def test_invalid_workspace_ids_are_structured_refusals(name):
    client = TestClient(app)
    replies = [
        client.get("/ledger", params={"workspaceId": name}),
        client.get("/onchain/screen", params={"workspaceId": name}),
        client.post("/studies/run", json={"workspaceId": name}),
        client.post("/studies/run-batch", json={"items": [{"workspaceId": name}]}),
        client.post("/studies/rerun", json={"workspaceId": name, "reproducibilityKey": "a" * 64}),
    ]
    assert all(r.status_code == 200 and r.json()["refusal"]["code"] == "invalid_workspace" for r in replies)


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
    items = [{"studyId": "weekend_gap", "params": {"p": p}, "record": True} for p in (0.01, 0.04, None)]
    preview = client.post("/studies/run", json={**items[0], "record": False, "workspaceId": "research"})
    assert preview.status_code == 200 and "workspaceQ" not in preview.json()["params"]
    key = preview.json()["params"]["reproducibilityKey"]
    assert client.post("/studies/rerun", json={"reproducibilityKey": key}).json() == preview.json()
    assert client.get(f"/studies/code/{key}").status_code == 200
    assert client.get("/ledger", params={"workspaceId": "research"}).json()["testCount"] == 0
    response = client.post("/studies/run-batch", json={"workspaceId": "research", "items": [
        *items, {"studyId": "weekend_gap", "params": {"p": 0.002}},
    ]})
    assert response.status_code == 200, response.text
    first, second, no_test, browse = response.json()
    assert "workspaceQ" not in browse["params"]
    expected = multipletests([0.01, 0.04], method="fdr_bh")[1]
    assert [item["params"]["workspaceQ"] for item in (first, second)] == pytest.approx(expected)
    assert all(item["params"]["workspaceTestCount"] == 2 for item in (first, second, no_test))
    assert first["stats"][0]["q"] == 0.15 and no_test["params"]["workspaceQ"] == "unavailable"
    assert client.post("/studies/run", json={**items[0], "workspaceId": "research"}).json() == first
    client.post("/studies/run", json={**items[0], "workspaceId": "other"}).raise_for_status()
    rows = client.get("/ledger", params={"workspaceId": "research"}).json()
    assert len(rows["runs"]) == 3 and rows["testCount"] == 2
    repeated = rows["runs"][-1]
    assert repeated["rerunCount"] == 1
    assert repeated["p"] == 0.01 and repeated["q"] == 0.15
    assert repeated["workspaceQ"] == pytest.approx(expected[0])
    assert repeated["codeVersion"] == ledger.code_version()
    assert repeated["dataHash"] == first["params"]["dataHash"]
    assert repeated["timestamp"] and repeated["verdict"] == first["verdict"]
    assert {row["question"] for row in rows["runs"]} == {first["params"]["question"]}
    assert ledger.count_variants("research", "weekend_gap") == 3
    assert client.get("/ledger", params={"workspaceId": "other"}).json()["testCount"] == 1


def test_rerun_returns_the_archived_numbers_even_after_the_input_changes(monkeypatch):
    path = Path(__file__).resolve().parents[3] / "contracts/fixtures/study_weekend_gap.json"
    sample = StudyResult.model_validate_json(path.read_bytes())
    value = 1.0

    def evaluate(body):
        result = sample.model_copy(deep=True)
        ctx = ModelContext({"observed": pd.Series([value], index=pd.DatetimeIndex(["2026-10-05"], tz="UTC"))},
                           body["params"], result.range.from_, result.range.to)
        result.params["dataHash"] = ledger.input_hash(ctx)
        result.stats[0].value = value
        return result

    monkeypatch.setattr("app.main._evaluate_study_item", evaluate)
    client = TestClient(app)
    request = {"studyId": "weekend_gap", "params": {"asset": "nvdax"}, "record": True}
    original = client.post("/studies/run", json=request).json()
    key = original["params"]["reproducibilityKey"]
    assert client.post("/studies/run", json=request).json()["params"]["reproducibilityKey"] == key
    value = 2.0
    changed = client.post("/studies/run", json=request).json()
    assert changed["params"]["dataHash"] != original["params"]["dataHash"]
    assert changed["params"]["reproducibilityKey"] != key
    assert changed["stats"][0]["value"] != original["stats"][0]["value"]

    def refuse_upstream():
        pytest.fail("Replay must not evaluate or fetch data")

    monkeypatch.setattr("app.main.get_provider", refuse_upstream)
    replay = client.post("/studies/rerun", json={"reproducibilityKey": key})
    assert replay.status_code == 200 and replay.json() == original
    assert client.post("/studies/rerun", json={"reproducibilityKey": "0" * 64}).status_code == 404
    assert key in {row["reproducibilityKey"] for row in client.get("/ledger").json()["runs"]}
