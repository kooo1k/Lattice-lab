"""QE-26 stress replays against reference computations: pandas running-maximum drawdowns, compounded simple
returns, numpy quantiles and scipy's Mann-Whitney U."""
import json

import numpy as np
import pandas as pd
import pytest
from lattice_contracts.models import StudyResult
from lattice_quant.registry import ModelContext, get
from lattice_quant.stress_replay import drawdown_episodes, portfolio_daily, replay
from scipy.stats import mannwhitneyu


def _pct_log(simple):
    return 100 * np.log1p(np.asarray(simple, dtype=float))


def test_deepest_episode_matches_pandas_max_drawdown():
    r = np.random.default_rng(1).normal(0, 2, 600)
    eps = drawdown_episodes(r)
    wealth = pd.Series(np.exp(np.concatenate([[0], np.cumsum(r / 100)])))
    dd = wealth / wealth.cummax() - 1
    assert eps[0].depth == pytest.approx(dd.min())
    assert eps[0].trough == int(dd.idxmin())
    assert wealth.iloc[eps[0].peak] == pytest.approx(wealth.iloc[: eps[0].trough + 1].max())
    # Episodes are disjoint and sorted deepest first.
    spans = sorted((e.peak, e.trough) for e in eps)
    assert all(a[1] <= b[0] for a, b in zip(spans, spans[1:]))
    assert [e.depth for e in eps] == sorted(e.depth for e in eps)


def test_known_path_episodes():
    # Up 10%, down 20%, recover to a new high, down 5%.
    simple = [0.10, -0.10, -0.111111, 0.30, -0.05]
    eps = drawdown_episodes(_pct_log(simple))
    assert len(eps) == 2
    assert eps[0].peak == 1 and eps[0].trough == 3
    assert eps[0].depth == pytest.approx(0.9 * 0.888889 - 1, abs=1e-5)
    assert eps[1].peak == 4 and eps[1].depth == pytest.approx(-0.05)


def test_replay_is_buy_and_hold_compounding():
    simple = np.array([[0.02, -0.01], [-0.05, 0.03], [0.01, -0.02]])
    w = np.array([0.6, 0.4])
    out = replay(_pct_log(simple), w, 0, 3)
    value = (np.cumprod(1 + simple, axis=0) @ w)
    assert out["total"] == pytest.approx(100 * (value[-1] - 1))
    path = np.concatenate([[1], value])
    assert out["worstDay"] == pytest.approx(100 * (path[1:] / path[:-1] - 1).min())
    assert out["maxDrawdown"] == pytest.approx(100 * (path / np.maximum.accumulate(path) - 1).min())
    np.testing.assert_allclose(portfolio_daily(_pct_log(simple), w), 100 * simple @ w)


def _ctx(params, n=500, seed=2):
    rng = np.random.default_rng(seed)
    index = pd.date_range("2024-01-01", periods=n, tz="UTC")
    btc = rng.normal(0, 3, n)
    eth = 0.8 * btc + rng.normal(0, 1.5, n)
    gold = rng.normal(0, 1, n)
    inputs = {k: pd.Series(v, index=index) for k, v in {"btc": btc, "eth": eth, "xaut": gold}.items()}
    return ModelContext(inputs=inputs, params=params, range_from=index[0].isoformat(), range_to=index[-1].isoformat())


def test_study_replays_holdings_and_tests_stress_days():
    ctx = _ctx({"x": "btc", "y": "eth", "series": "xaut", "weights": "3,1", "windows": 4})
    res = StudyResult.model_validate(get("stress_replay").run(ctx).model_dump(by_alias=True))
    data = res.payload.data
    assert data["holdings"] == ["eth", "xaut"] and data["weights"] == pytest.approx([0.75, 0.25])
    assert 1 <= len(data["rows"]) <= 4
    assert data["windows"][0]["referenceFall"] <= data["windows"][-1]["referenceFall"]
    # Reproduce the test from the reported windows.
    frame = pd.DataFrame({k: ctx.inputs[k] for k in ("btc", "eth", "xaut")})
    daily = portfolio_daily(frame[["eth", "xaut"]].to_numpy(), np.array([0.75, 0.25]))
    eps = drawdown_episodes(frame["btc"].to_numpy())[:4]
    mask = np.zeros(len(frame), bool)
    for e in eps:
        mask[e.peak:e.trough] = True
    ref = mannwhitneyu(daily[mask], daily[~mask], alternative="less")
    stat = res.stats[0]
    assert stat.value == pytest.approx(ref.statistic) and stat.p == pytest.approx(ref.pvalue)
    assert data["distribution"]["stress"]["p05"] == pytest.approx(np.quantile(daily[mask], 0.05))
    # Correlated with the reference: stress days are worse.
    assert res.verdict == "significant"
    assert json.loads(res.params["evidenceNote"])["sampleSize"] == len(frame)


def test_uncorrelated_holding_is_not_flagged_and_bad_weights_refused():
    res = get("stress_replay").run(_ctx({"x": "btc", "y": "xaut", "windows": 5}, seed=3))
    assert res.verdict in ("not_significant", "weak")
    with pytest.raises(ValueError, match="weights"):
        get("stress_replay").run(_ctx({"x": "btc", "y": "eth", "series": "xaut", "weights": "1"}))
