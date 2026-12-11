from dataclasses import replace
from time import perf_counter

import numpy as np
import pytest
import statsmodels.api as sm
from lattice_contracts.models import StudyResult
from lattice_quant.registry import get
from lattice_quant.rolling_ols import ols_hac


def reference(x, y, lags):
    return sm.OLS(y, sm.add_constant(x)).fit(cov_type="HAC", cov_kwds={
        "maxlags": lags, "kernel": "bartlett", "use_correction": True}, use_t=False)


def test_hac_statsmodels_reference():
    # Synthetic autocorrelated, heteroskedastic residuals, not market observations.
    rng = np.random.default_rng(42)
    x = rng.normal(size=200)
    errors = rng.normal(size=200) * (1 + abs(x))
    for i in range(1, len(errors)):
        errors[i] += 0.6 * errors[i - 1]
    y = 1 + 2 * x + errors
    actual, expected = ols_hac(x, y, 5), reference(x, y, 5)
    np.testing.assert_allclose([actual.intercept, actual.beta], expected.params)
    assert actual.se == pytest.approx(expected.bse[1])
    np.testing.assert_allclose(actual.ci, expected.conf_int()[1])
    assert actual.p == pytest.approx(expected.pvalues[1])


def test_rolling_reference_and_contract(context):
    started = perf_counter()
    result = get("rolling_beta").run(context)
    assert perf_counter() - started < 2
    assert StudyResult.model_validate_json(result.model_dump_json(by_alias=True)) == result
    assert result.provenance == context.provenance
    line = result.payload.lines[0]
    assert len(line.points) == 701
    for offset in [0, 200, 700]:
        end = offset + 30
        start = max(0, end - 60)
        n = end - start
        lags = int(np.floor(4 * (n / 100) ** (2 / 9)))
        fit = reference(context.inputs["x"].iloc[start:end], context.inputs["y"].iloc[start:end], lags)
        assert line.points[offset][0] == context.inputs["x"].index[end - 1].isoformat()
        assert line.points[offset][1] == pytest.approx(fit.params.iloc[1])
        np.testing.assert_allclose([line.band.lo[offset][1], line.band.hi[offset][1]],
                                   fit.conf_int().iloc[1])
    assert result.stats[0].q == result.stats[0].p
    # Execute the exported recipe against the same synthetic inputs.
    namespace = {"x": context.inputs["x"].to_numpy(), "y": context.inputs["y"].to_numpy()}
    exec(result.python_snippet, namespace)  # noqa: S102 - verify our generated, local recipe
    assert namespace["fit"].params[1] == pytest.approx(result.stats[0].value)


def test_numeric_window(context):
    result = get("rolling_beta").run(replace(context, params={"window": 60}))
    assert len(result.payload.lines[0].points) == 671


@pytest.mark.parametrize("x,y,lags", [(np.ones(30), np.arange(30), None),
                                      (np.arange(30), np.arange(29), None),
                                      (np.arange(30), np.arange(30), 30)])
def test_invalid_regression(x, y, lags):
    with pytest.raises(ValueError):
        ols_hac(x, y, lags)


def test_latest_constant_window_fails(context):
    x = context.inputs["x"].copy()
    x.iloc[-60:] = 1
    with pytest.raises(ValueError, match="full-rank"):
        get("rolling_beta").run(replace(context, inputs={"x": x, "y": context.inputs["y"]}))


def test_range_prevents_future_leak(context):
    cut = context.inputs["x"].index[-100].isoformat()
    ctx = replace(context, range_to=cut)
    before = get("rolling_beta").run(ctx)
    changed = context.inputs["y"].copy()
    changed.iloc[-99:] = 100000
    after = get("rolling_beta").run(replace(ctx, inputs={"x": context.inputs["x"], "y": changed}))
    assert before == after
