import json

import numpy as np
import pytest
import statsmodels.api as sm
from fastapi.testclient import TestClient

from app.main import app


@pytest.mark.parametrize("asset,field,unit", [
    ("sofr", "yield", "bp"), ("reverse_repo", "level", "%"),
    ("standing_repo", "level", "%"), ("treasury_cash", "level", "%"),
])
def test_recorded_public_macro_can_be_a_regression_input(monkeypatch, asset, field, unit):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    client = TestClient(app)
    assert asset in {item["id"] for item in client.get("/instruments").json()}
    response = client.get("/series", params={"ids": asset, "field": field, "freq": "1d"})
    assert response.status_code == 200, response.text
    series = response.json()[0]
    assert len(series["points"]) > 400
    assert series["provenance"]["source"] == ("treasury" if asset == "treasury_cash" else "nyfed")
    assert series["provenance"]["sample"]
    assert all(stamp <= "2026-12-11T14:31:00Z" for stamp, _ in series["points"])
    if asset == "sofr":
        assert series["points"][-1] == ["2026-12-11T13:00:00Z", 4.15]
        assert not any(step["kind"] == "outlier_cap" for step in series["provenance"]["cleaning"])
    result = client.post("/studies/run", json={"studyId": "model_fit",
        "range": {"from": "2025-12-12", "to": "2026-12-11"},
        "params": {"y": "btc", "terms": [asset], "estimator": "HAC", "hacLags": 3},
    })
    assert result.status_code == 200, result.text
    study = result.json()
    payload = study["payload"]
    assert json.loads(study["params"]["seriesMetadata"])[asset]["unit"] == unit
    x = np.array([row["x"][asset] for row in payload["series"]])
    y = np.array([row["y"] for row in payload["series"]])
    fitted = sm.OLS(y, sm.add_constant(x)).fit(cov_type="HAC", cov_kwds={"maxlags": 3, "use_correction": True}, use_t=False)
    assert payload["coefficients"][1]["estimate"] == pytest.approx(fitted.params[1])
    assert [payload["coefficients"][1][k] for k in ("ciLow", "ciHigh")] == pytest.approx(fitted.conf_int()[1])
    if asset == "sofr":
        check = json.loads(study["params"]["regressorRobustness"])
        changed = np.abs(x) > 1e-9
        sensitivity = check["sofr"][0]
        assert sensitivity["changedDays"] == changed.sum()
        assert sensitivity["unchangedDays"] == (~changed).sum()
        assert sensitivity["withoutChangeDays"]["excludedTerms"] == ["sofr"]
        assert check["qByTerm"]["sofr"] == pytest.approx(fitted.pvalues[1])
        assert check["evidenceNotes"][0]["term"] == "sofr"
        if "coefficients" in sensitivity["changeDaysOnly"]:
            subset = sm.OLS(y[changed], sm.add_constant(x[changed])).fit()
            assert sensitivity["changeDaysOnly"]["coefficients"][1]["estimate"] == pytest.approx(subset.params[1])
    assert client.get("/ledger").json()["testCount"] == 0
