from dataclasses import replace

import numpy as np
import pandas as pd
import pytest
from lattice_contracts.models import StudyResult
from lattice_quant.granger import granger_test
from lattice_quant.registry import get
from scipy.stats import norm
from statsmodels.tsa.api import VAR


def directional_values():
    rng = np.random.default_rng(77)
    x, y = rng.normal(size=(2, 730))
    for t in range(1, len(x)):
        x[t] += 0.3 * x[t - 1]
        y[t] += 0.4 * y[t - 1] + 0.9 * x[t - 1]
    return np.column_stack([x, y])


def test_var_bic_f_reference_and_direction():
    values = directional_values()
    actual, p, lag = granger_test(values, 5)
    model = VAR(values[:, [1, 0]])
    expected_lag = model.select_order(5).selected_orders["bic"]
    expected = model.fit(expected_lag).test_causality(0, [1], kind="f")
    assert lag == expected_lag
    assert actual == pytest.approx(expected.test_statistic)
    assert p == pytest.approx(expected.pvalue)
    assert p < 0.05
    assert granger_test(values[:, [1, 0]], 5)[1] > 0.05


def test_zero_lag_and_invalid():
    values = np.random.default_rng(17).normal(size=(730, 2))
    assert granger_test(values) == (0, 1, 0)
    with pytest.raises(ValueError):
        granger_test(np.ones((30, 2)))
    with pytest.raises(ValueError):
        granger_test(values[:30], 20)


def test_registered_contract(context):
    values = directional_values()
    ctx = replace(context, inputs={key: pd.Series(values[:, i], index=context.inputs[key].index)
                                   for i, key in enumerate(["x", "y"])})
    actual = get("granger").run(ctx)
    assert actual.verdict == "significant"
    assert actual.provenance == ctx.provenance
    full = VAR(values[:, [1, 0]]).fit(5)
    for effect in actual.payload.lag_effects:
        index = 2 * effect.lag
        expected = full.params[index, 0]
        error = full.stderr[index, 0] * norm.isf(.025)
        assert (effect.beta, effect.ci_low, effect.ci_high) == pytest.approx((expected, expected - error, expected + error))
    assert StudyResult.model_validate_json(actual.model_dump_json(by_alias=True)) == actual
