import numpy as np
import pandas as pd
import pytest
from scipy.stats import mannwhitneyu

from lattice_quant.registry import ModelContext, get
from lattice_quant.stress_replay import drawdown_episodes


def test_portfolio_stress_weights_losses_and_contributors():
    rng = np.random.default_rng(16)
    benchmark = rng.normal(.02, 1, 160)
    benchmark[65:80] -= 3
    returns = np.column_stack([benchmark + rng.normal(0, .4, len(benchmark)),
                               .3 * benchmark + rng.normal(0, .15, len(benchmark))])
    dates = pd.date_range("2026-01-01", periods=len(benchmark), tz="UTC")
    inputs = {name: pd.Series(values, dates) for name, values in zip(("btc", "a", "b"), [benchmark, *returns.T], strict=True)}
    ctx = ModelContext(inputs, {"x": "btc", "windows": 1, "holdingValues": {"a": 750, "b": 250},
                                "portfolioValue": 1200, "excludedHoldings": [{"instrumentId": "c"}]},
                       dates[0].isoformat(), dates[-1].isoformat())
    result = get("portfolio_stress").run(ctx)
    data = result.payload.data
    episode = next(e for e in drawdown_episodes(benchmark) if e.trough - e.peak >= 2)
    mask = (np.arange(len(dates)) >= episode.peak) & (np.arange(len(dates)) < episode.trough)
    daily = 100 * (np.exp(returns / 100) - 1) @ np.array([.75, .25])
    expected_losses = -np.sum((np.exp(returns[mask].sum(axis=0) / 100) - 1) * [750, 250])
    assert data["lossDistribution"]["stress"]["p95"] == pytest.approx(np.quantile(-daily[mask], .95))
    assert sum(row["lossContributionUsd"] for row in data["windows"][0]["topContributors"]) == pytest.approx(expected_losses)
    assert data["topContributors"][0]["instrumentId"] == "a"
    assert result.stats[0].p == pytest.approx(mannwhitneyu(daily[mask], daily[~mask], alternative="less").pvalue)
    assert data["pricedCoverage"] == pytest.approx(1000 / 1200)
    assert result.verdict == "conditional"
