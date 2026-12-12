import pytest
from fastapi.testclient import TestClient
from lattice_contracts.models import StudyResult
from lattice_data.recorded_fixtures import make_recorded_coingecko_adapter

from app.main import app
from app.provider import DataProvider
from app.studies import get_study_evaluator


@pytest.mark.parametrize("params", [{"asset": "nvdax"}, {"x": "nvdax"}, {}])
def test_weekend_battery_uses_the_same_hourly_source(monkeypatch, params):
    provider = DataProvider([make_recorded_coingecko_adapter()], fixture_mode=False)
    monkeypatch.setattr("app.main.get_provider", lambda: provider)
    original = provider.load_or_fetch_series
    calls = []

    def load(key, **kwargs):
        calls.append((key, kwargs["field"], kwargs["freq"], kwargs.get("observed_only")))
        return original(key, **kwargs)

    monkeypatch.setattr(provider, "load_or_fetch_series", load)
    get_study_evaluator().clear_cache()
    ids = ["weekend_gap", "weekend_sensitivity", "weekend_walk_forward", "weekend_placebo", "weekend_bootstrap"]
    reply = TestClient(app).post("/studies/run-batch", json={"items": [
        {"studyId": sid, "params": params, "range": {"from": "2026-09-02", "to": "2026-12-11"}} for sid in ids
    ]})
    assert reply.status_code == 200, reply.text
    results = [StudyResult.model_validate(item) for item in reply.json()]
    assert [result.study_id for result in results] == ids
    main, sensitivity, walk, placebo, bootstrap = results
    assert [result.payload.kind for result in results] == ["lens", "test", "test", "test", "test"]
    assert all(result.provenance == main.provenance and result.verdict == "conditional" for result in results)
    assert calls == [("nvdax", "price", "1h", True)] * 5
    assert sensitivity.stats[0].value == pytest.approx(main.stats[0].value - 1)
    assert walk.stats[0].value == main.stats[1].value
    assert placebo.stats[0].p == main.stats[2].p
    assert bootstrap.stats[0].ci == pytest.approx([bound - 1 for bound in main.stats[-1].ci])
