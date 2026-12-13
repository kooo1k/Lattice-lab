from dataclasses import replace

from arch.bootstrap import StationaryBootstrap
import numpy as np
import pandas as pd
import pytest
import statsmodels.api as sm
from scipy.stats import binomtest, norm
from statsmodels.stats.proportion import proportion_confint

from lattice_quant.registry import get
from lattice_quant.signal_backtest import _verdict, deflated_sharpe, walk_forward


def sample():
    rng = np.random.default_rng(73)
    entries = pd.date_range("2024-01-01", periods=100, tz="UTC")
    x = rng.normal(size=len(entries))
    return pd.DataFrame({"signal": x, "gross_return": 0.002 + 0.01 * x + rng.normal(0, 0.004, len(x)),
                         "signal_at": entries - pd.Timedelta(hours=1), "exit_at": entries + pd.Timedelta(hours=12)},
                        index=entries)


def test_walk_forward_matches_expanding_ols_and_excludes_future_returns():
    frame = sample()
    forecasts = walk_forward(frame, 20)
    for item in forecasts:
        history = frame.loc[frame.exit_at < item.entry]
        fit = sm.OLS(history.gross_return, sm.add_constant(history.signal)).fit()
        assert item.predicted == pytest.approx(fit.predict([1, frame.at[item.entry, "signal"]])[0])
        assert item.train_through < item.entry and item.known < item.entry
    changed = frame.copy()
    changed.iloc[-10:, changed.columns.get_loc("gross_return")] = 0.5
    assert walk_forward(changed, 20)[:-10] == forecasts[:-10]
    changed.loc[changed.index[-1], "signal_at"] = changed.index[-1]
    with pytest.raises(ValueError, match="Look-ahead"):
        walk_forward(changed, 20)


def test_equity_costs_and_uncertainty_match_reference(context):
    frame = sample()
    cost = {"kind": "constant_product", "pool": "synthetic sample", "reserveUsd": 1_000_000,
            "fee": 0.0005, "asOf": "2023-12-31T12:00:00Z"}
    ctx = replace(context, inputs={name: frame[name] for name in frame},
                  params={"trainSize": 20, "capitalUsd": 1000, "executionCost": cost})
    result = get("signal_backtest").run(ctx)
    data = result.payload.data
    assert data["heldOut"] == 80
    assert data["sensitivity"][0]["totalReturnPct"] > data["totalReturnPct"] > data["sensitivity"][2]["totalReturnPct"]
    trade = data["trades"][0]
    amount, fee, reserve = trade["notionalUsd"], cost["fee"], cost["reserveUsd"]
    gross = amount * (1 + trade["grossReturnPct"] / 100)
    received = gross * (1 - fee) / (1 + amount * (1 - fee) / reserve)
    net = received * (1 - fee) / (1 + received * (1 - fee) / reserve) - amount
    assert trade["pnlUsd"] == pytest.approx(net)
    equity = np.array([row["equity"] for row in data["equity"]])
    returns = equity[1:] / equity[:-1] - 1

    def sharpe(x):
        return np.sqrt(365) * np.mean(x) / np.std(x, ddof=1)

    reference = StationaryBootstrap(5, returns, seed=0).conf_int(sharpe, reps=399, method="percentile")
    assert data["sharpe"] == pytest.approx(sharpe(returns))
    assert data["sharpeCi"] == pytest.approx(reference[:, 0])
    wins = sum(row["pnlUsd"] > 0 for row in data["trades"])
    assert data["hitRateCi"] == pytest.approx(proportion_confint(wins, len(data["trades"]), method="wilson"))
    np.testing.assert_allclose([row["value"] for row in data["drawdown"]], 100 * (equity / np.maximum.accumulate(equity) - 1))
    future_cost = {**cost, "asOf": "2024-03-01T00:00:00Z"}
    with pytest.raises(ValueError, match="Look-ahead: pool costs"):
        get("signal_backtest").run(replace(ctx, params={**ctx.params, "executionCost": future_cost}))
    future_fee = {**cost, "feeAsOf": future_cost["asOf"]}
    with pytest.raises(ValueError, match="Look-ahead: pool costs"):
        get("signal_backtest").run(replace(ctx, params={**ctx.params, "executionCost": future_fee}))
    unknown = {**future_cost, "feeKnown": False, "feeReason": "Test fee lookup unavailable"}
    with pytest.raises(ValueError, match="pool fee unknown. Test fee lookup unavailable"):
        get("signal_backtest").run(replace(ctx, params={**ctx.params, "cadence": "weekly", "executionCost": unknown}))

    scenario = get("signal_backtest").run(replace(ctx, params={**ctx.params, "cadence": "weekly",
                                                                "executionCost": future_cost}))
    data = scenario.payload.data
    assert scenario.verdict == "significant" and data["fixedCostBps"] is None and data["costAsOf"] is None
    assert data["feeBps"] == 5 and data["impactAllowanceSource"] == "measured"
    assert "measured on 2024-03-01, applied to the whole history because no earlier calibration exists" in data["costBasis"]
    assert "before the first held-out entry" in data["costFallbackReason"]
    first = data["trades"][0]
    assert first["entryCostUsd"] == pytest.approx(first["notionalUsd"] * (5 + first["entryImpactBps"]) / 10_000)
    equity = np.array([row["equity"] for row in data["equity"]])
    weekly_returns = equity[1:] / equity[:-1] - 1
    ref = StationaryBootstrap(3, weekly_returns, seed=0).conf_int(
        lambda r: 100 * (np.prod(1 + r) - 1), reps=399, method="percentile")
    assert data["totalReturnCi"] == pytest.approx(ref[:, 0])
    mc = data["monteCarlo"]
    assert mc["paths"] == 2000 and mc["blockLengthWeeks"] == 3
    bootstrap = StationaryBootstrap(3, weekly_returns, seed=25)
    growth = bootstrap.apply(lambda r: np.cumprod(1 + r), reps=2000)
    reference = np.column_stack([np.ones(2000), growth])
    expected = np.quantile(reference * equity[0], [.05, .25, .5, .75, .95], axis=0).T
    fields = ["p05", "p25", "median", "p75", "p95"]
    np.testing.assert_allclose([[row[name] for name in fields] for row in mc["equityFan"]], expected)
    assert [row["date"] for row in mc["equityFan"]] == [row["date"] for row in data["equity"]]
    losses = np.count_nonzero(reference[:, -1] < 1)
    assert mc["lossProbability"] == losses / 2000
    assert mc["lossProbabilityCi"] == pytest.approx(binomtest(losses, 2000).proportion_ci(method="wilson"))
    max_drawdowns = 100 * (1 - reference / np.maximum.accumulate(reference, axis=1)).max(axis=1)
    np.testing.assert_allclose(mc["maxDrawdownPct"]["samples"], np.sort(max_drawdowns), atol=1e-11)


def test_deflated_sharpe_penalizes_the_actual_number_of_trials():
    sr, n, count = 0.2, 70, 15
    threshold = ((1 - np.euler_gamma) * norm.ppf(1 - 1 / count)
                 + np.euler_gamma * norm.ppf(1 - 1 / (count * np.e))) / np.sqrt(n - 1)
    expected = norm.cdf((sr - threshold) * np.sqrt((n - 1) / (1 + sr * sr / 2)))
    actual = deflated_sharpe(sr, n, 0, 0, count)
    assert actual == pytest.approx(expected)
    assert actual < deflated_sharpe(sr, n, 0, 0, 1)


@pytest.mark.parametrize(("gross", "net", "sharpe", "verdict", "direction", "finding"), [
    ((1, 2), (-2, -1), (-1, 1), "conditional", None, "edge before costs; significantly loses after costs"),
    ((1, 2), (-1, 1), (1, 2), "conditional", None, "edge before costs; not distinguishable from zero after costs"),
    ((-1, 2), (1, 2), (-1, 1), "not_significant", None, "The results after costs do not show a clear gain or loss."),
    ((1, 2), (1, 2), (1, 2), "significant", "positive", "the strategy makes money"),
    ((-1, 1), (-2, -1), (-2, -1), "significant", "negative",
     "no edge before costs; the loss comes mainly from trading costs"),
    ((-1, 1), (-2, -1), (-2, 1), "not_significant", None,
     "no edge before costs; the loss comes mainly from trading costs"),
])
def test_backtest_verdict_rules(gross, net, sharpe, verdict, direction, finding):
    assert _verdict(gross, net, sharpe, held_out=30, round_trips=20) == (verdict, direction, finding)


@pytest.mark.parametrize(("held_out", "round_trips"), [(29, 20), (30, 19)])
def test_backtest_verdict_requires_enough_periods_and_round_trips(held_out, round_trips):
    assert _verdict((1, 2), (1, 2), (1, 2), held_out=held_out, round_trips=round_trips) == (
        "conditional", None, f"too few held-out periods for a firm verdict (n = {held_out})")


def test_detected_break_reports_intervals_when_both_sides_have_enough_trades(context):
    frame = sample()
    split_date = frame.exit_at.iloc[60]
    cost = {"kind": "constant_product", "pool": "sample", "reserveUsd": 1_000_000,
            "fee": 0.0005, "asOf": "2023-12-31T12:00:00Z"}
    ctx = replace(context, inputs={name: frame[name] for name in frame},
                  params={"trainSize": 20, "capitalUsd": 1000, "executionCost": cost,
                          "weekendBreak": {"date": split_date.isoformat(), "p": .01}})
    data = get("signal_backtest").run(ctx).payload.data
    split = data["breakSplit"]
    assert split["sufficient"] and split["date"] == split_date.isoformat()
    equity = [point["equity"] for point in data["equity"]]
    for side, expected_return in (("before", equity[40] / equity[0] - 1),
                                  ("after", equity[-1] / equity[40] - 1)):
        stats = split[side]
        assert stats["observations"] == 40 and stats["trades"] >= 10
        assert stats["totalReturnPct"] == pytest.approx(100 * expected_return)
        assert all(stats[key][0] <= stats[key][1] for key in ("totalReturnCi", "sharpeCi", "hitRateCi"))
