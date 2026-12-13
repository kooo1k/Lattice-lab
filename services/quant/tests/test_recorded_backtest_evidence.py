import json

import pytest
from fastapi.testclient import TestClient
from lattice_data.recorded_fixtures import (
    RECORDED_AS_OF, make_recorded_coingecko_adapter, make_recorded_fred_adapter, make_recorded_solana_transport,
)
from lattice_data.solana_fees import SolanaRpcClient
from scipy.stats import norm

from app import actions, ledger
from app.main import app
from app.provider import DataProvider
from app.studies import get_study_evaluator
from lattice_quant.evidence import DIRECTION_MISMATCH


def test_recorded_nvdax_verdict_break_evidence_and_replay(tmp_path, monkeypatch):
    rpc = SolanaRpcClient(rpc_url="https://recorded-fixture.invalid", transport=make_recorded_solana_transport(),
                          now_fn=lambda: RECORDED_AS_OF)
    provider = DataProvider([make_recorded_coingecko_adapter(), make_recorded_fred_adapter()], fixture_mode=True,
                            solana_rpc=rpc)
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
    weekend = post("/studies/run", demo["weekendGap"])
    gap = weekend["payload"]["data"]
    assert gap["detectedBreak"] == {"date": "2026-09-14T14:00:00Z", "p": .005}
    note = gap["evidenceNote"]
    forecast = weekend["stats"][1]
    assert note["sampleSize"] == 67 and note["unit"] == "squared percentage points"
    assert note["observedEffect"] == forecast["value"] < 0
    assert note["minimumDetectableEffect"] == pytest.approx(
        forecast["value"] / norm.isf(forecast["p"]) * (norm.isf(.05) + norm.ppf(.8)))
    assert note["betaMinimumDetectableEffect"] == pytest.approx(.27669768)
    assert note["additionalObservations"] is None and note["directionMismatch"] is True
    assert note["text"] == DIRECTION_MISMATCH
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
    assert data["sampleSize"] == 75 and original["verdict"] == "significant" and data["direction"] == "negative"
    assert data["variantCount"] == 1 and data["deflationApplied"] is False
    assert data["deflationNote"] == "1 variant tested, no deflation applied"
    assert data["fixedCostBps"] is None and data["feeBps"] == 10 and data["impactAllowanceSource"] == "measured"
    assert data["impactMeasurementAsOf"] == "2026-12-11T14:31:00+00:00"
    assert "applied to the whole history because no earlier calibration exists" in data["costBasis"]
    assert data["trades"][0]["entryImpactBps"] == pytest.approx(83.2763694)
    assert data["totalReturnPct"] == pytest.approx(-50.359819873782975)
    assert data["totalReturnCi"] == pytest.approx([-58.991283, -40.619659])
    assert data["deflatedSharpe"] == pytest.approx(6.23141366e-9)
    assert any(source["source"] == "solana" for source in original["provenance"])
    assert data["evidenceNote"]["additionalObservations"] is None
    assert data["evidenceNote"]["directionMismatch"] is True
    assert data["evidenceNote"]["text"] == DIRECTION_MISMATCH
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

    short = post("/studies/run", {"studyId": "signal_backtest", "workspaceId": "short-weekend-verdict",
                 "range": {"from": "2026-09-02", "to": "2026-12-11"}, "params": {
                     "y": "nvdax_monday_gap", "pool": "49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6"}})
    short_data = short["payload"]["data"]
    assert short_data["sampleSize"] == 14 and short_data["heldOut"] == 6
    assert short_data["impactAllowanceSource"] == "measured"
    assert short_data["sensitivity"][0]["totalReturnCi"][0] > 0
    assert short["verdict"] == "conditional"
    assert short_data["finding"] == "too few held-out periods for a firm verdict (n = 6)"

    # SPYx's recorded prices are available. Its pool has no recorded fee or impact calibration here.
    spy = post("/studies/run", {"studyId": "signal_backtest", "workspaceId": "spy-weekend-verdict",
               "range": demo["weekendGap"]["range"], "params": {"y": "spyx_monday_gap",
                   "pool": "9sRL56L93yiyCJbn3a8WCDQ4dYZxiyzUPoh7uYZbwhQN", "feeBps": 10, "fallbackImpactBps": 10}})
    spy_data = spy["payload"]["data"]
    assert spy_data["sampleSize"] == 75 and spy_data["heldOut"] == 67
    assert spy_data["costBasis"] == "fixed scenario: fee 10 bp + assumed impact allowance 10 bp"
    assert spy_data["impactAllowanceSource"] == "assumed"
    assert spy_data["sensitivity"][0]["totalReturnCi"] == pytest.approx([-.45969395, 5.1007219])
    assert spy_data["totalReturnCi"] == pytest.approx([-22.27623249, -18.01494238])
    assert spy["verdict"] == "significant" and spy_data["direction"] == "negative"
    assert spy_data["finding"] == "no edge before costs; the loss comes mainly from trading costs"
