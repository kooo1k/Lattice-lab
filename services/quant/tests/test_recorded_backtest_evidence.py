import json

import numpy as np
import pytest
import statsmodels.api as sm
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
    assert gap["detectedBreak"]["date"] == "2026-09-14T14:00:00Z"
    assert [(test["sample"], test["p"], test["usedForVerdict"]) for test in gap["breakTests"]] == [
        ("selected_sample", .005, True), ("trailing_52_weeks", .04, False)]
    assert all(test["methodName"].startswith("Bai–Perron") for test in gap["breakTests"])
    values = np.array([[point["x"], point["y"]] for point in gap["points"]])
    x = sm.add_constant(values[:, 0])
    y = values[:, 1]
    fits = gap["sensitivityFits"]
    influence = gap["influence"]
    assert influence["flaggedDates"] == ["2026-11-23T15:00:00Z"]
    index = next(i for i, point in enumerate(gap["points"]) if point["date"] in influence["flaggedDates"])
    keep = np.arange(len(y)) != index
    reference = sm.OLS(y, x).fit()
    assert fits[0]["beta"] == pytest.approx(reference.params[1])
    assert fits[1]["beta"] == pytest.approx(sm.OLS(y[keep], x[keep]).fit().params[1])
    assert fits[2]["beta"] == pytest.approx(sm.RLM(y, x, M=sm.robust.norms.HuberT()).fit().params[1])
    assert influence["points"][index]["cooksDistance"] == pytest.approx(reference.get_influence().cooks_distance[0][index])
    assert abs(influence["points"][index]["deltaBeta"]) > influence["betaStandardError"]
    assert gap["sensitivity"]["fullFit"] == fits[0]
    assert gap["sensitivity"]["huberFit"] == fits[2]
    assert gap["sensitivity"]["withoutFlaggedWeekend"]["excludedWeekend"] == influence["points"][index]
    assert influence["flaggedWeekends"] == [influence["points"][index]]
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
    spec = {"claim": "Weekend trading in NVDAx predicts Monday's open", "direction": "any",
            "cause": {"instrumentId": "nvdax", "transform": "weekend_return"},
            "effect": {"instrumentId": "nvdax", "transform": "monday_gap"},
            "sample": {**demo["weekendGap"]["range"], "freq": "1w"}}
    hypothesis = post("/hypothesis/run", spec)
    assert hypothesis["evidenceNote"]["minimumDetectableEffect"] == pytest.approx(note["minimumDetectableEffect"])
    assert client.get(f"/hypothesis/{hypothesis['id']}").json()["evidenceNote"] == hypothesis["evidenceNote"]

    original = post("/studies/run", {"studyId": "signal_backtest", "workspaceId": "weekend-verdict", "record": True,
                    "range": demo["weekendGap"]["range"], "params": {"y": "nvdax_monday_gap",
                    "pool": "49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6"}})
    data = original["payload"]["data"]
    assert data["sampleSize"] == 75 and original["verdict"] == "not_significant"
    assert data["variantCount"] == 1 and data["deflationApplied"] is False
    assert data["deflationNote"] == "1 variant tested, no deflation applied"
    assert data["fixedCostBps"] is None and data["feeBps"] == 10 and data["impactAllowanceSource"] == "measured"
    assert data["impactMeasurementAsOf"] == "2026-12-11T14:31:00+00:00"
    assert "applied to the whole history because no earlier calibration exists" in data["costBasis"]
    assert data["costRange"]["referenceNotionalUsd"] == 1000
    assert data["equity"][0]["equity"] == 10_000
    assert data["exposure"] == {"tradeSizeUsd": 1000, "accountSizeUsd": 10_000, "accountSharePct": 10,
                              "label": "$1,000 per trade, 10% of a $10,000 account"}
    traded = sum(trade["notionalUsd"] for trade in data["trades"])
    pnl = sum(trade["pnlUsd"] for trade in data["trades"])
    assert data["entryNotionalTradedUsd"] == pytest.approx(traded)
    assert data["pnlPerDollarTraded"] == pytest.approx(pnl / traded)
    assert data["costRange"]["upper"]["pnlPerDollarTraded"] == data["pnlPerDollarTraded"]
    assert all(level["exposure"] == data["exposure"] for level in data["sensitivity"])
    assert data["costDriven"] is False
    assert data["costRange"]["legsAboveRecordedSize"] == 0
    assert data["totalReturnPct"] == pytest.approx(-.758839388)
    assert data["totalReturnCi"] == pytest.approx([-2.56525935, .86211422])
    assert data["deflatedSharpe"] == pytest.approx(.212137889)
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
        comparison = replay.pop("rerunComparison")
        assert comparison["dataHashMatches"] and comparison["codeVersionMatches"]
        assert all(item["matches"] for item in comparison["outputs"])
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

    for asset, pool, lower, upper, expected in (
        ("tslax", "8aDaBQkTrS6HVMjyc6EZebgdiaXhLYGriDWKWWp1NpFF", -.25396224, -1.60500276, "not_significant"),
        ("aaplx", "CKwJZwm7oj3nu4653N1EpDrqXbXAYXoPFiPeEnLouF8y", -.63915, -.83065062, "significant"),
        ("spyx", "6truu3rZuiB9rKQg4VYC3Dt3QwV7DgwGqXrYUcrvnDDE", -.44186720, -1.45426459, "significant"),
    ):
        other = post("/studies/run", {"studyId": "signal_backtest", "workspaceId": f"{asset}-weekend-range",
                     "range": demo["weekendGap"]["range"], "params": {"y": f"{asset}_monday_gap", "pool": pool}})
        other_data = other["payload"]["data"]
        paired = other_data["costRange"]
        assert paired["referenceNotionalUsd"] < paired["largestRecordedTradeUsd"] < 1000
        assert paired["legsAboveRecordedSize"] == 0
        assert paired["lower"]["totalReturnPct"] == pytest.approx(lower)
        assert paired["upper"]["totalReturnPct"] == pytest.approx(upper)
        assert other["verdict"] == expected
        assert paired["direction"] == ("negative" if expected == "significant" else None)
        driven = asset in {"aaplx", "spyx"}
        assert paired["costDriven"] == other_data["costDriven"] == driven
        for level in (paired["lower"], paired["upper"]):
            assert level["exposure"]["accountSharePct"] == pytest.approx(paired["referenceNotionalUsd"] / 100)
            assert level["pnlPerDollarTraded"] == pytest.approx(
                level["totalReturnPct"] * 100 / level["entryNotionalTradedUsd"])
            assert level["costDriven"] == driven
        if driven:
            charge_finding = "no edge before costs; the loss comes from trading costs"
            assert other_data["finding"] == paired["finding"] == charge_finding
            assert paired["lower"]["finding"] == paired["upper"]["finding"] == charge_finding

    oversized = post("/studies/run", {"studyId": "signal_backtest", "range": demo["weekendGap"]["range"],
                     "params": {"y": "nvdax_monday_gap", "pool": "49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6",
                                "notionalUsd": 10_000}})["payload"]["data"]["costRange"]
    assert oversized["legsAboveRecordedSize"] > 0
    assert "uses the reserve bound" in oversized["sizeNote"]
