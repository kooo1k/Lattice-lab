"""QE-23 VAR impulse responses against statsmodels: lag selection, orthogonalized responses, Granger F-tests,
and bootstrap bands compared with statsmodels' asymptotic standard errors on a known VAR."""
import numpy as np
import pandas as pd
import pytest
from lattice_contracts.models import StudyResult
from lattice_quant.registry import ModelContext, get
from lattice_quant.var_irf import _ols_var, bootstrap_bands, orth_irf, select_lag
from statsmodels.tsa.api import VAR

A1 = np.array([[0.4, 0.0], [0.3, 0.2]])  # x leads y; y does not lead x


def _sim(n=800, seed=1):
    rng = np.random.default_rng(seed)
    z = np.zeros((n, 2))
    chol = np.array([[1.0, 0.0], [0.4, 0.9]])
    for t in range(1, n):
        z[t] = A1 @ z[t - 1] + chol @ rng.normal(size=2)
    return z


def test_lag_selection_and_point_irf_match_statsmodels():
    z = _sim()
    assert select_lag(z, 8, "bic") == max(VAR(z).select_order(8, trend="c").selected_orders["bic"], 1)
    lag = select_lag(z, 8, "aic")
    res = VAR(z).fit(lag, trend="c")
    coefs, resid = _ols_var(z, lag)
    np.testing.assert_allclose(coefs, res.params, rtol=1e-8, atol=1e-10)
    sigma = resid.T @ resid / (len(resid) - coefs.shape[0])
    np.testing.assert_allclose(sigma, res.sigma_u, rtol=1e-8)
    np.testing.assert_allclose(orth_irf(coefs, sigma, 2, lag, 10), res.irf(10).orth_irfs, rtol=1e-7, atol=1e-10)


def test_bootstrap_bands_cover_truth_and_agree_with_asymptotic_errors():
    z = _sim(n=1000)
    res = VAR(z).fit(1, trend="c")
    lo, hi = bootstrap_bands(z, 1, reps=400)
    point = res.irf(10).orth_irfs
    assert np.all(lo <= point + 1e-9) and np.all(point <= hi + 1e-9)
    # Width against statsmodels' asymptotic standard errors (delta method) at the first periods.
    se = res.irf(10).stderr(orth=True)
    width = (hi - lo) / (2 * 1.96)
    ratio = width[1:4] / se[1:4]
    assert np.all((ratio > 0.6) & (ratio < 1.6))
    # x -> y response at period 1 is clearly positive; y -> x is not.
    assert lo[1, 1, 0] > 0
    assert lo[1, 0, 1] < 0 < hi[1, 0, 1]


def test_study_granger_summary_matches_statsmodels_and_is_corrected():
    z = _sim(n=600, seed=3)
    index = pd.date_range("2024-01-01", periods=len(z), tz="UTC")
    ctx = ModelContext(inputs={"x": pd.Series(z[:, 0], index=index), "y": pd.Series(z[:, 1], index=index)},
                       params={"maxlags": 5, "ic": "bic"}, range_from=index[0].isoformat(),
                       range_to=index[-1].isoformat())
    res = StudyResult.model_validate(get("var_irf").run(ctx).model_dump(by_alias=True))
    data = res.payload.data
    fitted = VAR(z).fit(int(res.params["lag"]), trend="c")
    ref = fitted.test_causality(1, [0], kind="f")
    xy = next(s for s in res.stats if s.name == "x helps forecast y (Granger F)")
    assert xy.value == pytest.approx(ref.test_statistic) and xy.p == pytest.approx(ref.pvalue)
    assert all(s.q >= s.p for s in res.stats if s.p is not None)
    assert res.verdict == "significant"
    assert data["horizons"] == list(range(1, 11)) and len(data["responses"]) == 4
    r = next(r for r in data["responses"] if r["impulse"] == "x" and r["response"] == "y")
    assert all(lo <= p <= hi for lo, p, hi in zip(r["lo"], r["point"], r["hi"]))


def test_refuses_bad_criterion_and_short_samples():
    z = _sim(n=100)
    index = pd.date_range("2024-01-01", periods=len(z), tz="UTC")
    inputs = {"x": pd.Series(z[:, 0], index=index), "y": pd.Series(z[:, 1], index=index)}
    with pytest.raises(ValueError, match="ic must"):
        get("var_irf").run(ModelContext(inputs=inputs, params={"ic": "xyz", "maxlags": 2},
                                        range_from=index[0].isoformat(), range_to=index[-1].isoformat()))
    with pytest.raises(ValueError, match="insufficient_data"):
        get("var_irf").run(ModelContext(inputs=inputs, params={"maxlags": 8}, range_from=index[0].isoformat(),
                                        range_to=index[-1].isoformat()))
