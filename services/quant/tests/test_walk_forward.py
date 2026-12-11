from dataclasses import replace

import numpy as np
import pytest
import statsmodels.api as sm
from lattice_contracts.models import StudyResult
from lattice_quant.registry import get
from lattice_quant.walk_forward import expanding_forecasts
from scipy.stats import norm


def test_forecasts_and_clark_west_against_statsmodels(context):
    values = np.column_stack(list(context.inputs.values()))
    actual = expanding_forecasts(values, 120)
    x, y = values.T
    expected_base, expected_full = [], []
    for origin in range(121, len(y)):
        target = y[1:origin]
        base = np.column_stack([np.ones(origin - 1), y[:origin - 1]])
        full = np.column_stack([base, x[:origin - 1]])
        expected_base.append(sm.OLS(target, base).fit().predict([1, y[origin - 1]])[0])
        expected_full.append(sm.OLS(target, full).fit().predict([1, y[origin - 1], x[origin - 1]])[0])
    np.testing.assert_allclose(actual.baseline, expected_base, atol=1e-12)
    np.testing.assert_allclose(actual.augmented, expected_full, atol=1e-12)
    raw = (actual.actual - actual.baseline) ** 2 - (actual.actual - actual.augmented) ** 2
    cw = raw + (actual.baseline - actual.augmented) ** 2
    lags = int(np.floor(4 * (len(cw) / 100) ** (2 / 9)))
    reference = sm.OLS(cw, np.ones((len(cw), 1))).fit(
        cov_type="HAC", cov_kwds={"maxlags": lags, "use_correction": True}, use_t=False)
    assert actual.adjusted_gain == pytest.approx(reference.params[0])
    assert actual.p == pytest.approx(norm.sf(reference.tvalues[0]))
    np.testing.assert_allclose(actual.ci, reference.conf_int()[0])


def test_no_training_leakage(context):
    values = np.column_stack(list(context.inputs.values()))
    before = expanding_forecasts(values)
    changed = values.copy()
    changed[600:, :] += 100
    after = expanding_forecasts(changed)
    # original positions 121..599 have forecasts unaffected by positions >=600.
    np.testing.assert_array_equal(before.augmented[:479], after.augmented[:479])
    np.testing.assert_array_equal(before.baseline[:479], after.baseline[:479])


def test_contract_and_short_range(context):
    actual = get("walk_forward").run(context)
    assert StudyResult.model_validate_json(actual.model_dump_json(by_alias=True)) == actual
    assert actual.provenance == context.provenance
    with pytest.raises(ValueError, match="insufficient_data"):
        get("walk_forward").run(replace(context, range_from=context.inputs["x"].index[-100].isoformat()))
