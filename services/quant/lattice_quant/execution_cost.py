"""Reserve-based costs and empirical concentrated-pool cost curves."""
from dataclasses import dataclass

import numpy as np
import statsmodels.api as sm
from lattice_contracts.models import Assumption, LensPayload, MethodInfo, Range, Stat, StudyDef, StudyInput, StudyResult

from lattice_quant.regression_warnings import inspect_fit
from lattice_quant.amm import finite
from lattice_quant.registry import Model, ModelContext, register
from lattice_quant.study_helpers import VERSION


@dataclass(frozen=True)
class CostCurve:
    method: str
    reserve_usd: float
    fee: float | None
    slope: float | None = None
    slope_ci: tuple[float, float] | None = None
    p: float | None = None
    trades: int = 0
    largest_trade: float | None = None
    smallest_trade: float | None = None
    impact_points: tuple[dict, ...] = ()
    impact_band: tuple[dict, ...] = ()

    def interval_upper_rate(self, size: float) -> float | None:
        if self.slope_ci is None or not self.smallest_trade <= size <= self.largest_trade:
            return None
        return max(0., self.slope_ci[1]) * size

    def unavailable_reason(self, size: float) -> str | None:
        if self.slope_ci is None:
            return None
        if not self.smallest_trade <= size <= self.largest_trade:
            return "insufficient trade sizes"
        if self.slope_ci[0] <= 0:
            return "not distinguishable from zero"
        return None

    def quote(self, notional: float) -> tuple[float | None, tuple[float, float] | None, float]:
        size = finite(notional, "notionalUsd")
        # Without a fee, quote only price impact using the gross order size.
        traded_fraction = 1. if self.fee is None else 1 - self.fee
        effective = size * traded_fraction / self.reserve_usd
        cap = traded_fraction * effective / (1 + effective)
        if self.slope is None:
            return cap, (cap, cap), cap
        if self.unavailable_reason(size):
            return None, None, cap

        def bounded(slope: float) -> float:
            return min(cap, max(0., slope) * size)

        return bounded(self.slope), tuple(bounded(s) for s in self.slope_ci), cap

    def impact_bound(self, notional: float) -> float:
        _, _, cap = self.quote(notional)
        upper = self.interval_upper_rate(notional)
        return min(cap, upper) if upper is not None else cap

    def conservative_rate(self, notional: float) -> float:
        if self.fee is None:
            raise ValueError("Execution cost unavailable: pool fee unknown")
        return self.fee + self.impact_bound(notional) if notional else 0.


def fee_rate(raw: dict) -> float | None:
    if raw.get("feeKnown") is False:
        return None
    if raw.get("feeBps") is not None:
        fee = finite(raw["feeBps"], "feeBps") / 10_000
    elif raw.get("fee") is not None:
        fee = finite(raw["fee"], "fee")
    else:
        return None
    if fee >= 1:
        raise ValueError("fee must be below 100%")
    return fee


def fit_execution_cost(raw: dict, *, allow_reserve_only: bool = False) -> CostCurve:
    reserve = finite(raw.get("reserveUsd"), "USD value of one side of the pool", positive=True)
    fee = fee_rate(raw)
    if raw.get("kind") == "constant_product":
        return CostCurve("Constant product from reserves", reserve, fee)
    if raw.get("kind") != "concentrated":
        raise ValueError("execution costs require a constant-product or concentrated pool")
    trades = np.asarray(raw.get("trades", []), dtype=float)
    if len(trades) < 21:
        if allow_reserve_only:
            return CostCurve("Full-range reserve impact estimate", reserve, fee)
        raise ValueError("insufficient_data: need at least 21 ordered pool trades for a 95% interval")
    if (trades.ndim != 2 or trades.shape[1] != 3 or not np.isfinite(trades).all()
            or (trades[:, :2] <= 0).any() or not np.isin(trades[:, 2], [-1, 1]).all()):
        raise ValueError("pool trades require positive USD sizes and prices with signed sides")
    volume, price, side = trades.T
    # Dollar size in thousands improves numerical conditioning; convert the coefficient back to dollars.
    x = sm.add_constant(volume[1:] / 1000, has_constant="add")
    if np.linalg.matrix_rank(x) < 2:
        raise ValueError("pool trades need varying USD sizes")
    moves = side[1:] * (price[1:] / price[:-1] - 1)
    fit = sm.OLS(moves, x).fit(cov_type="HAC", cov_kwds={"maxlags": 3, "use_correction": True}, use_t=False)
    inspect_fit({"trade size": volume[1:], "trade impact": moves}, fit.resid, 2, "Pool trades")
    lo, hi = fit.conf_int()[1] / 1000
    p = float(fit.pvalues[1])
    if not np.isfinite([fit.params[1], lo, hi, p]).all():
        raise ValueError("pool trades do not support a finite impact interval")
    sizes = np.linspace(volume[1:].min(), volume[1:].max(), 50)
    predictions = fit.get_prediction(sm.add_constant(sizes / 1000, has_constant="add"))
    points = tuple({"tradeSizeUsd": float(size), "impactBps": float(10_000 * move), "side": int(sign)}
                   for size, move, sign in zip(volume[1:], moves, side[1:], strict=True))
    band = tuple({"tradeSizeUsd": float(size), "fitBps": float(10_000 * mean),
                  "ciLowBps": float(10_000 * low), "ciHighBps": float(10_000 * high)}
                 for size, mean, (low, high) in zip(sizes, predictions.predicted_mean, predictions.conf_int(), strict=True))
    return CostCurve("Concentrated liquidity from pool trades", reserve, fee, float(fit.params[1] / 1000),
                     (float(lo), float(hi)), p, len(moves), float(volume[1:].max()), float(volume[1:].min()), points, band)


def run(ctx: ModelContext) -> StudyResult:
    raw = ctx.params["executionCost"]
    size = finite(ctx.params.get("notionalUsd", 1000), "notionalUsd", positive=True)
    curve = fit_execution_cost(raw)
    point, interval, cap = curve.quote(size)
    observed = curve.slope is None and raw.get("reserveSource") == "supplied"
    reason = curve.unavailable_reason(size)
    ci_upper = curve.interval_upper_rate(size)
    impact_bound = curve.impact_bound(size)
    fee = curve.fee
    total_bound = None if fee is None else fee + impact_bound
    interval_applies = ci_upper is not None and ci_upper <= cap
    bound_label = f"at most {ci_upper * 10_000:.4g} bp (95%)" if reason and ci_upper is not None else None
    calibrated = curve.slope is not None and reason is None and fee is not None
    impact_label = (f"impact {impact_bound * 10_000:.4g} bp" if curve.slope is None else
                    f"impact at most {impact_bound * 10_000:.4g} bp "
                    f"({'95%' if interval_applies else 'reserve scenario'})")
    if fee is None:
        cost_label = f"fee unknown + {impact_label}"
    else:
        qualifier = "at most " if curve.slope is not None else ""
        cost_label = f"fee {fee * 10_000:.4g} bp + {impact_label} = {qualifier}{total_bound * 10_000:.4g} bp"
    impact = None if point is None else 100 * point
    bounds = (None, None) if interval is None else tuple(100 * bound for bound in interval)
    if reason:
        stats = [Stat(name="Full-range reserve scenario cap (%)", value=100 * cap)]
        if bound_label is not None:
            stats.insert(0, Stat(name="95% upper impact bound (bp)", value=ci_upper * 10_000, p=curve.p))
        finding = (f"For ${size:,.0f}, {reason}; the observed sizes were ${curve.smallest_trade:,.2f} to "
                   f"${curve.largest_trade:,.2f} and the full-range reserve scenario cap is {100 * cap:.4g}%.")
    else:
        stats = [Stat(name="Estimated price impact (%)", value=impact, ci=bounds, p=curve.p)]
        finding = f"For a ${size:,.0f} trade under this pool model:"
    finding += f" {cost_label}."
    if calibrated:
        stats.append(Stat(name="Impact per USD", value=curve.slope, ci=curve.slope_ci, p=curve.p))
    return StudyResult(
        study_id="execution_cost", params={"pool": raw["pool"], "notionalUsd": size},
        range=Range(from_=ctx.range_from, to=ctx.range_to),
        verdict="passes" if fee is not None and (observed or calibrated) else "conditional",
        provenance=ctx.provenance, stats=stats,
        payload=LensPayload(lens="table", title="Estimated trade cost", data={
            "columns": ["pool", "method", "amountUsd", "costUsd", "impactPct", "ciLowPct", "ciHighPct", "upperBoundPct"],
            "rows": [[raw["pool"], curve.method, size, None if point is None or fee is None else size * (fee + point), impact,
                      *bounds, cap * 100]],
            "finding": finding, "unavailableReason": reason, "regressionP": curve.p,
            "ciUpperBoundBps": None if ci_upper is None else ci_upper * 10_000,
            "reserveBoundBps": cap * 10_000, "impactBoundBps": impact_bound * 10_000,
            "appliedCostBoundBps": None if total_bound is None else total_bound * 10_000,
            "boundLabel": bound_label, "costLabel": cost_label,
            "impactPoints": list(curve.impact_points), "impactBand": list(curve.impact_band),
            "trades": curve.trades, "smallestTradeUsd": curve.smallest_trade, "largestTradeUsd": curve.largest_trade,
            "feeBps": None if fee is None else fee * 10_000, "feeKnown": fee is not None,
            "feeReason": (raw.get("feeReason") or "Pool fee unavailable") if fee is None else None,
            "asOf": raw["asOf"], "calibration": {**raw, "fee": fee,
                "feeBps": None if fee is None else fee * 10_000, "feeKnown": fee is not None},
        }),
        method=MethodInfo(model=curve.method, version=VERSION, assumptions=[
            Assumption(name="Pool inputs", ok=observed or calibrated, detail=(
                "Constant-product average execution shortfall with fee retained; USD size is measured at spot. "
                f"Reserve source: {raw.get('reserveSource', 'unknown')}." if curve.slope is None else
                "Regress side-adjusted consecutive trade price moves on USD size with a HAC lag-3 interval. "
                "Estimate only within the observed size range and when the lower slope interval is positive. "
                "Clamp the cost estimate and interval to the full-range reserve scenario. This cap is a modelling "
                "assumption and actual concentrated-pool fills can exceed it."
            )),
            Assumption(name="Fee available", ok=fee is not None,
                       detail="Uses the observed or supplied fee when available; otherwise reports price impact only."),
        ]),
    )


register(Model(StudyDef(id="execution_cost", name="Estimated trade cost", category="risk", placement="lens",
                        question="What might this trade cost in its pool?",
                        method="Constant-product reserves or trade-size regression with a full-range cap",
                        inputs=[StudyInput(name="pool", kind="choice"),
                                StudyInput(name="notionalUsd", kind="number", default=1000)]), VERSION, run, min_obs=21))
