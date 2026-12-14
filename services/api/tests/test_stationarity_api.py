import json
from datetime import UTC, datetime

import pytest
from fastapi.testclient import TestClient
from statsmodels.tsa.stattools import adfuller, kpss

from app.main import app
from app.model_inputs import load_derived_input
from app.provider import get_provider


@pytest.mark.parametrize(("name", "study", "transform"), [
    ("nvdax_weekend_move", "adf", "level"),
    ("nvdax_monday_gap", "kpss", "change"),
])
def test_weekend_series_stationarity_against_statsmodels(monkeypatch, name, study, transform):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    start, end = datetime(2025, 6, 1, tzinfo=UTC), datetime(2026, 12, 11, tzinfo=UTC)
    source = load_derived_input(get_provider(), name, start, end)
    values = source.values if transform == "level" else source.values.diff()
    values = values.loc[start:end].dropna()
    test = (adfuller(values, autolag="BIC") if study == "adf"
            else kpss(values, nlags="auto"))
    response = TestClient(app).post("/studies/run", json={
        "studyId": study, "params": {"y": name, "transform": transform},
        "range": {"from": start.isoformat(), "to": end.isoformat()},
    })
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["stats"][0]["value"] == pytest.approx(test[0])
    assert result["stats"][0]["p"] == pytest.approx(test[1])
    assert result["provenance"][0]["endpoint"] == source.provenance.endpoint
    assert json.loads(result["params"]["seriesMetadata"])[name]["unit"] == (
        "%" if transform == "level" else "percentage points")
