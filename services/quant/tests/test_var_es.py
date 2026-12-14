"""QE-11 VaR/ES against reference libraries: arch (GARCH volatility), scipy (binomial and G-test likelihood ratios),
numpy (quantiles), and coverage behaviour on simulated returns."""
import json

import numpy as np
import pandas as pd
import pytest
from arch import arch_model
from lattice_contracts.models import StudyResult
from lattice_quant.registry import ModelContext, get
from lattice_quant.var_es import backtest, christoffersen, filtered, garch_fit, garch_sigma, historical, kupiec
from scipy.stats import binom, chi2, chi2_contingency


def test_historical_matches_numpy_quantile_and_tail_mean():
    r = np.random.default_rng(1).standard_t(4, 500)
    var, es = historical(r, 0.99)
    losses = -r
    assert var == pytest.approx(np.quantile(losses, 0.99))
    assert es == pytest.approx(losses[losses >= np.quantile(losses, 0.99)].mean())
    assert es >= var


def test_garch_sigma_matches_arch_conditional_volatility():
    rng = np.random.default_rng(2)
    r = rng.normal(0, 1.5, 600)
    res = arch_model(r, mean="Constant", vol="GARCH", p=1, q=1, dist="normal", rescale=False).fit(disp="off")
    assert garch_fit(r)["mu"] == pytest.approx(res.params["mu"], rel=1e-4)
    p = res.params
    params = {"mu": p["mu"], "omega": p["omega"], "alpha": p["alpha[1]"], "beta": p["beta[1]"]}
    sigma = garch_sigma(r, params)
    np.testing.assert_allclose(sigma[:-1], res.conditional_volatility, rtol=1e-8)
    # The one-step forecast equals arch's horizon-1 variance forecast.
    forecast = res.forecast(horizon=1, reindex=False).variance.to_numpy()[-1, 0]
    assert sigma[-1] ** 2 == pytest.approx(forecast, rel=1e-8)


def test_filtered_var_scales_with_forecast_volatility():
    r = np.random.default_rng(3).normal(0, 1, 500)
    params = garch_fit(r)
    var, es = filtered(r, 0.99, params)
    sigma = garch_sigma(r, params)
    z = (r - params["mu"]) / sigma[:-1]
    assert var == pytest.approx(-params["mu"] + sigma[-1] * np.quantile(-z, 0.99))
    assert es >= var


@pytest.mark.parametrize("x", [0, 3, 10, 25])
def test_kupiec_equals_binomial_likelihood_ratio(x):
    n, p = 500, 0.01
    hits = np.zeros(n, dtype=bool)
    hits[:x] = True
    lr, pval = kupiec(hits, 0.99)
    ref = 2 * (binom.logpmf(x, n, x / n) - binom.logpmf(x, n, p))
    assert lr == pytest.approx(ref, abs=1e-9)
    assert pval == pytest.approx(chi2.sf(ref, 1))


def test_christoffersen_equals_g_test_on_transition_table():
    hits = np.random.default_rng(4).random(800) < 0.08
    hits[100:106] = True  # a cluster
    lr, pval = christoffersen(hits)
    prev, cur = hits[:-1].astype(int), hits[1:].astype(int)
    table = np.array([[np.sum((prev == a) & (cur == b)) for b in (0, 1)] for a in (0, 1)])
    g, gp, _, _ = chi2_contingency(table, correction=False, lambda_="log-likelihood")
    assert lr == pytest.approx(g, rel=1e-9)
    assert pval == pytest.approx(gp, rel=1e-9)


def test_coverage_holds_for_iid_normal_and_fails_when_volatility_jumps():
    rng = np.random.default_rng(5)
    calm = rng.normal(0, 1, 700)
    ok = backtest(calm, 250)
    assert all(b.conditional[1] > 0.01 for b in ok)
    shocked = np.concatenate([rng.normal(0, 0.5, 400), rng.normal(0, 3, 300)])
    bad = next(b for b in backtest(shocked, 250) if b.method == "historical" and b.level == 0.99)
    assert bad.hits.mean() > 0.03
    assert bad.conditional[1] < 0.01


def test_study_result_shape_and_verdict():
    rng = np.random.default_rng(6)
    index = pd.date_range("2024-01-01", periods=520, tz="UTC")
    ctx = ModelContext(inputs={"btc": pd.Series(rng.normal(0, 2, len(index)), index=index)},
                       params={"y": "btc", "window": 250}, range_from=index[0].isoformat(),
                       range_to=index[-1].isoformat())
    res = StudyResult.model_validate(get("var_es").run(ctx).model_dump(by_alias=True))
    assert res.verdict in ("passes", "fails")
    data = res.payload.data
    assert len(data["rows"]) == 4 and len(data["current"]) == 4
    assert len(data["dates"]) == len(data["losses"]) == 520 - 250
    assert {f["method"] for f in data["forecasts"]} == {"historical", "filtered"}
    cov = [s for s in res.stats if s.name.endswith("conditional coverage LR")]
    assert len(cov) == 4 and all(s.q is not None and s.q >= s.p for s in cov)
    note = json.loads(res.params["evidenceNote"])
    assert note["sampleSize"] == 270
    assert res.params["label"]


def test_study_refuses_short_samples():
    index = pd.date_range("2024-01-01", periods=200, tz="UTC")
    ctx = ModelContext(inputs={"btc": pd.Series(np.zeros(200) + np.arange(200) % 3, index=index)},
                       params={"y": "btc", "window": 250}, range_from=index[0].isoformat(),
                       range_to=index[-1].isoformat())
    with pytest.raises(ValueError, match="insufficient_data"):
        get("var_es").run(ctx)
