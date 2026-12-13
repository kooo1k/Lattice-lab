import json
from dataclasses import replace
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
import statsmodels.api as sm
from lattice_contracts.models import StudyResult
from statsmodels.stats.multitest import multipletests

from lattice_quant.regime_conditional import conditional_fit
from lattice_quant.registry import get


def synthetic():
    rng = np.random.default_rng(54)
    state = np.repeat([0, 1, 2], 120)
    x = rng.normal(size=360)
    y = np.array([0.5, 1, -2])[state] * x + rng.normal(scale=0.3, size=360)
    return x, y, state


def test_interactions_hac_wald_and_bh_reference():
    x, y, state = synthetic()
    indicators = np.eye(3)[state]
    design = np.column_stack([indicators, indicators * x[:, None]])
    lags = int(np.floor(4 * (len(y) / 100) ** (2 / 9)))
    fit = sm.OLS(y, design).fit(cov_type="HAC", cov_kwds={
        "maxlags": lags, "use_correction": True}, use_t=False)
    r = np.array([[0, 0, 0, -1, 1, 0], [0, 0, 0, -1, 0, 1]])
    expected = fit.wald_test(r, use_f=False, scalar=True)
    joint, slopes, fits = conditional_fit(x, y, state)
    assert joint.value == pytest.approx(expected.statistic)
    assert joint.p == pytest.approx(expected.pvalue)
    np.testing.assert_allclose([s.value for s in slopes], fit.params[3:])
    np.testing.assert_allclose([s.ci for s in slopes], fit.conf_int()[3:])
    np.testing.assert_allclose([s.q for s in slopes], multipletests(fit.pvalues[3:], method="fdr_bh")[1])
    assert fits[2]["slope"] == slopes[2].value


def test_registered_scatter_test_and_fixture_consistency(context):
    x, y, state = synthetic()
    index = context.inputs["x"].index[:len(x)]
    ctx = replace(context, inputs={"x": pd.Series(x, index=index), "y": pd.Series(y, index=index),
                                  "state": pd.Series(state, index=index)})
    for study_id in ["regime_scatter", "regime_conditional"]:
        actual = get(study_id).run(ctx)
        assert actual.verdict == "significant"
        assert StudyResult.model_validate_json(actual.model_dump_json(by_alias=True)) == actual
        assert actual.provenance == ctx.provenance
        if study_id == "regime_scatter":
            slopes = {s.name: s.value for s in actual.stats[1:]}
            for fit in actual.payload.data["fits"]:
                assert slopes[f"beta_{fit['group']}"] == fit["slope"]
    path = Path(__file__).resolve().parents[3] / "contracts/fixtures/study_regime_scatter.json"
    fixture = json.loads(path.read_text())
    stat = next(s for s in fixture["stats"] if s["name"] == "beta_stressed")
    fit = next(f for f in fixture["payload"]["data"]["fits"] if f["group"] == "stressed")
    assert stat["value"] == fit["slope"]
    assert stat["ci"] == fit["ci"]


def test_insufficient_state():
    with pytest.raises(ValueError, match="every state"):
        conditional_fit(np.arange(100.0), np.arange(100.0), np.zeros(100))


@pytest.mark.parametrize("metric", ["beta", "correlation"])
def test_pair_comparison_and_family_correction(context, metric):
    x, y, state = synthetic()
    other = np.random.default_rng(8).normal(size=len(state))
    index = context.inputs["x"].index[:len(x)]
    ctx = replace(context, inputs={key: pd.Series(values, index=index) for key, values in
                  {"x": x, "y": y, "z": other, "state": state}.items()},
                  params={"metric": metric, "pairs": [{"x": "x", "y": "y"}, {"x": "z", "y": "y"}]})
    data = get("regime_comparison").run(ctx).payload.data
    first = data["pairs"][0]
    for i, row in enumerate(first["states"]):
        mask = state == i
        expected = (sm.OLS(y[mask], sm.add_constant(x[mask])).fit().params[1] if metric == "beta"
                    else np.corrcoef(x[mask], y[mask])[0, 1])
        assert row["estimate"] == pytest.approx(expected)
        assert row["ciLow"] < expected < row["ciHigh"]
        assert row["n"] == 120
    tests = [row["stressedMinusCalm"] for row in data["pairs"]]
    assert tests[0]["estimate"] == pytest.approx(first["states"][2]["estimate"] - first["states"][0]["estimate"])
    assert [test["q"] for test in tests] == pytest.approx(multipletests([test["p"] for test in tests], method="fdr_bh")[1])
