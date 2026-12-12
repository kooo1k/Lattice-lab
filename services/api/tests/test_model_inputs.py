"""Regression requests exercise the API with recorded upstream responses."""
import json
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
import statsmodels.api as sm
from fastapi.testclient import TestClient
from lattice_contracts.models import Provenance, Series, StudyResult
from lattice_data.recorded_fixtures import make_recorded_coingecko_adapter, make_recorded_fred_adapter

from app.main import app
from app.model_inputs import _align, _weekend_prices, fred_changes
from app.provider import DataProvider, set_provider_for_tests
from app.studies import get_study_evaluator


@pytest.fixture
def live_client(monkeypatch):
    provider = DataProvider([make_recorded_coingecko_adapter(), make_recorded_fred_adapter()], fixture_mode=False)
    monkeypatch.setenv("LATTICE_FIXTURES", "0")
    get_study_evaluator().clear_cache()
    set_provider_for_tests(provider, fixture_mode=False)
    try:
        yield TestClient(app)
    finally:
        set_provider_for_tests(None, fixture_mode=False)
        get_study_evaluator().clear_cache()


def test_post_model_fit_refuses_sparse_nvda_regime_and_fits_without_it(live_client):
    request = {
        "studyId": "model_fit",
        "params": {"y": "nvda_monday_gap", "terms": json.dumps([
            {"id": "weekend", "label": "NVDAx weekend move"},
            {"id": "stress_weekend", "role": "interaction", "inputs": ["weekend", "regime:stressed"]},
        ]), "estimator": "HAC", "hacLags": 3},
        "range": {"from": "2026-09-02", "to": "2026-12-11"},
    }
    response = live_client.post("/studies/run", json=request)
    assert response.status_code == 400
    assert "Only 2 of 14 weekends are stressed" in response.json()["error"]["message"]
    request["params"]["terms"] = [{"id": "weekend", "label": "NVDAx weekend move"}]
    response = live_client.post("/studies/run", json=request)
    assert response.status_code == 200, response.text
    actual = StudyResult.model_validate(response.json())
    assert actual.payload.kind == "model"
    assert actual.payload.fit.n == 14
    assert all(not source.sample for source in actual.provenance)
    assert all(any(step.kind == "calendar_align" for step in source.cleaning) for source in actual.provenance)
    fixture_path = Path(__file__).resolve().parents[3] / "contracts/fixtures/study_model_fit.json"
    expected = StudyResult.model_validate_json(fixture_path.read_text(encoding="utf-8"))
    points = actual.payload.series
    assert [point.date for point in points] == [point.date for point in expected.payload.series]
    reference = sm.OLS([p.y for p in points], [[1, p.x["weekend"]] for p in points]).fit(
        cov_type="HAC", cov_kwds={"maxlags": 3, "use_correction": True}, use_t=False,
    )
    np.testing.assert_allclose([c.estimate for c in actual.payload.coefficients], reference.params)
    np.testing.assert_allclose([c.se for c in actual.payload.coefficients], reference.bse)


def test_post_model_fit_loads_named_and_interaction_sources(live_client):
    response = live_client.post("/studies/run", json={
        "studyId": "model_fit", "params": {"y": "eth", "terms": [
            {"id": "bitcoin", "source": "btc"},
            {"id": "solana", "source": "sol"},
            {"id": "cross", "role": "interaction", "inputs": ["bitcoin", "ada"]},
            "us10y_real",
        ]},
        "range": {"from": "2026-08-01", "to": "2026-12-10"},
    })
    assert response.status_code == 200, response.text
    result = StudyResult.model_validate(response.json())
    assert result.payload.fit.n > 100
    assert set(result.payload.series[-1].x) == {"bitcoin", "solana", "cross", "us10y_real"}
    assert len(result.provenance) == 5
    assert all(any(step.kind == "calendar_align" for step in p.cleaning) for p in result.provenance)
    rate = json.loads(result.params["seriesMetadata"])["us10y_real"]
    assert rate["unit"] == "bp"
    assert next(term.label for term in result.payload.spec.terms if term.id == "us10y_real").endswith(" (bp)")


def test_crypto_weekends_respect_dst_and_never_read_after_eight():
    index = pd.to_datetime([
        "2026-10-30T20:00Z", "2026-11-02T13:00Z", "2026-11-02T13:10Z",
        "2026-11-06T21:00Z", "2026-11-09T12:00Z", "2026-11-09T13:01Z",
        "2026-11-13T21:00Z", "2026-11-16T12:15Z", "2026-11-16T13:05Z",
    ], utc=True)
    result = _weekend_prices(pd.Series([100, 105, 200, 100, 103, 110, 120, 132, 200], index=index))
    assert result.index.tolist() == [pd.Timestamp("2026-11-02T13:00Z"), pd.Timestamp("2026-11-16T13:00Z")]
    np.testing.assert_allclose(result, 100 * np.log([1.05, 1.10]))


@pytest.mark.parametrize("key,unit", [("us10y_real", "bp"), ("reserves", "%")])
def test_fred_changes_match_native_reference(key, unit):
    adapter = make_recorded_fred_adapter()
    provider = DataProvider([adapter], fixture_mode=True)
    start, end = pd.Timestamp("2026-10-01T00:00Z"), pd.Timestamp("2026-12-11T00:00Z")
    observations = adapter.fetch_observations(key, start.to_pydatetime(), end.to_pydatetime())
    eligible = [(previous.value, current.value) for previous, current in zip(observations, observations[1:])
                if max(pd.Timestamp(previous.release_at), pd.Timestamp(current.release_at)) <= end]
    previous, current = np.array(eligible).T
    actual = fred_changes(provider, key, start.to_pydatetime(), end.to_pydatetime())
    percent_change = (current / previous - 1) * 100
    assert actual.unit == unit
    if key == "us10y_real":
        np.testing.assert_allclose(actual.values, (current - previous) * 100)
        assert not np.allclose(actual.values, percent_change)
    else:
        np.testing.assert_allclose(actual.values, percent_change)


def test_friday_change_is_not_available_before_its_actual_release():
    provider = DataProvider([make_recorded_fred_adapter()], fixture_mode=True)
    start, end = pd.Timestamp("2026-11-21T00:00Z"), pd.Timestamp("2026-12-11T00:00Z")
    friday = fred_changes(provider, "us10y_real", start.to_pydatetime(), end.to_pydatetime(), friday_only=True)
    dates = pd.to_datetime(["2026-12-07T14:35Z", "2026-12-07T22:00Z"], utc=True)
    aligned = _align(friday, dates, dates)
    assert pd.isna(aligned.iloc[0])
    assert aligned.iloc[1] == pytest.approx(friday.values.loc[:"2026-12-07T22:00Z"].iloc[-1])


def test_observed_prices_keep_their_actual_cutoff_time(monkeypatch):
    adapter = make_recorded_coingecko_adapter()
    provider = DataProvider([adapter], fixture_mode=True)
    friday, monday = "2026-12-04T21:00:00Z", "2026-12-07T13:05:00Z"
    source = Series(instrument_id="btc", field="price", freq="1h", points=[(friday, 100), (monday, 110)],
                    provenance=Provenance(source="coingecko", endpoint="/coins/{id}/market_chart/range",
                                          fetched_at=monday, as_of=monday, sample=True))
    monkeypatch.setattr(adapter, "fetch", lambda *args, **kwargs: source)
    prices = provider.load_or_fetch_series("btc", field="price", freq="1h",
                                          start=pd.Timestamp(friday).to_pydatetime(),
                                          end=pd.Timestamp(monday).to_pydatetime(),
                                          fill_gaps=False, observed_only=True)
    assert prices.points[-1][0] == monday
    series = pd.Series([value for _, value in prices.points],
                       index=pd.to_datetime([stamp for stamp, _ in prices.points], utc=True))
    assert _weekend_prices(series).empty
