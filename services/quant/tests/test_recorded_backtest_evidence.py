import json

import pytest
from fastapi.testclient import TestClient
from lattice_data.recorded_fixtures import make_recorded_coingecko_adapter, make_recorded_fred_adapter

from app import actions, ledger
from app.main import app
from app.provider import DataProvider
from app.studies import get_study_evaluator


def test_recorded_nvdax_verdict_break_evidence_and_replay(tmp_path, monkeypatch):
    provider = DataProvider([make_recorded_coingecko_adapter(), make_recorded_fred_adapter()], fixture_mode=True)
    monkeypatch.setattr("app.main.get_provider", lambda: provider)
    monkeypatch.setattr("app.hypotheses.get_provider", lambda: provider)
    monkeypatch.setattr(ledger, "LEDGER_DB", tmp_path / "ledger.sqlite3")
    monkeypatch.setattr(actions, "RESULT_DB", tmp_path / "results.sqlite3")
    get_study_evaluator().clear_cache()
    client = TestClient(app)

    def post(path, request):
        response = client.post(path, json=request)
        assert response.status_code == 200, response.text
        return response.json()

    demo = client.get("/demo/studies").json()
    gap = post("/studies/run", demo["weekendGap"])["payload"]["data"]
    assert gap["detectedBreak"] == {"date": "2026-09-14T14:00:00Z", "p": .005}
    note = gap["evidenceNote"]
    assert note["sampleSize"] == 75 and note["unit"] == "beta"
    assert note["minimumDetectableEffect"] == pytest.approx(.27669768)
    assert note["additionalObservations"] == 67
    assert note["closestCheck"]["value"] == pytest.approx(.84141673)
    model = post("/studies/run", demo["weekendModel"])
    assert json.loads(model["params"]["evidenceNote"])["sampleSize"] == 75
    spec = post("/hypothesis/parse", {"claim": "Weekend trading in NVDAx predicts Monday's open"})
    spec["sample"].update(demo["weekendGap"]["range"])
    hypothesis = post("/hypothesis/run", spec)
    assert hypothesis["evidenceNote"]["minimumDetectableEffect"] == pytest.approx(note["minimumDetectableEffect"])
    assert client.get(f"/hypothesis/{hypothesis['id']}").json()["evidenceNote"] == hypothesis["evidenceNote"]

    original = post("/studies/run", {"studyId": "signal_backtest", "workspaceId": "weekend-verdict",
                    "range": demo["weekendGap"]["range"], "params": {"y": "nvdax_monday_gap",
                    "pool": "49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6"}})
    data = original["payload"]["data"]
    assert data["sampleSize"] == 75 and original["verdict"] == "not_significant"
    assert data["variantCount"] == 1 and data["deflationApplied"] is False
    assert data["deflationNote"] == "1 variant tested, no deflation applied"
    assert data["deflatedSharpe"] == pytest.approx(.484225)
    assert data["evidenceNote"]["minimumDetectableEffect"] == pytest.approx(2.31943643)
    split = data["breakSplit"]
    assert split["date"] == "2026-09-14T14:00:00+00:00" and split["sufficient"] is False
    assert split["before"] == {"observations": 54, "trades": 51}
    assert split["after"] == {"observations": 13, "trades": 7}
    assert split["text"] == "The split is too small to judge."

    key = original["params"]["reproducibilityKey"]
    before = client.get("/ledger?workspaceId=weekend-verdict").json()
    assert before["runs"][0]["rerunCount"] == 0
    for _ in range(2):
        replay = post("/studies/rerun", {"reproducibilityKey": key})
        assert replay == original
    after = client.get("/ledger?workspaceId=weekend-verdict").json()
    before["runs"][0]["rerunCount"] = 2
    assert after == before
    assert ledger.count_variants("weekend-verdict", "signal_backtest") == 1
