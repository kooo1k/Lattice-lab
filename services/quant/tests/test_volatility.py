from dataclasses import replace

from arch import arch_model
import numpy as np
import pandas as pd
import pytest
from scipy.stats import tvar

from lattice_quant.registry import get


def test_realized_volatility_matches_independent_estimators(context):
    index = pd.date_range("2024-01-01", periods=125, tz="UTC")
    rng = np.random.default_rng(25)
    close = np.exp(4 + rng.normal(0, .02, len(index)).cumsum())
    open_ = np.r_[close[0], close[:-1]] * np.exp(rng.normal(0, .005, len(index)))
    high = np.maximum(open_, close) * 1.01
    low = np.minimum(open_, close) / 1.01
    inputs = {key: pd.Series(prices, index=index) for key, prices in
              {"open": open_, "high": high, "low": low, "close": close}.items()}
    window = 30
    ctx = replace(context, inputs=inputs, range_from=index[0].isoformat(), range_to=index[-1].isoformat(),
                  params={"asset": "test", "window": window, "estimator": "all"})
    result = get("realized_volatility").run(ctx)
    latest = {row["estimator"]: row for row in result.payload.data["estimates"]}
    np.testing.assert_allclose(latest["close_to_close"]["value"],
                               100 * np.sqrt(tvar(np.log(close[-window:] / close[-window-1:-1]))))
    o, h, lo, c = [values[-window:] for values in (open_, high, low, close)]
    assert latest["parkinson"]["value"] == pytest.approx(
        100 * np.sqrt(np.mean(np.log(h / lo) ** 2) / (4 * np.log(2))))
    assert latest["garman_klass"]["value"] == pytest.approx(
        100 * np.sqrt(np.mean(.5 * np.log(h / lo) ** 2 - (2 * np.log(2) - 1) * np.log(c / o) ** 2)))
    k = .34 / (1.34 + (window + 1) / (window - 1))
    rs = np.mean(np.log(h / c) * np.log(h / o) + np.log(lo / c) * np.log(lo / o))
    assert latest["yang_zhang"]["value"] == pytest.approx(
        100 * np.sqrt(tvar(np.log(o / close[-window-1:-1])) + k * tvar(np.log(c / o)) + (1 - k) * rs))
    assert all(row["ciLow"] < row["ciHigh"] for row in latest.values())


@pytest.mark.parametrize("variant", ["garch", "gjr"])
def test_garch_parameters_residuals_and_variance_match_arch(context, variant):
    rng = np.random.default_rng(17)
    innovations = rng.standard_normal(501)
    returns, variance = np.zeros(len(innovations)), .8
    for i in range(1, len(returns)):
        variance = .08 + (.09 + .07 * (returns[i-1] < 0)) * returns[i-1] ** 2 + .77 * variance
        returns[i] = np.sqrt(variance) * innovations[i]
    dates = pd.date_range("2024-01-01", periods=len(returns), tz="UTC")
    close = pd.Series(100 * np.exp(np.cumsum(returns) / 100), index=dates)
    ctx = replace(context, inputs={"close": close}, range_from=dates[0].isoformat(), range_to=dates[-1].isoformat(),
                  params={"asset": "test", "model": variant, "horizon": 5})
    data = get("garch").run(ctx).payload.data
    reference = arch_model(np.diff(np.log(close)) * 100, mean="Constant", vol="GARCH", p=1, q=1,
                           o=int(variant == "gjr"), dist="normal", rescale=False).fit(disp="off", cov_type="robust")
    for row in data["parameters"]:
        assert row["estimate"] == pytest.approx(reference.params[row["parameter"]], abs=2e-5)
        assert [row["low"], row["high"]] == pytest.approx(reference.conf_int().loc[row["parameter"]], abs=2e-5)
    expected = reference.forecast(horizon=5, method="analytic", reindex=False).variance.iloc[-1]
    assert [row["volatility"] ** 2 for row in data["forecast"]] == pytest.approx(expected, abs=2e-5)
    assert [row["value"] for row in data["standardizedResiduals"]] == pytest.approx(reference.std_resid, abs=2e-5)
    assert data["forecast"][-1]["ciLow"] < data["forecast"][-1]["ciHigh"]
