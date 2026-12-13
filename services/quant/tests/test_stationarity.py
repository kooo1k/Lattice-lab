from dataclasses import replace
import json
import warnings

import numpy as np
import pandas as pd
import pytest
from statsmodels.stats.diagnostic import acorr_ljungbox
from statsmodels.tools.sm_exceptions import InterpolationWarning
from statsmodels.tsa.stattools import adfuller, kpss

from lattice_quant.registry import get
from lattice_quant.regression_warnings import RegressionSample, warnings_for


@pytest.mark.parametrize("method", ["adf", "kpss"])
@pytest.mark.parametrize("trend", ["c", "ct"])
def test_stationarity_against_statsmodels(context, method, trend):
    values = np.random.default_rng(4).normal(size=160).cumsum()
    dates = context.inputs["y"].index[:len(values)]
    ctx = replace(context, inputs={"y": pd.Series(values, index=dates)},
                  params={"y": "y", "deterministic": trend})
    tested = get(method).run(ctx)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", InterpolationWarning)
        expected = adfuller(values, regression=trend, autolag="BIC") if method == "adf" else (
            kpss(values, regression=trend, nlags="auto"))
    assert (tested.stats[0].value, tested.stats[0].p, tested.params["lags"]) == pytest.approx(expected[:3])
    assert json.loads(tested.params["evidenceNote"])["sampleSize"] == len(values)


def test_structured_warnings_against_statsmodels(context):
    innovations = np.random.default_rng(42).normal(size=90)
    levels = innovations.cumsum()
    residual = np.zeros(len(levels))
    for i in range(1, len(residual)):
        residual[i] = .85 * residual[i - 1] + innovations[i]
    checked = warnings_for(RegressionSample({"x": levels}, residual, 15, "Model"))
    found = {item["code"]: item for item in checked}
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", InterpolationWarning)
        assert found["non_stationary_input"]["pKpss"] == pytest.approx(kpss(levels, nlags="auto")[1])
    assert found["heavy_residual_autocorrelation"]["pLjungBox"] == pytest.approx(
        acorr_ljungbox(residual, lags=[4]).iloc[0]["lb_pvalue"])
    assert found["too_few_observations"]["minimum"] == 120
    y = 1 + 2 * levels + residual
    dates = context.inputs["y"].index[:len(y)]
    ctx = replace(context, inputs={"x": pd.Series(levels, index=dates), "y": pd.Series(y, index=dates)},
                  params={"x": "x", "y": "y", "window": 60})
    warnings_out = json.loads(get("rolling_beta").run(ctx).params["assumptionWarnings"])
    assert any(item["code"] == "heavy_residual_autocorrelation" for item in warnings_out)
