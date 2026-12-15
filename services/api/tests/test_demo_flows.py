import json

import httpx
import pytest
from fastapi.testclient import TestClient
from lattice_contracts.models import Series, StudyResult
from lattice_data.recorded_fixtures import RECORDED_AS_OF

from app import actions, snapshot
from app.compass_inputs import ASSET_CLASSES
from app.main import app
from app.studies import StudyEvaluator, get_study_evaluator
from capture_demo_snapshot import capture_snapshot


@pytest.fixture(scope="module")
def demo_archive(tmp_path_factory):
    path = tmp_path_factory.mktemp("demo") / "snapshot.json.gz"
    capture_snapshot(path, recorded=True)
    return path


@pytest.fixture
def demo_client(demo_archive, tmp_path, monkeypatch):
    monkeypatch.setenv("LATTICE_SNAPSHOT", "1")
    monkeypatch.setattr(snapshot, "SNAPSHOT_PATH", demo_archive)
    monkeypatch.setattr(actions, "RESULT_DB", tmp_path / "results.sqlite3")

    def deny_network(*args, **kwargs):
        raise AssertionError("A demo snapshot flow attempted to reach a live data source")

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", deny_network)
    evaluator = get_study_evaluator()
    evaluator.clear_cache()
    try:
        yield TestClient(app, base_url="https://api.lattice.test")
    finally:
        evaluator.clear_cache()


def _series(client, **params) -> list[Series]:
    response = client.get("/series", params=params)
    assert response.status_code == 200, response.text
    assert response.headers["X-Lattice-Snapshot-At"] == RECORDED_AS_OF.isoformat()
    parsed = [Series.model_validate(item) for item in response.json()]
    assert all(item.points and not item.provenance.sample for item in parsed)
    return parsed


def _run(client, request) -> StudyResult:
    response = client.post("/studies/run", json=request)
    assert response.status_code == 200, response.text
    result = StudyResult.model_validate(response.json())
    assert result.params["dataMode"] == "snapshot"
    assert result.params["snapshotAt"] == RECORDED_AS_OF.isoformat()
    assert all(not item.sample for item in result.provenance)
    return result


def test_weekend_series_to_shared_model_blink(demo_client):
    requests = demo_client.get("/demo/studies").json()
    series, = _series(demo_client, ids="nvdax", field="price", freq="1h", **requests["weekendGap"]["range"])
    assert all(price > 0 for _, price in series.points)
    gap = _run(demo_client, requests["weekendGap"])
    model = _run(demo_client, requests["weekendModel"])
    assert gap.verdict == "not_significant"
    assert model.verdict == "unstable"
    assert gap.stats[0].ci and len(gap.payload.data["points"]) == model.payload.fit.n == 75
    assert model.payload.coefficients[1].estimate == pytest.approx(gap.stats[0].value)
    assert json.loads(model.params["seriesMetadata"])["weekend"]["unit"] == "%"

    share = demo_client.post("/studies/share", json=model.model_dump(mode="json", by_alias=True))
    assert share.status_code == 201, share.text
    result_id = share.json()["id"]
    assert result_id in share.json()["blinkUrl"]
    preview = demo_client.get(f"/actions/study/{result_id}")
    assert preview.status_code == 200, preview.text
    assert preview.json()["title"] == model.params["label"]
    assert f"Snapshot captured {RECORDED_AS_OF.isoformat()}" in preview.json()["description"]
    assert f"R²: {model.payload.fit.r2:.4g}" in preview.json()["description"]
    opened = demo_client.post(f"/actions/study/{result_id}").json()
    assert opened["type"] == "external-link"
    assert opened["externalLink"] == preview.json()["links"]["actions"][0]["href"]
    assert opened["externalLink"].endswith(f"/study-results/{result_id}")
    assert demo_client.get(f"/study-results/{result_id}").status_code == 200
    saved = demo_client.get(f"/studies/shared/{result_id}")
    assert StudyResult.model_validate(saved.json()) == model


def test_snapshot_rerun_recomputes_saved_spec_even_when_the_study_is_cached(demo_client, monkeypatch):
    request = demo_client.get("/demo/studies").json()["weekendGap"]
    original = _run(demo_client, {**request, "record": True, "workspaceId": "weekend"})
    model_calls = []
    evaluate = StudyEvaluator._run_model

    def count(model, context):
        model_calls.append(model.definition.id)
        return evaluate(model, context)

    monkeypatch.setattr(StudyEvaluator, "_run_model", staticmethod(count))
    key = original.params["reproducibilityKey"]
    replay = demo_client.post("/studies/rerun", json={"reproducibilityKey": key})
    assert replay.status_code == 200, replay.text
    assert model_calls == ["weekend_gap"]
    payload = replay.json()
    comparison = payload.pop("rerunComparison")
    assert comparison["dataHashMatches"] and comparison["codeVersionMatches"]
    assert all(item["matches"] for item in comparison["outputs"])
    assert StudyResult.model_validate(payload) == original
    listing = demo_client.get("/ledger?workspaceId=weekend").json()
    assert listing["correctionTestCount"] == 1
    assert listing["runs"][0]["rerunCount"] == 1


def test_macro_series_to_model_and_universe_compass(demo_client):
    requests = demo_client.get("/demo/studies").json()
    limits = requests["macroModel"]["range"]
    btc, sol = _series(demo_client, ids="btc,sol", **limits)
    rate, = _series(demo_client, ids="us10y_real", field="yield", **limits)
    reserves, = _series(demo_client, ids="reserves", field="level", freq="1w", **limits)
    assert (btc.instrument_id, sol.instrument_id, rate.field, reserves.freq) == ("btc", "sol", "yield", "1w")
    model = _run(demo_client, requests["macroModel"])
    assert model.payload.spec.y == "btc" and model.payload.fit.n >= 100
    assert [term.term for term in model.payload.coefficients] == ["intercept", "us10y_real", "reserves", "usd_broad"]
    assert model.payload.spec.estimator == "HAC" and model.payload.spec.hac_lags == 5
    metadata = json.loads(model.params["seriesMetadata"])
    assert metadata["us10y_real"]["unit"] == "bp" and metadata["reserves"]["unit"] == "%"
    assert metadata["usd_broad"]["unit"] == "%"
    assert {source.source for source in model.provenance} == {"coingecko", "fred"}

    compass = _run(demo_client, requests["compass"])
    table = compass.payload.data
    rows = [dict(zip(table["columns"], row, strict=True)) for row in table["rows"]]
    assets = {item["id"] for item in demo_client.get("/instruments").json() if item["assetClass"] in ASSET_CLASSES}
    assert len(assets) >= 17
    assert {(row["asset"], row["offsetDays"]) for row in rows} == {
        (asset, offset) for asset in assets for offset in (0, 15, 30)
    }
    assert len(rows) == len(assets) * 3
    assert {row["window"] for row in rows} == {60}
    assert any(row["betaQ"] is not None for row in rows)
