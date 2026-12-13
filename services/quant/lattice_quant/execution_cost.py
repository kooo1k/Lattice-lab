"""Reserve-based costs and empirical concentrated-pool cost curves."""
from dataclasses import dataclass

import numpy as np
import statsmodels.api as sm
from lattice_contracts.models import Assumption, LensPayload, MethodInfo, Range, Stat, StudyDef, StudyInput, StudyResult

from lattice_quant.amm import finite
from lattice_quant.registry import Model, ModelContext, register
from lattice_quant.study_helpers import VERSION


@dataclass(frozen=True)
class CostCurve:
    method: str
    reserve_usd: float
    fee: float
    slope: float | None = None
    slope_ci: tuple[float, float] | None = None
    p: float | None = None
    trades: int = 0
    largest_trade: float | None = None
    smallest_trade: float | None = None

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
        effective = size * (1 - self.fee) / self.reserve_usd
        cap = (self.fee + effective) / (1 + effective)
        if self.slope is None:
            return cap, (cap, cap), cap
        if self.unavailable_reason(size):
            return None, None, cap

        def bounded(slope: float) -> float:
            return min(cap, self.fee + (1 - self.fee) * max(0., slope) * size)

        return bounded(self.slope), tuple(bounded(s) for s in self.slope_ci), cap

    def conservative_rate(self, notional: float) -> float:
        if notional == 0:
            return 0.
        _, interval, cap = self.quote(notional)
        return interval[1] if interval is not None else cap


def fit_execution_cost(raw: dict) -> CostCurve:
    reserve = finite(raw.get("reserveUsd"), "USD value of one side of the pool", positive=True)
    fee = finite(raw.get("fee", 0), "fee")
    if fee >= 1:
        raise ValueError("fee must be below 100%")
    if raw.get("kind") == "constant_product":
        return CostCurve("Constant product from reserves", reserve, fee)
    if raw.get("kind") != "concentrated":
        raise ValueError("execution costs require a constant-product or concentrated pool")
    trades = np.asarray(raw.get("trades", []), dtype=float)
    if len(trades) < 21:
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
    lo, hi = fit.conf_int()[1] / 1000
    p = float(fit.pvalues[1])
    if not np.isfinite([fit.params[1], lo, hi, p]).all():
        raise ValueError("pool trades do not support a finite impact interval")
    return CostCurve("Concentrated liquidity from pool trades", reserve, fee, float(fit.params[1] / 1000),
                     (float(lo), float(hi)), p, len(moves), float(volume[1:].max()), float(volume[1:].min()))


def run(ctx: ModelContext) -> StudyResult:
    raw = ctx.params["executionCost"]
    size = finite(ctx.params.get("notionalUsd", 1000), "notionalUsd", positive=True)
    curve = fit_execution_cost(raw)
    point, interval, cap = curve.quote(size)
    observed = curve.slope is None and raw.get("reserveSource") == "supplied"
    reason = curve.unavailable_reason(size)
    calibrated = curve.slope is not None and reason is None and raw.get("feeKnown", True)
    impact = None if point is None else 100 * point
    bounds = (None, None) if interval is None else tuple(100 * bound for bound in interval)
    if reason:
        stats = [Stat(name="Full-range reserve scenario cap (%)", value=100 * cap)]
        finding = (f"For ${size:,.0f}, {reason}; the observed sizes were ${curve.smallest_trade:,.2f} to "
                   f"${curve.largest_trade:,.2f} and the full-range reserve scenario cap is {100 * cap:.4g}%.")
    else:
        stats = [Stat(name="Estimated all-in impact (%)" if raw.get("feeKnown", True) else "Estimated impact (%)",
                      value=impact, ci=bounds, p=curve.p)]
        finding = f"A trade of ${size:,.0f} has an estimated execution cost of ${size * point:,.2f} under this pool model."
    if calibrated:
        stats.append(Stat(name="Impact per USD", value=curve.slope, ci=curve.slope_ci, p=curve.p))
    return StudyResult(
        study_id="execution_cost", params={"pool": raw["pool"], "notionalUsd": size},
        range=Range(from_=ctx.range_from, to=ctx.range_to), verdict="passes" if observed or calibrated else "conditional",
        provenance=ctx.provenance, stats=stats,
        payload=LensPayload(lens="table", title="Estimated trade cost", data={
            "columns": ["pool", "method", "amountUsd", "costUsd", "impactPct", "ciLowPct", "ciHighPct", "upperBoundPct"],
            "rows": [[raw["pool"], curve.method, size, None if point is None else size * point, impact,
                      *bounds, cap * 100]],
            "finding": finding, "unavailableReason": reason, "regressionP": curve.p,
            "trades": curve.trades, "smallestTradeUsd": curve.smallest_trade, "largestTradeUsd": curve.largest_trade,
            "feeKnown": raw.get("feeKnown", True),
            "asOf": raw["asOf"], "calibration": raw,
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
            Assumption(name="Fee available", ok=raw.get("feeKnown", True),
                       detail="Uses the observed or supplied fee when available; otherwise reports price impact only."),
        ]),
    )


register(Model(StudyDef(id="execution_cost", name="Estimated trade cost", category="risk", placement="lens",
                        question="What might this trade cost in its pool?",
                        method="Constant-product reserves or trade-size regression with a full-range cap",
                        inputs=[StudyInput(name="pool", kind="choice"),
                                StudyInput(name="notionalUsd", kind="number", default=1000)]), VERSION, run, min_obs=21))
