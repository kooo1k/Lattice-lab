import pytest
from fastapi.testclient import TestClient
from lattice_contracts.models import StudyResult
from lattice_data.recorded_fixtures import RECORDED_AS_OF, make_recorded_coingecko_adapter

from app.main import app
from app.provider import DataProvider


POOL = "49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6"
BASE = "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh"
RANGE = {"from": "2026-12-10", "to": "2026-12-12"}


@pytest.fixture
def client(monkeypatch):
    provider = DataProvider([make_recorded_coingecko_adapter()], fixture_mode=True)
    monkeypatch.setattr("app.main.get_provider", lambda: provider)
    return TestClient(app)


def test_pool_depth_requires_ticks_for_recorded_clmm(client):
    request = {"studyId": "pool_depth", "params": {"pool": POOL}, "range": RANGE}
    missing = client.post("/studies/run", json=request)
    assert missing.status_code == 200, missing.text
    refused = StudyResult.model_validate(missing.json())
    assert refused.verdict == "conditional" and refused.stats == []
    assert missing.json()["refusal"] == {
        "reason": "The pool snapshot lacks active tick ranges needed to estimate depth.",
        "observationCount": 0,
        "minimumRequired": 1,
    }
    assert [item.source for item in refused.provenance] == ["coingecko"]
    request["params"].update(as_of=RECORDED_AS_OF.isoformat(), poolState={
        "kind": "concentrated", "sqrt_price": 1, "fee": 0,
        "bands": [{"sqrt_lower": 0.99, "sqrt_upper": 1.1, "liquidity": 1000}],
    })
    response = client.post("/studies/run", json=request)
    assert response.status_code == 200, response.text
    result = StudyResult.model_validate(response.json())
    assert result.payload.lines[1].points[0][1] == pytest.approx(1000 * (1 / 0.99 - 1))
    assert {p.source for p in result.provenance} == {"coingecko", "derived"}
    assert result.verdict == "conditional"


def test_exit_leaves_missing_clmm_state_unquoted_and_prices_supplied_snapshot(client):
    holding = {"asset": BASE, "amount": 1, "pool": POOL}
    request = {"studyId": "exit_liquidity", "params": {"holdings": [holding]}, "range": RANGE}
    response = client.post("/studies/run", json=request)
    result = StudyResult.model_validate(response.json())
    assert result.verdict == "conditional"
    assert result.payload.data["rows"][0][-1] == "unpriced_or_no_pool"
    holding.update(as_of=RECORDED_AS_OF.isoformat(),
                   poolState={"kind": "concentrated", "sqrt_price": 10, "fee": 0,
                              "bands": [{"sqrt_lower": 9, "sqrt_upper": 11, "liquidity": 10000}]})
    response = client.post("/studies/run", json=request)
    assert response.status_code == 200, response.text
    result = StudyResult.model_validate(response.json())
    assert result.verdict == "passes"
    assert result.payload.data["rows"][0][5] == pytest.approx((100 / 1.001) * 1.004331612493, rel=1e-9)
