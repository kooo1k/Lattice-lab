from dataclasses import replace
from time import perf_counter

import numpy as np
import pandas as pd
import pytest
import statsmodels.api as sm
from lattice_contracts.models import StudyResult
from statsmodels.stats.multitest import multipletests

from lattice_quant.exposure import fit_exposure
from lattice_quant.registry import get


def sample(context):
    rng = np.random.default_rng(82)
    factors = pd.DataFrame(rng.normal(size=(730, 3)), index=context.inputs["x"].index, columns=["market", "rates", "liquidity"])
    y = pd.Series(0.001 + factors.to_numpy() @ [0.7, -0.4, 0.2] + rng.normal(scale=0.4, size=730),
                  index=factors.index, name="portfolio")
    return y, factors


def test_statsmodels_hac_joint_and_fdr_reference(context):
    y, factors = sample(context)
    actual = fit_exposure(y.to_numpy(), factors)
    lags = int(np.floor(4 * (len(y) / 100) ** (2 / 9)))
    reference = sm.OLS(y.to_numpy(), sm.add_constant(factors).to_numpy()).fit(
        cov_type="HAC", cov_kwds={"maxlags": lags, "use_correction": True}, use_t=False)
    np.testing.assert_allclose(actual.coefficients, reference.params)
    np.testing.assert_allclose(actual.covariance, reference.cov_params())
    np.testing.assert_allclose(actual.ci, reference.conf_int())
    np.testing.assert_allclose(actual.p, reference.pvalues)
    np.testing.assert_allclose(actual.q, multipletests(reference.pvalues[1:], method="fdr_bh")[1])
    joint = reference.wald_test(np.column_stack([np.zeros(3), np.eye(3)]), use_f=False, scalar=True)
    assert actual.joint_p == pytest.approx(joint.pvalue)
    np.testing.assert_allclose(actual.fitted + actual.residuals, y)


def test_registry_range_contract_and_runtime(context):
    y, factors = sample(context)
    inputs = {"portfolio": y, **{name: factors[name] for name in factors}}
    ctx = replace(context, inputs=inputs, params={"y": "portfolio"})
    start = perf_counter()
    actual = get("portfolio_exposure").run(ctx)
    assert perf_counter() - start < 2
    assert StudyResult.model_validate_json(actual.model_dump_json(by_alias=True)) == actual
    assert actual.provenance == context.provenance
    cutoff = replace(ctx, range_to=y.index[-100].isoformat())
    before = get("portfolio_exposure").run(cutoff)
    changed = {name: series.copy() for name, series in inputs.items()}
    for series in changed.values():
        series.iloc[-99:] += 10000
    assert get("portfolio_exposure").run(replace(cutoff, inputs=changed)) == before


def test_collinearity_and_nonfinite_rejected(context):
    y, factors = sample(context)
    factors["duplicate"] = factors.market
    with pytest.raises(ValueError, match="singular"):
        fit_exposure(y.to_numpy(), factors)
    with pytest.raises(ValueError):
        fit_exposure(np.ones(20), factors.iloc[:20])
