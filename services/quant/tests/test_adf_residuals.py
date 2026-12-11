from dataclasses import replace
from inspect import signature

import numpy as np
import pandas as pd
import pytest
import statsmodels.api as sm
from lattice_contracts.models import StudyResult
from lattice_quant.adf_residuals import residual_adf
from lattice_quant.registry import get
from statsmodels.tsa.stattools import adfuller, coint


def cointegrated_values():
    rng = np.random.default_rng(72)
    x = rng.normal(size=730).cumsum()
    residual = rng.normal(size=730)
    for i in range(1, len(residual)):
        residual[i] += 0.5 * residual[i - 1]
    return np.column_stack([x, 1 + 0.8 * x + residual])


def test_adf_statistic_and_engle_granger_reference():
    values = cointegrated_values()
    x, y = values.T
    residual = sm.OLS(y, sm.add_constant(x)).fit().resid
    options = {"result_object": False} if "result_object" in signature(adfuller).parameters else {}
    adf = adfuller(residual, maxlag=5, regression="n", autolag="BIC", **options)
    expected = coint(y, x, trend="c", maxlag=5, autolag="BIC")
    statistic, p, lag = residual_adf(values)
    assert statistic == pytest.approx(adf[0])
    assert statistic == pytest.approx(expected[0])
    assert p == pytest.approx(expected[1])
    assert lag == adf[2]
    assert p < 0.05


def test_independent_random_walks_and_degenerate():
    values = np.random.default_rng(124).normal(size=(730, 2)).cumsum(axis=0)
    assert residual_adf(values)[1] > 0.05
    with pytest.raises(ValueError):
        residual_adf(np.column_stack([np.arange(30), np.arange(30)]))
    with pytest.raises(ValueError):
        residual_adf(values[:30], 20)


def test_registered_contract(context):
    values = cointegrated_values()
    ctx = replace(context, inputs={key: pd.Series(values[:, i], index=context.inputs[key].index)
                                   for i, key in enumerate(["x", "y"])})
    actual = get("adf_residuals").run(ctx)
    assert StudyResult.model_validate_json(actual.model_dump_json(by_alias=True)) == actual
    assert actual.provenance == ctx.provenance
    assert actual.verdict == "significant"
