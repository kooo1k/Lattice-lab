"""Walk-forward long-or-cash signal evaluation with dated execution costs."""
from collections.abc import Callable, Sequence
from dataclasses import dataclass

from arch.bootstrap import StationaryBootstrap
import numpy as np
import pandas as pd
from lattice_contracts.models import Assumption, LensPayload, MethodInfo, Range, Stat, StudyDef, StudyInput, StudyResult
from scipy.stats import kurtosis, norm, skew
from statsmodels.stats.proportion import proportion_confint

from lattice_quant.amm import finite
from lattice_quant.bootstrap import stationary_interval
from lattice_quant.evidence import check, evidence_note
from lattice_quant.execution_cost import fee_rate, fit_execution_cost
from lattice_quant.helpers import positive_integer
from lattice_quant.registry import Model, ModelContext, register
from lattice_quant.study_helpers import VERSION


@dataclass(frozen=True)
class Forecast:
    entry: pd.Timestamp
    exit: pd.Timestamp
    known: pd.Timestamp
    train_through: pd.Timestamp
    predicted: float
    actual: float


def walk_forward(frame: pd.DataFrame, train_size: int) -> list[Forecast]:
    entries = frame.index
    exits, known = pd.DatetimeIndex(frame["exit_at"]), pd.DatetimeIndex(frame["signal_at"])
    if (not isinstance(entries, pd.DatetimeIndex) or any(i.tz is None or i.hasnans for i in (entries, exits, known))
            or not entries.is_monotonic_increasing or not entries.is_unique
            or (known >= entries).any() or (exits <= entries).any() or (exits[:-1] > entries[1:]).any()):
        raise ValueError("Look-ahead or overlapping periods: signals must be known before entry and exits must follow entry")
    x, y = frame["signal"].to_numpy(dtype=float), frame["gross_return"].to_numpy(dtype=float)
    if not np.isfinite([x, y]).all() or (y <= -1).any():
        raise ValueError("Signals and realized returns must be finite, with realized returns above -100%")
    forecasts = []
    for i, n in enumerate(exits.searchsorted(entries, side="left")):
        if n < train_size:
            continue
        train_x, train_y = x[:n], y[:n]
        x_mean, y_mean = train_x.mean(), train_y.mean()
        centered = train_x - x_mean
        variation = centered @ centered
        if variation <= np.finfo(float).eps * (train_x @ train_x):
            continue
        slope = (centered @ (train_y - y_mean)) / variation
        forecasts.append(Forecast(entries[i], exits[i], known[i], exits[n - 1],
                                  float(y_mean + slope * (x[i] - x_mean)), float(y[i])))
    return forecasts


def _simulate(forecasts: list[Forecast], cost_rate: Callable[[float], float], capital: float, fraction: float,
              multiple: int, fee: float, max_notional: float | None = None) -> tuple[list, list[dict], np.ndarray, float]:
    equity, peak, turnover = capital, capital, 0.
    path = [{"date": forecasts[0].entry.isoformat(), "equity": equity, "drawdownPct": 0.}]
    trades, returns = [], []
    for item in forecasts:
        net = 0.
        if item.predicted > 0 and equity > 0:
            amount = equity * fraction
            if max_notional is not None:
                amount = min(amount, max_notional)
            entry_rate = cost_rate(amount)
            entry_cost = amount * min(1., multiple * entry_rate)
            proceeds = (amount - entry_cost) * (1 + item.actual)
            exit_rate = cost_rate(proceeds)
            exit_cost = proceeds * min(1., multiple * exit_rate)
            net = proceeds - exit_cost - amount
            turnover += (amount + proceeds) / equity
            trades.append({"entry": item.entry.isoformat(), "exit": item.exit.isoformat(),
                           "signalAt": item.known.isoformat(), "trainingThrough": item.train_through.isoformat(),
                           "forecastPct": item.predicted * 100, "grossReturnPct": item.actual * 100,
                           "accountSizeUsd": equity, "accountSharePct": 100 * amount / equity,
                           "notionalUsd": amount, "exitNotionalUsd": proceeds, "entryCostUsd": entry_cost,
                           "exitCostUsd": exit_cost, "entryImpactBps": max(0., entry_rate - fee) * 10_000,
                           "exitImpactBps": max(0., exit_rate - fee) * 10_000, "pnlUsd": net,
                           "pnlPerDollarTraded": net / amount if amount else None})
        returns.append(net / equity if equity > 0 else 0.)
        equity = max(0., equity + net)
        peak = max(peak, equity)
        path.append({"date": item.exit.isoformat(), "equity": equity, "drawdownPct": 100 * (equity / peak - 1)})
    return path, trades, np.asarray(returns), turnover


def _sharpe(values: np.ndarray) -> float:
    mean, spread = float(values.mean()), float(values.std(ddof=1))
    return mean / spread if spread > 0 else 0. if mean == 0 else float("nan")


def _return_pct(returns: np.ndarray) -> float:
    return float(100 * (np.prod(1 + returns) - 1))


def _sharpe_ci(returns: np.ndarray, block: int, annual: float) -> tuple[float, float] | None:
    if returns.std(ddof=1) > 0:
        try:
            ci = stationary_interval(returns, _sharpe, block_size=block, reps=399).ci
            return tuple(float(annual * bound) for bound in ci)
        except ValueError:
            pass  # A degenerate resample leaves the interval unavailable.
    return None


def _split_results(forecasts: list[Forecast], trades: list[dict], returns: np.ndarray, break_at: pd.Timestamp,
                   p: float, annual: float, block: int) -> dict:
    before = np.array([item.exit < break_at for item in forecasts])
    before_trades = [trade for trade in trades if pd.Timestamp(trade["exit"]) < break_at]
    groups = {"before": (returns[before], before_trades),
              "after": (returns[~before], [trade for trade in trades if pd.Timestamp(trade["exit"]) >= break_at])}
    sufficient = all(len(part_trades) >= 10 for _, part_trades in groups.values())
    result = {"date": break_at.isoformat(), "p": p, "sufficient": sufficient,
              "text": ("Compare the same strategy before and after the break."
                       if sufficient else "The split is too small to judge.")}
    for name, (values, part_trades) in groups.items():
        part = {"observations": len(values), "trades": len(part_trades)}
        if sufficient:
            wins = sum(trade["pnlUsd"] > 0 for trade in part_trades)
            sr = _sharpe(values)
            part.update(totalReturnPct=_return_pct(values),
                        totalReturnCi=stationary_interval(values, _return_pct, block_size=block, reps=399).ci,
                        sharpe=float(annual * sr) if np.isfinite(sr) else None, sharpeCi=_sharpe_ci(values, block, annual),
                        hitRate=wins / len(part_trades),
                        hitRateCi=tuple(float(x) for x in proportion_confint(wins, len(part_trades), method="wilson")))
        result[name] = part
    return result


def weekly_monte_carlo(returns: np.ndarray, dates: Sequence[str], capital: float) -> dict:
    """Bootstrap net weekly strategy returns, including weeks spent in cash."""
    if len(returns) < 3 or len(dates) != len(returns) + 1:
        raise ValueError("Monte Carlo requires at least three weekly returns and an initial equity date")
    paths, block, seed = 2000, 3, 25
    bootstrap = StationaryBootstrap(block, returns, seed=seed)
    sampled = np.stack([draw[0][0] for draw in bootstrap.bootstrap(paths)])
    values = np.column_stack((np.full(paths, capital), capital * np.cumprod(1 + sampled, axis=1)))
    losses = int(np.count_nonzero(values[:, -1] < capital))
    loss_ci = proportion_confint(losses, paths, method="wilson")
    drawdown = 100 * (1 - values / np.maximum.accumulate(values, axis=1))
    worst = drawdown.max(axis=1)
    percentiles = [5, 25, 50, 75, 95]
    names = ["p05", "p25", "median", "p75", "p95"]
    equity_fan = np.percentile(values, percentiles, axis=0).T
    return {
        "paths": paths, "blockLengthWeeks": block, "seed": seed, "horizonWeeks": len(returns),
        "equityFan": [{"date": date, **dict(zip(names, row.tolist(), strict=True))}
                      for date, row in zip(dates, equity_fan, strict=True)],
        "lossProbability": losses / paths, "lossProbabilityCi": [float(x) for x in loss_ci],
        "maxDrawdownPct": {**dict(zip(names, np.percentile(worst, percentiles).tolist(), strict=True)),
                           "samples": np.sort(worst).tolist()},
        "detail": "Stationary block bootstrap of held-out net weekly returns at 1× costs. The 95% Wilson interval "
                  "measures simulation uncertainty conditional on those returns and the specified cost model.",
    }


def deflated_sharpe(sharpe: float, n: int, skewness: float, excess_kurtosis: float, variants: int) -> float | None:
    variance = 1 - skewness * sharpe + (excess_kurtosis + 2) * sharpe ** 2 / 4
    if n < 3 or not np.isfinite(variance) or variance <= 0:
        return None
    hurdle = 0.
    if variants > 1:
        gamma = np.euler_gamma
        hurdle = ((1 - gamma) * norm.isf(1 / variants) + gamma * norm.isf(1 / (variants * np.e))) / np.sqrt(n - 1)
    return float(norm.cdf((sharpe - hurdle) * np.sqrt((n - 1) / variance)))


MIN_HELD_OUT = 30
MIN_ROUND_TRIPS = 20
COST_DRIVEN_FINDING = "no edge before costs; the loss comes from trading costs"


def _cost_driven(gross_ci: tuple, net_ci: tuple) -> bool:
    return bool(gross_ci[0] <= 0 <= gross_ci[1] and net_ci[1] < 0)


def _per_dollar(trades: list[dict]) -> dict:
    traded = sum(trade["notionalUsd"] for trade in trades)
    pnl = sum(trade["pnlUsd"] for trade in trades)
    return {"entryNotionalTradedUsd": traded, "pnlPerDollarTraded": pnl / traded if traded else None}


def _verdict(gross: tuple[float, float], net: tuple[float, float], sharpe: tuple[float, float] | None,
             *, held_out: int, round_trips: int) -> tuple[str, str | None, str]:
    if held_out < MIN_HELD_OUT or round_trips < MIN_ROUND_TRIPS:
        return "conditional", None, f"too few held-out periods for a firm verdict (n = {held_out})"
    if gross[0] > 0 and net[1] < 0:
        return "conditional", None, "edge before costs; significantly loses after costs"
    if _cost_driven(gross, net):
        if sharpe is not None and sharpe[1] < 0:
            return "significant", "negative", COST_DRIVEN_FINDING
        return "not_significant", None, COST_DRIVEN_FINDING
    if net[0] <= 0 <= net[1] or (sharpe is not None and sharpe[0] <= 0 <= sharpe[1]):
        if gross[0] > 0:
            return "conditional", None, "edge before costs; not distinguishable from zero after costs"
        return "not_significant", None, "The results after costs do not show a clear gain or loss."
    if sharpe is not None and sharpe[0] > 0 and net[0] > 0:
        return "significant", "positive", "the strategy makes money"
    if sharpe is not None and sharpe[1] < 0 and net[1] < 0:
        return "significant", "negative", "the strategy loses money"
    return "not_significant", None, "The results after costs do not show a clear gain or loss."


def _range_verdict(lower: dict, upper: dict, held_out: int) -> tuple[str, str | None, str]:
    if held_out < MIN_HELD_OUT or min(lower["roundTrips"], upper["roundTrips"]) < MIN_ROUND_TRIPS:
        return "conditional", None, f"too few held-out periods for a firm verdict (n = {held_out})"
    directions = lower["direction"], upper["direction"]
    if directions == ("positive", "positive"):
        return "significant", "positive", "positive edge at both cost levels"
    if directions == ("negative", "negative"):
        return "significant", "negative", "the strategy loses money at both cost levels"
    if directions == (None, None):
        return "not_significant", None, "no edge at either cost level"
    if "positive" in directions:
        return "conditional", None, "evidence of an edge depends on trading costs"
    return "conditional", None, "no edge at either cost level; a significant loss appears at only one level"


def _cost_level(gross_ci: tuple, total: float, return_ci: tuple, sharpe: float | None, sharpe_ci: tuple | None,
                trades: list[dict], held_out: int, cost_bps: float, exposure: dict) -> dict:
    verdict, direction, finding = _verdict(gross_ci, return_ci, sharpe_ci, held_out=held_out, round_trips=len(trades))
    wins = sum(trade["pnlUsd"] > 0 for trade in trades)
    return {"referenceCostBps": cost_bps, "totalReturnPct": total, "totalReturnCi": return_ci,
            "sharpe": sharpe, "sharpeCi": sharpe_ci, "roundTrips": len(trades),
            "hitRate": wins / len(trades) if trades else None,
            "hitRateCi": [float(x) for x in proportion_confint(wins, len(trades), method="wilson")] if trades else None,
            "verdict": verdict, "direction": direction, "finding": finding, "exposure": exposure,
            "costDriven": finding == COST_DRIVEN_FINDING, **_per_dollar(trades)}


def apply_deflation(result: StudyResult, variants: int) -> None:
    data = result.payload.data
    moments = data["sharpeMoments"]
    probability = deflated_sharpe(**moments, variants=variants) if moments is not None else None
    data.update(deflatedSharpe=probability, variantCount=variants, deflationApplied=variants > 1 and probability is not None,
                deflationNote="1 variant tested, no deflation applied" if variants == 1 else None)
    names = ("Deflated Sharpe probability", "Probabilistic Sharpe probability")
    result.stats = [stat for stat in result.stats if stat.name not in names]
    if probability is not None:
        result.stats.append(Stat(name=names[0 if variants > 1 else 1], value=probability, p=1 - probability))
    net_ci = data["totalReturnCi"]
    gross_ci = data["sensitivity"][0]["totalReturnCi"]
    sharpe_ci = data["sharpeCi"]
    held_out, round_trips = data["heldOut"], len(data["trades"])
    cost_range = data["costRange"]
    result.verdict, data["direction"], data["finding"] = _range_verdict(cost_range["lower"], cost_range["upper"], held_out)
    levels = cost_range["lower"], cost_range["upper"]
    data["costDriven"] = (min(level["roundTrips"] for level in levels) >= MIN_ROUND_TRIPS
                          and any(level["costDriven"] for level in levels))
    if data["costDriven"]:
        data["finding"] = COST_DRIVEN_FINDING
    cost_range.update(verdict=result.verdict, direction=data["direction"], finding=data["finding"],
                      costDriven=data["costDriven"])
    negative = data["direction"] == "negative" or (gross_ci[0] > 0 and net_ci[1] < 0)
    checks = [check("Return before costs, low end of the range", gross_ci[0], 0, minimum=True,
                    scale=max(gross_ci[1] - gross_ci[0], 1e-12))] if result.verdict != "significant" else []
    for label, interval in (("Return after costs", net_ci), ("Return relative to ups and downs", sharpe_ci)):
        if interval is not None:
            checks.append(check(f"{label}, {'high' if negative else 'low'} end of the range",
                                interval[int(negative)], 0, minimum=not negative,
                                scale=max(interval[1] - interval[0], 1e-12)))
    if held_out < MIN_HELD_OUT or round_trips < MIN_ROUND_TRIPS:
        checks = [check("Held-out periods", held_out, MIN_HELD_OUT, minimum=True, scale=MIN_HELD_OUT),
                  check("Completed round trips", round_trips, MIN_ROUND_TRIPS, minimum=True, scale=MIN_ROUND_TRIPS)]
    se = ((sharpe_ci[1] - sharpe_ci[0]) / (2 * norm.isf(.025))) if sharpe_ci else None
    data["evidenceNote"] = evidence_note(data["sharpe"], se, held_out, "annualized Sharpe",
                                         "Return relative to ups and downs", checks, expected_sign=1)


def run(ctx: ModelContext) -> StudyResult:
    if ctx.params.get("lookAhead") or ctx.params.get("walkForward") is False:
        raise ValueError("Only walk-forward backtests with inputs known before entry are supported")
    needed = ("signal", "signal_at", "exit_at", "gross_return")
    if not all(name in ctx.inputs for name in needed):
        raise ValueError("Backtest needs observed signal, signal time, exit time, and return for each entry")
    frame = pd.DataFrame({name: ctx.inputs[name] for name in needed}).sort_index()
    train = positive_integer(ctx.params.get("trainSize", 30), "trainSize", 3)
    forecasts = walk_forward(frame, train)
    if len(forecasts) < 6:
        raise ValueError("insufficient_data: backtest needs at least six out-of-sample observations after training")
    weekly = ctx.params.get("cadence") == "weekly"
    raw = ctx.params.get("executionCost") or {}
    fee = fee_rate(raw)
    if fee is None:
        reason = raw.get("feeReason") or "No pool fee was supplied or observed."
        raise ValueError(f"insufficient_data: pool fee unknown. {reason}")
    fee_bps = fee * 10_000
    cost_time = pd.Timestamp(raw.get("asOf"))
    fee_time = pd.Timestamp(raw.get("feeAsOf"))
    if not pd.isna(fee_time):
        if fee_time.tz is None:
            raise ValueError("Pool fee observation time must be timezone-aware")
        if not pd.isna(cost_time) and cost_time.tz is not None:
            cost_time = max(cost_time, fee_time)
    dated = not pd.isna(cost_time) and cost_time.tz is not None and cost_time < forecasts[0].entry
    fallback_reason = None
    if not dated and not weekly:
        raise ValueError("Look-ahead: pool costs must be observed before the first held-out trade entry")
    curve = None
    if dated or (weekly and not pd.isna(cost_time) and cost_time.tz is not None):
        try:
            curve = fit_execution_cost(raw, allow_reserve_only=weekly)
        except ValueError as exc:
            if not weekly or not str(exc).startswith("insufficient_data:"):
                raise
            fallback_reason = str(exc).removeprefix("insufficient_data: ")
    fixed_bps, allowance_bps = None, None
    measurement = None
    if not dated or curve is None:
        fallback_reason = fallback_reason or "No pool calibration was available before the first held-out entry."
    if curve is None:
        legacy_total = next((key for key in ("fallbackCostBps", "fixedCostBps", "costBps") if key in ctx.params), None)
        if legacy_total is not None:
            total = finite(ctx.params[legacy_total], legacy_total)
            if total < fee_bps:
                raise ValueError(f"{legacy_total} must cover the pool fee")
            allowance_bps = total - fee_bps
        else:
            allowance_bps = finite(ctx.params.get("fallbackImpactBps", 10), "fallbackImpactBps")
        fixed_bps = fee_bps + allowance_bps
        if fixed_bps >= 10_000:
            raise ValueError("The fee plus impact allowance must be below 10000 bp")
        cost_basis = f"fixed scenario: fee {fee_bps:g} bp + assumed impact allowance {allowance_bps:g} bp"
        def cost_rate(_: float) -> float:
            return fixed_bps / 10_000
    else:
        def cost_rate(size: float) -> float:
            if size == 0:
                return 0.
            upper = curve.interval_upper_rate(size)
            return curve.conservative_rate(size) if upper is None else min(1., fee + upper)
        if not dated:
            measurement = pd.Timestamp(raw.get("impactAsOf") or cost_time)
            cost_basis = (f"fee {fee_bps:g} bp + impact bound at each trade size, measured on {measurement.date()}, "
                          "applied to the whole history because no earlier calibration exists")
        elif raw["kind"] == "constant_product":
            cost_basis = f"Fee {fee_bps:g} bp plus exact price impact from the recorded pool reserves."
        else:
            cost_basis = (f"Fee {fee_bps:g} bp plus the 95% trade-based impact bound. "
                          "Use the full-range reserve bound when a trade-based bound is unavailable.")
    largest = curve.largest_trade if curve is not None else None
    smallest = curve.smallest_trade if curve is not None else None
    default_size = 1000. if weekly else None
    if weekly and largest is not None and not smallest <= default_size <= largest:
        # Leave room for price moves before closing the position, without using future returns to size it.
        default_size = min(largest, max(smallest, min(default_size, .9 * largest)))
    notional = ctx.params.get("notionalUsd", default_size)
    max_notional = finite(notional, "notionalUsd", positive=True) if notional is not None else None
    capital = finite(ctx.params.get("capitalUsd", ctx.params.get("startingCapitalUsd", 10_000)),
                     "capitalUsd", positive=True)
    fraction = finite(ctx.params.get("positionFraction", 1), "positionFraction", positive=True)
    if fraction > 1:
        raise ValueError("positionFraction must be at most 1")
    initial_trade = min(capital * fraction, max_notional) if max_notional is not None else capital * fraction
    initial_share = 100 * initial_trade / capital
    trade_label = f"${initial_trade:,.2f}".removesuffix(".00")
    account_label = f"${capital:,.2f}".removesuffix(".00")
    exposure = {"tradeSizeUsd": initial_trade, "accountSizeUsd": capital, "accountSharePct": initial_share,
                "label": f"{trade_label} per trade, {initial_share:.4g}% of a {account_label} account"}
    annual = np.sqrt(52 if weekly else 365)
    simulations = [_simulate(forecasts, cost_rate, capital, fraction, m, fee, max_notional) for m in (0, 1, 2)]
    lower_path, lower_trades, lower_returns, _ = _simulate(
        forecasts, lambda _: fee, capital, fraction, 1, fee, max_notional)
    path, trades, returns, turnover = simulations[1]
    total_return = 100 * (path[-1]["equity"] / capital - 1)
    block_size = 3 if weekly else 5
    return_ci = stationary_interval(returns, _return_pct, block_size=block_size, reps=399).ci
    stats = [Stat(name="Total return after costs (%)", value=total_return, ci=return_ci),
             Stat(name="Maximum drawdown (%)", value=-min(row["drawdownPct"] for row in path)),
             Stat(name="Turnover (times equity)", value=turnover)]
    sharpe = _sharpe(returns)
    sharpe_ci, moments, hit_rate, hit_ci = None, None, None, None
    if trades and returns.std(ddof=1) > 0:
        moments = {"sharpe": sharpe, "n": len(returns), "skewness": float(skew(returns)),
                   "excess_kurtosis": float(kurtosis(returns))}
        sharpe_ci = _sharpe_ci(returns, block_size, annual)
        stats.append(Stat(name="Annualized Sharpe", value=annual * sharpe, ci=sharpe_ci))
    if trades:
        wins = sum(trade["pnlUsd"] > 0 for trade in trades)
        hit_rate = wins / len(trades)
        hit_ci = tuple(float(x) for x in proportion_confint(wins, len(trades), method="wilson"))
        stats.append(Stat(name="Profitable trade rate", value=hit_rate, ci=hit_ci))
    sensitivity = [{"costMultiplier": i, "totalReturnPct": 100 * (scenario[0][-1]["equity"] / capital - 1),
                    "totalReturnCi": return_ci if i == 1 else stationary_interval(
                        scenario[2], _return_pct, block_size=block_size, reps=399).ci,
                    "exposure": exposure, **_per_dollar(scenario[1])}
                   for i, scenario in enumerate(simulations)]
    gross_ci = sensitivity[0]["totalReturnCi"]
    lower_ci = stationary_interval(lower_returns, _return_pct, block_size=block_size, reps=399).ci
    lower_sharpe = _sharpe(lower_returns)
    reference_size = max_notional or capital * fraction
    lower = _cost_level(gross_ci, 100 * (lower_path[-1]["equity"] / capital - 1), lower_ci,
                        float(annual * lower_sharpe) if lower_trades and np.isfinite(lower_sharpe) else None,
                        _sharpe_ci(lower_returns, block_size, annual), lower_trades, len(forecasts), fee_bps, exposure)
    upper = _cost_level(gross_ci, total_return, return_ci, float(annual * sharpe) if moments else None,
                        sharpe_ci, trades, len(forecasts), cost_rate(reference_size) * 10_000, exposure)
    upper["impactBoundBasis"] = ("assumed_allowance" if curve is None else
                                 "trade_ci_95" if curve.interval_upper_rate(reference_size) is not None else "reserve_bound")
    outside = [size for trade in trades for size in (trade["notionalUsd"], trade["exitNotionalUsd"])
               if largest is not None and size > largest]
    size_note = None
    if weekly and "notionalUsd" not in ctx.params and default_size != 1000:
        size_note = f"The default was adjusted to ${reference_size:,.2f} to fit the recorded trade sizes."
    if largest is not None and (reference_size > largest or outside):
        beyond = ("The requested size or an exit exceeds recorded trade sizes. "
                  "The upper scenario uses the reserve bound for those legs.")
        size_note = f"{size_note} {beyond}" if size_note else beyond
    cost_coverage = dated and curve is not None and all(curve.unavailable_reason(trade[key]) is None
                        for trade in trades for key in ("notionalUsd", "exitNotionalUsd"))
    result = StudyResult(
        study_id="signal_backtest", params={"trainSize": train, "capitalUsd": capital, "positionFraction": fraction,
                                               "notionalUsd": reference_size},
        range=Range(from_=ctx.range_from, to=ctx.range_to), stats=stats, provenance=ctx.provenance,
        payload=LensPayload(lens="table", title="Walk-forward strategy results", data={
            "columns": ["costMultiplier", "totalReturnPct"], "rows": [[x["costMultiplier"], x["totalReturnPct"]] for x in sensitivity],
            "equity": path, "drawdown": [{"date": row["date"], "value": row["drawdownPct"]} for row in path], "trades": trades,
            "totalReturnPct": total_return, "totalReturnCi": return_ci,
            "exposure": exposure, **_per_dollar(trades),
            "sharpe": float(annual * sharpe) if moments else None, "sharpeCi": sharpe_ci,
            "sharpeMoments": moments, "hitRate": hit_rate, "hitRateCi": hit_ci, "turnover": turnover, "sensitivity": sensitivity,
            "costRange": {"lower": {**lower, "label": "Pool fee only"},
                          "upper": {**upper, "label": "Pool fee plus impact bound"},
                          "referenceNotionalUsd": reference_size, "smallestRecordedTradeUsd": smallest,
                          "largestRecordedTradeUsd": largest, "legsAboveRecordedSize": len(outside),
                          "sizeNote": size_note, "exposure": exposure},
            "heldOut": len(forecasts), "sampleSize": len(frame), "costCoverage": cost_coverage,
            "pool": raw.get("pool", ctx.params.get("pool")), "costAsOf": cost_time.isoformat() if dated and curve else None,
            "costMethod": ("Measured impact scenario" if measurement is not None else
                           curve.method if curve else "Fixed cost scenario"), "costBasis": cost_basis,
            "impactAllowanceSource": ("measured" if measurement is not None else "assumed" if curve is None else None),
            "impactMeasurementAsOf": measurement.isoformat() if measurement is not None else None,
            "feeBps": fee_bps, "feeKnown": True, "feeAsOf": raw.get("feeAsOf"),
            "fixedCostBps": fixed_bps, "impactAllowanceBps": allowance_bps, "costFallbackReason": fallback_reason,
        }),
        method=MethodInfo(model="Expanding one-signal regression and dated pool costs", version=VERSION, assumptions=[
            Assumption(name="Point-in-time execution", ok=True, detail="Train only on exits strictly before entry. "
                       "Enter long for a positive held-out forecast, close at the stated exit and otherwise stay in cash."),
            Assumption(name="Cost calibration", ok=cost_coverage,
                       detail=cost_basis if fallback_reason is None else
                       f"{cost_basis} per leg. {fallback_reason} The known fee is held fixed as a scenario assumption."),
            Assumption(name="Sampling uncertainty", ok=sharpe_ci is not None,
                       detail=f"Return and Sharpe intervals use a stationary bootstrap with block length {block_size}; "
                       "trade hit rate uses a 95% Wilson interval. "
                       "Deflated Sharpe uses the ledger trial count, independent trials and a null Sharpe standard error."),
        ]),
    )
    if weekly:
        result.payload.data["monteCarlo"] = weekly_monte_carlo(returns, [row["date"] for row in path], capital)
    detected = ctx.params.get("weekendBreak")
    result.payload.data["breakSplit"] = _split_results(
        forecasts, trades, returns, pd.Timestamp(detected["date"]), detected["p"], annual, block_size,
    ) if detected else None
    if detected and "methodName" in detected:
        result.payload.data["breakSplit"].update(methodName=detected["methodName"], usedForVerdict=False)
    apply_deflation(result, 1)
    return result


register(Model(StudyDef(id="signal_backtest", name="Signal backtest", category="risk", placement="lens",
                        question="Would this signal have worked after trading costs?",
                        method="Expanding walk-forward regression, pool execution costs and deflated Sharpe",
                        inputs=[StudyInput(name="pool", kind="choice"), StudyInput(name="y", kind="instrument"),
                                StudyInput(name="x", kind="instrument", default="us10y_real"),
                                StudyInput(name="fallbackImpactBps", kind="number", default=10)]), VERSION, run, min_obs=6))
