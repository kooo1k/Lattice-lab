from dataclasses import replace
from time import perf_counter

import numpy as np
import pandas as pd
import pytest
import statsmodels.api as sm
from lattice_contracts.models import StudyResult
from scipy.stats import norm

from lattice_quant.registry import get


def sample(context):
    rng = np.random.default_rng(71)
    index = context.inputs["x"].index
    factors = pd.DataFrame(rng.normal(size=(len(index), 2)), index=index, columns=["market", "rates"])
    y = pd.Series(0.01 + factors.to_numpy() @ [0.8, -0.4] + rng.normal(scale=0.3, size=len(index)),
                  index=index, name="portfolio")
    ctx = replace(context, inputs={"portfolio": y, **{name: factors[name] for name in factors}},
                  params={"y": "portfolio", "event_from": index[-5].isoformat(), "event_to": index[-2].isoformat()})
    return ctx, y, factors


def test_pre_event_statsmodels_contributions_and_covariance(context):
    ctx, y, factors = sample(context)
    actual = get("move_decomposition").run(ctx)
    cutoff = len(y) - 5
    lags = int(np.floor(4 * (cutoff / 100) ** (2 / 9)))
    fit = sm.OLS(y.iloc[:cutoff].to_numpy(), sm.add_constant(factors.iloc[:cutoff]).to_numpy()).fit(
        cov_type="HAC", cov_kwds={"maxlags": lags, "use_correction": True}, use_t=False)
    event_x, event_y = factors.iloc[-5:-1], y.iloc[-5:-1]
    gradient = np.r_[len(event_x), event_x.sum().to_numpy()]
    explained = float(gradient @ fit.params)
    variance = float(gradient @ fit.cov_params() @ gradient)
    assert actual.stats[0].value == pytest.approx(event_y.sum())
    assert actual.stats[1].value == pytest.approx(explained)
    np.testing.assert_allclose(actual.stats[1].ci, explained + norm.ppf(0.975) * np.sqrt(variance) * np.array([-1, 1]))
    assert sum(row[1] for row in actual.payload.data["rows"]) == pytest.approx(event_y.sum())
    assert actual.params["training_observations"] == cutoff


def test_future_and_event_target_do_not_leak_into_exposures(context):
    ctx, y, _ = sample(context)
    original = get("move_decomposition").run(ctx)
    changed = {key: series.copy() for key, series in ctx.inputs.items()}
    for series in changed.values():
        series.iloc[-1] += 1000
    assert get("move_decomposition").run(replace(ctx, inputs=changed)) == original
    changed = {key: series.copy() for key, series in ctx.inputs.items()}
    changed["portfolio"].iloc[-5:-1] += 10
    after = get("move_decomposition").run(replace(ctx, inputs=changed))
    assert after.stats[1] == original.stats[1]
    assert after.stats[0].value == pytest.approx(original.stats[0].value + 40)


def test_registered_contract_runtime_and_missing_training(context):
    ctx, y, _ = sample(context)
    started = perf_counter()
    actual = get("move_decomposition").run(ctx)
    assert perf_counter() - started < 2
    assert actual.provenance == context.provenance
    assert StudyResult.model_validate_json(actual.model_dump_json(by_alias=True)) == actual
    params = {**ctx.params, "event_from": y.index[10].isoformat()}
    with pytest.raises(ValueError, match="insufficient_data"):
        get("move_decomposition").run(replace(ctx, params=params))
