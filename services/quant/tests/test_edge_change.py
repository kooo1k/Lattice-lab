import numpy as np
import pandas as pd
import pytest
import statsmodels.api as sm

from lattice_quant.registry import ModelContext, get


@pytest.mark.parametrize(("first", "last", "status"), [
    (0, .9, "new"), (.9, 0, "broken"), (.5, 1.2, "strengthened"),
    (1.2, .5, "weakened"), (.9, .9, "unchanged"),
])
def test_beta_change_matches_hac_interaction(first, last, status):
    window = 60
    rng = np.random.default_rng(8)
    x = rng.normal(size=2 * window)
    recent = np.arange(len(x)) >= window
    y = x * np.where(recent, last, first) + rng.normal(scale=.12, size=len(x))
    dates = pd.date_range("2026-01-01", periods=len(x), tz="UTC")
    ctx = ModelContext({"a": pd.Series(x, dates), "b": pd.Series(y, dates)},
                       {"x": "a", "y": "b", "window": window}, dates[0].isoformat(), dates[-1].isoformat())
    result = get("edge_change").run(ctx)
    latest = result.payload.data["latest"]
    lags = int(np.floor(4 * (len(x) / 100) ** (2 / 9)))
    design = np.column_stack([np.ones(len(x)), x, recent, recent * x])
    reference = sm.OLS(y, design).fit(cov_type="HAC", cov_kwds={"maxlags": lags, "use_correction": True}, use_t=False)
    assert latest["change"] == pytest.approx(reference.params[-1])
    assert latest["ci"] == pytest.approx(reference.conf_int()[-1])
    assert latest["p"] == pytest.approx(reference.pvalues[-1])
    assert latest["status"] == status
    assert latest["previous"]["to"] < latest["current"]["from"]


def test_correlation_change_uses_causally_ordered_windows():
    rng = np.random.default_rng(9)
    x = rng.normal(size=100)
    y = x * np.repeat([.1, .9], 50) + rng.normal(scale=.25, size=100)
    dates = pd.date_range("2026-01-01", periods=100, tz="UTC")
    ctx = ModelContext({"a": pd.Series(x, dates), "b": pd.Series(y, dates)},
                       {"x": "a", "y": "b", "metric": "correlation", "window": 50},
                       dates[0].isoformat(), dates[-1].isoformat())
    latest = get("edge_change").run(ctx).payload.data["latest"]
    assert latest["previous"]["estimate"] == pytest.approx(np.corrcoef(x[:50], y[:50])[0, 1])
    assert latest["current"]["estimate"] == pytest.approx(np.corrcoef(x[50:], y[50:])[0, 1])
