from dataclasses import replace
from time import perf_counter

import numpy as np
import pandas as pd
import pytest
from lattice_contracts.models import StudyResult
from statsmodels.tsa.regime_switching.markov_regression import MarkovRegression

from lattice_quant.regimes import STATES, _fit, fit_regimes, pre_period_regimes
from lattice_quant.registry import get


def sample_returns():
    return np.random.default_rng(28).normal(size=730) * np.repeat([0.3, 1.0, 2.5], [240, 250, 240])


def test_markov_reference():
    y = sample_returns()
    standardized = (y - y.mean()) / y.std(ddof=1)
    model = MarkovRegression(standardized, k_regimes=3, trend="n", switching_variance=True)
    start = model.start_params.copy()
    for i, name in enumerate(model.param_names):
        if name.startswith("p["):
            source, target = map(int, name[2:-1].split("->"))
            start[i] = 0.9 if source == target else 0.05
    reference = model.fit(start_params=start, maxiter=100, em_iter=5, search_reps=0,
                          cov_type="none", disp=False)
    variance = reference.params[-3:] * y.var(ddof=1)
    actual = fit_regimes(y)
    np.testing.assert_allclose(actual.variances, np.sort(variance))
    np.testing.assert_allclose(actual.probabilities,
                               np.asarray(reference.smoothed_marginal_probabilities)[:, np.argsort(variance)])
    np.testing.assert_allclose(actual.probabilities.sum(axis=1), 1)
    assert actual.converged
    assert actual.labels[:200].mean() < actual.labels[-200:].mean()
    actual.probabilities[:] = 0
    np.testing.assert_allclose(fit_regimes(y).probabilities.sum(axis=1), 1)


def test_registry_contract_runtime_and_range(context):
    y = pd.Series(sample_returns(), index=context.inputs["y"].index)
    ctx = replace(context, inputs={"y": y})
    _fit.cache_clear()
    started = perf_counter()
    actual = get("regime_shading").run(ctx)
    # Cold statsmodels fits have taken about four seconds on shared Windows runners.
    assert perf_counter() - started < 5
    assert StudyResult.model_validate_json(actual.model_dump_json(by_alias=True)) == actual
    assert actual.provenance == context.provenance
    assert actual.stats[0].ci is not None
    assert actual.payload.shading[0].from_ == y.index[0].isoformat()
    assert actual.payload.shading[-1].to == y.index[-1].isoformat()
    ctx = replace(ctx, range_to=y.index[-100].isoformat())
    before = get("regime_shading").run(ctx)
    changed = y.copy()
    changed.iloc[-99:] = 1000
    assert get("regime_shading").run(replace(ctx, inputs={"y": changed})) == before


def test_constant_and_short_rejected():
    with pytest.raises(ValueError):
        fit_regimes(np.ones(100))
    with pytest.raises(ValueError):
        fit_regimes(np.arange(30.0))


def test_pre_period_is_filtered_on_strictly_prior_observations(context):
    values = pd.Series(sample_returns(), index=context.inputs["y"].index)
    cutoff = values.index[360]
    cutoffs = pd.Series([cutoff], index=[values.index[363]])
    actual = pre_period_regimes(values, cutoffs)
    prior = values.iloc[:360].to_numpy()
    model = MarkovRegression((prior - prior.mean()) / prior.std(ddof=1), k_regimes=3,
                             trend="n", switching_variance=True)
    start = model.start_params.copy()
    for i, name in enumerate(model.param_names):
        if name.startswith("p["):
            source, target = map(int, name[2:-1].split("->"))
            start[i] = 0.9 if source == target else 0.05
    reference = model.fit(start_params=start, maxiter=400, em_iter=5, search_reps=0,
                          cov_type="none", disp=False)
    order = np.argsort(reference.params[-3:])
    probabilities = np.asarray(reference.filtered_marginal_probabilities)[-1, order]
    assert actual.iloc[0] == STATES[int(probabilities.argmax())]
    changed = values.copy()
    changed.loc[cutoff:] = 1000
    pd.testing.assert_series_equal(pre_period_regimes(changed, cutoffs), actual)
