"""QE-21 Kalman beta against statsmodels: the same state-space model as a statsmodels MLEModel gives the same
log-likelihood, filtered states and variances; the rolling comparison is statsmodels RollingOLS."""
import numpy as np
import pandas as pd
import pytest
import statsmodels.api as sm
from lattice_contracts.models import StudyResult
from lattice_quant.kalman_beta import BURN, DIFFUSE, fit, kalman_filter
from lattice_quant.registry import ModelContext, get


class TVP(sm.tsa.statespace.MLEModel):
    """Reference: y_t = a + b_t x_t + e_t, b_t random walk, a fixed."""

    def __init__(self, y, x):
        super().__init__(y, k_states=2, k_posdef=1, initialization="approximate_diffuse",
                         initial_variance=DIFFUSE, loglikelihood_burn=BURN)
        self.ssm["design"] = np.column_stack([np.ones(len(x)), x]).T[None, :, :]
        self.ssm["transition"] = np.eye(2)
        self.ssm["selection"] = np.array([[0.0], [1.0]])

    def update(self, params, **kwargs):
        self.ssm["obs_cov", 0, 0] = params[0]
        self.ssm["state_cov", 0, 0] = params[1]


def _data(n=400, drift=0.05, seed=1):
    rng = np.random.default_rng(seed)
    x = rng.normal(0, 1, n)
    b = 0.5 + np.cumsum(rng.normal(0, drift, n))
    y = 0.2 + b * x + rng.normal(0, 0.8, n)
    return y, x, b


def test_filter_matches_statsmodels_state_space():
    y, x, _ = _data()
    ref = TVP(y, x).filter([0.6, 0.003])
    mine = kalman_filter(y, x, 0.6, 0.003)
    assert mine["loglik"] == pytest.approx(ref.llf, rel=1e-6)
    np.testing.assert_allclose(mine["states"][BURN:], ref.filtered_state.T[BURN:], rtol=1e-5, atol=1e-7)
    np.testing.assert_allclose(mine["covs"][BURN:, 1, 1], ref.filtered_state_cov[1, 1, BURN:], rtol=1e-5)


def test_mle_matches_statsmodels_fit_and_finds_moving_beta():
    y, x, b = _data()
    est = fit(y, x)
    ref = TVP(y, x).fit(start_params=[np.var(y) / 2, 1e-3], disp=False, method="nm", maxiter=4000)
    assert est["loglik"] >= ref.llf - 1e-3
    assert est["var_e"] == pytest.approx(ref.params[0], rel=0.05)
    assert est["var_n"] == pytest.approx(ref.params[1], rel=0.2)
    assert est["p"] < 0.01
    # The filtered beta tracks the true path.
    out = kalman_filter(y, x, est["var_e"], est["var_n"])
    assert np.corrcoef(out["states"][50:, 1], b[50:])[0, 1] > 0.9


def test_constant_beta_is_not_flagged():
    rng = np.random.default_rng(2)
    x = rng.normal(0, 1, 400)
    y = 0.1 + 0.7 * x + rng.normal(0, 1, 400)
    est = fit(y, x)
    assert est["p"] > 0.05
    assert est["var_n"] < 1e-3


def test_study_pane_has_kalman_band_and_rolling_line():
    y, x, _ = _data(n=300)
    index = pd.date_range("2024-01-01", periods=300, tz="UTC")
    ctx = ModelContext(inputs={"x": pd.Series(x, index=index), "y": pd.Series(y, index=index)}, params={"window": 60},
                       range_from=index[0].isoformat(), range_to=index[-1].isoformat())
    res = StudyResult.model_validate(get("kalman_beta").run(ctx).model_dump(by_alias=True))
    kal, roll = res.payload.lines
    assert kal.band is not None and len(kal.band.lo) == len(kal.points) == len(roll.points) == 300 - 59
    assert all(lo[1] <= p[1] <= hi[1] for lo, p, hi in zip(kal.band.lo, kal.points, kal.band.hi))
    ref = sm.regression.rolling.RollingOLS(y, sm.add_constant(x), window=60).fit().params[:, 1]
    assert roll.points[-1][1] == pytest.approx(ref[-1])
    assert res.verdict == "significant" and res.params["evidenceNote"]
