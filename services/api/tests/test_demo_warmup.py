from concurrent.futures import ThreadPoolExecutor
import json

from fastapi.testclient import TestClient
from lattice_data.recorded_fixtures import make_recorded_coingecko_adapter, make_recorded_fred_adapter

from app.main import app
from app.provider import DataProvider
from app.studies import get_study_evaluator


def test_startup_warms_the_http_demo_requests(monkeypatch):
    provider = DataProvider([make_recorded_coingecko_adapter(), make_recorded_fred_adapter()], fixture_mode=True)
    monkeypatch.setattr("app.main.get_provider", lambda: provider)
    evaluator = get_study_evaluator()
    original = evaluator._run_model
    computed = []

    def count(model, context):
        computed.append(model.definition.id)
        return original(model, context)

    monkeypatch.setattr(evaluator, "_run_model", count)
    evaluator.clear_cache()
    try:
        with TestClient(app) as client:
            requests = client.get("/demo/studies").json()
            rng = requests["macroModel"]["range"]
            cold = [
                {"studyId": "regime_shading", "params": {"y": "btc"}, "range": rng},
                {**requests["compass"], "params": {"driver": "us10y_real"}},
                {"studyId": "regime_comparison", "params": {
                    "pairs": [{"x": "us10y_real", "y": "btc"}, {"x": "btc", "y": "sol"}], "metric": "beta",
                }, "range": requests["compass"]["range"]},
            ]
            with ThreadPoolExecutor(max_workers=20) as pool:
                replies = list(pool.map(lambda i: client.post("/studies/run", json=cold[i % len(cold)]), range(20)))
            assert all(reply.status_code == 200 for reply in replies), [(r.status_code, r.text) for r in replies if not r.is_success]
            client.portal.call(app.state.demo_ready.wait)
            assert computed[:5] == ["weekend_gap", "model_fit", "compass", "model_fit", "compass"]
            assert computed.count("regime_comparison") == 1
            assert computed.count("regime_shading") == 2
            warmed_count = len(computed)
            assert set(requests) == {"weekendGap", "weekendModel", "compass", "macroModel"}
            for request in requests.values():
                if request["studyId"] == "model_fit":
                    request["params"]["terms"] = json.dumps(request["params"]["terms"], separators=(",", ":"))
                response = client.post("/studies/run", json=request)
                assert response.status_code == 200, response.text
            compass = {**requests["compass"], "params": {"driver": "us10y_real"}}
            response = client.post("/studies/run", json=compass)
            assert response.status_code == 200, response.text
            assert len(computed) == warmed_count
    finally:
        evaluator.clear_cache()
