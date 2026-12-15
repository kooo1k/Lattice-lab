import pytest
from fastapi.testclient import TestClient
from lattice_contracts.models import HypothesisResult
from lattice_data.recorded_fixtures import make_recorded_coingecko_adapter, make_recorded_fred_adapter

from app import actions, hypotheses
from app.main import app
from app.provider import DataProvider
from app.snapshot import SNAPSHOT_PATH, open_snapshot


@pytest.fixture
def client(tmp_path, monkeypatch):
    provider = DataProvider([make_recorded_coingecko_adapter(), make_recorded_fred_adapter()], fixture_mode=True)
    monkeypatch.setattr(hypotheses, "get_provider", lambda: provider)
    monkeypatch.setattr("app.main.get_provider", lambda: provider)
    monkeypatch.setattr(actions, "RESULT_DB", tmp_path / "results.sqlite3")
    return TestClient(app, base_url="https://api.lattice.test")


def parse(client, claim):
    reply = client.post("/hypothesis/parse", json={"claim": claim})
    assert reply.status_code == 200, reply.text
    return reply.json()


def run(client, spec):
    reply = client.post("/hypothesis/run", json=spec)
    assert reply.status_code == 200, reply.text
    return HypothesisResult.model_validate(reply.json())


def test_runs_weekend_battery_and_publishes_the_tested_claim(client):
    claim = "Does weekend trading in tokenized NVIDIA predict Monday’s open?"
    spec = parse(client, claim)
    assert spec["claim"] == claim
    assert spec["sample"]["freq"] == "1w"
    assert spec["cause"]["instrumentId"] == spec["effect"]["instrumentId"] == "nvdax"
    assert spec["cause"]["transform"] == "weekend_return"
    assert spec["effect"]["transform"] == "monday_gap"
    result = run(client, spec)
    assert [test.study_id for test in result.tests] == [
        "weekend_sensitivity", "weekend_walk_forward", "weekend_placebo", "weekend_bootstrap",
        "structural_break_test", "adf_residuals",
    ]
    assert result.total == 6 and result.overall == "conditional"
    assert result.lead_lag and result.lead_lag.data["lags"] == list(range(-5, 6))
    assert all(test.params.get("label") and test.provenance[0].source == "coingecko" for test in result.tests)
    study = client.post("/studies/run", json={"studyId": "weekend_gap", "params": {"asset": "nvdax"},
                                             "range": {key: spec["sample"][key] for key in ("from", "to")}})
    assert study.status_code == 200, study.text
    assert result.tests[0].stats[0].value == pytest.approx(study.json()["stats"][0]["value"] - 1)
    assert all(test.stats[0].q is not None for test in result.tests[:4])
    assert result.blink_url and result.id in result.blink_url
    test_key = result.tests[0].params["reproducibilityKey"]
    replay = client.post("/studies/rerun", json={"reproducibilityKey": test_key})
    assert replay.status_code == 200, replay.text
    assert all(item["matches"] for item in replay.json()["rerunComparison"]["outputs"])
    result_path = f"/hypothesis/{result.id}"
    assert HypothesisResult.model_validate(client.get(result_path).json()) == result
    action = client.get(f"/actions{result_path}")
    assert action.json()["title"] == claim
    assert "conditional" in action.json()["description"].lower()


def test_snapshot_nvda_weekend_lead_lag_matches_scipy_reference(client, monkeypatch):
    if not SNAPSHOT_PATH.is_file():
        pytest.skip("The 75-weekend demo snapshot is not checked into the repository.")
    provider = open_snapshot(SNAPSHOT_PATH)
    if provider.snapshot_at.isoformat() != "2026-12-14T10:49:38.721222+00:00":
        pytest.skip("The reference values use the 14 December 2026 demo snapshot.")
    monkeypatch.setattr(hypotheses, "get_provider", lambda: provider)
    result = run(client, {
        "claim": "NVDAx weekend move and Monday opening gap",
        "cause": {"instrumentId": "nvdax", "transform": "weekend_return"},
        "effect": {"instrumentId": "nvdax", "transform": "monday_gap", "horizon": ""},
        "direction": "any", "alpha": .05,
        "sample": {"from": "2025-06-01T00:00:00Z", "to": "2026-12-14T23:59:59Z", "freq": "1w"},
    })

    assert result.total == 6 and result.overall == "not_significant"
    assert result.tests[1].stats[0].p == pytest.approx(0.8414167275573192)
    assert result.lead_lag and result.lead_lag.lens == "leadlag"
    data = result.lead_lag.data
    assert data["lags"] == list(range(-5, 6))
    counts = [75 - abs(lag) for lag in data["lags"]]
    assert data["n"] == counts
    assert data["corr"] == pytest.approx([
        -.006534620955, .177212718602, .149556305906, -.334220590623, -.094131941347,
        .932658595096, -.132097031482, -.426277966847, .122637610180, .146755232915, .115267351648,
    ])
    assert data["bandByLag"] == pytest.approx([1.96 / n**.5 for n in counts])
    assert data["band"] == data["bandByLag"][5]


def test_claim_selects_association_or_prediction_with_point_in_time_inputs(client):
    spec = parse(client, "ETH is negatively correlated with BTC")
    assert spec["direction"] == "opposite"
    assert (spec["cause"]["instrumentId"], spec["effect"]["instrumentId"]) == ("eth", "btc")
    result = run(client, spec)
    assert [test.study_id for test in result.tests] == [
        "correlation_test", "correlation_placebo", "structural_break_test",
    ]
    assert all(test.stats for test in result.tests)
    assert all(prov.cleaning[-1].kind == "calendar_align" for prov in result.tests[0].provenance)

    prediction = parse(client, "Can BTC be predicted by US 10Y real yields?")
    assert prediction["cause"]["instrumentId"] == "us10y_real"
    assert prediction["cause"]["transform"] == "diff"
    assert prediction["effect"]["instrumentId"] == "btc"
    result = run(client, prediction)
    assert [test.study_id for test in result.tests] == [
        "granger", "walk_forward", "placebo", "structural_break_test", "adf_residuals",
    ]
    assert result.tests[0].stats and result.tests[0].provenance[0].source == "fred"
    assert result.tests[0].provenance[0].cleaning[-1].kind == "calendar_align"


def test_invalid_claims_and_ranges_return_contract_errors(client):
    response = client.post("/hypothesis/parse", json={"claim": "Tell me something interesting about BTC."})
    assert response.status_code == 400 and response.json()["error"]["code"] == "unsupported_claim"
    spec = parse(client, "Does BTC forecast ETH?")
    spec["sample"]["from"] = "2027-12-31"
    response = client.post("/hypothesis/run", json=spec)
    assert response.status_code == 400 and response.json()["error"]["code"] == "invalid_range"
    assert client.get("/hypothesis/unknown").status_code == 404
