from concurrent.futures import ThreadPoolExecutor

from fastapi.testclient import TestClient
from lattice_contracts.models import LensPayload, MethodInfo, Range, Stat, StudyResult

from app import ledger
from app.main import app


def test_identical_requests_share_one_entry_and_keep_each_archived_key(tmp_path, monkeypatch):
    monkeypatch.setattr(ledger, "LEDGER_DB", tmp_path / "ledger.sqlite3")
    monkeypatch.setattr(ledger, "code_version", lambda: "first")

    def run(data_hash="first-input", hypothesis=None):
        result = StudyResult(study_id="weekend_gap", params={"dataHash": data_hash},
                             range=Range(from_="2026-01-01", to="2026-12-11"),
                             stats=[Stat(name="Slope", value=1, p=.04)], verdict="not_significant",
                             payload=LensPayload(lens="table", title="Result", data={}),
                             method=MethodInfo(model="test", version="1"))
        ledger.record_results("test", [(result, {"asset": "nvdax"})], hypothesis=ledger.sanitize_hypothesis(hypothesis))
        return result

    original = run(hypothesis="Original claim < 0")
    key = original.params["reproducibilityKey"]
    with ThreadPoolExecutor(max_workers=4) as executor:
        reloads = list(executor.map(lambda _: run(), range(4)))
    assert {result.params["reproducibilityKey"] for result in reloads} == {key}
    monkeypatch.setattr(ledger, "code_version", lambda: "second")
    evolved = run(hypothesis="Revised claim > 0")
    assert evolved.params["reproducibilityKey"] != key
    entries = ledger.list_runs("test", limit=100, before=None)
    assert entries["testCount"] == 1
    row, = entries["runs"]
    assert row["workspaceQ"] == .04 and row["rerunCount"] == 5
    assert row["originalHypothesis"] == "Original claim &lt; 0"
    assert row["hypothesis"] == "Revised claim &gt; 0"

    def evaluate(request, *, evaluator):
        assert request == {"studyId": "weekend_gap", "params": {"asset": "nvdax"},
                           "range": {"from": "2026-01-01", "to": "2026-12-11"}}
        return original.model_copy(deep=True)

    monkeypatch.setattr("app.main._evaluate_study_item", evaluate)
    replay = TestClient(app).post("/studies/rerun", json={"reproducibilityKey": key})
    assert replay.status_code == 200, replay.text
    comparison = replay.json()["rerunComparison"]
    assert comparison["dataHashMatches"] and not comparison["codeVersionMatches"]
    assert comparison["savedCodeVersion"] == "first" and comparison["recomputedCodeVersion"] == "second"
    assert all(item["matches"] for item in comparison["outputs"])
    assert ledger._archived_run(key)[0] == original
    run("different-input")
    entries = ledger.list_runs("test", limit=100, before=None)
    assert entries["testCount"] == 2 and len(entries["runs"]) == 2
    assert entries["runs"][-1]["id"] == row["id"] and entries["runs"][-1]["rerunCount"] == 6
    assert entries["runs"][-1]["hypothesis"] == row["hypothesis"]
    assert ledger.count_variants("test", "weekend_gap") == 1
