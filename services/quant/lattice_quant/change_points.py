"""Penalized mean shifts of squared returns, with separate global CUSUM evidence."""
import numpy as np
import ruptures as rpt
from lattice_contracts.models import Assumption, Marker, OverlayPayload, Stat, StudyInput, StudyResult
from statsmodels.stats.diagnostic import breaks_cusumolsresid

from lattice_quant.helpers import positive_integer
from lattice_quant.regimes import input_series
from lattice_quant.registry import ModelContext
from lattice_quant.test_support import definition, install, result

QUESTION = "Where does return volatility change within the selected range?"


def volatility_changes(y: np.ndarray, min_segment: int = 30,
                       penalty: float | None = None, jump: int = 5) -> tuple[list[int], float, float]:
    y = np.asarray(y, dtype=float)
    minimum = positive_integer(min_segment, "min_segment", 3)
    jump = positive_integer(jump, "jump")
    if y.ndim != 1 or len(y) < max(30, 2 * minimum) or not np.isfinite(y).all():
        raise ValueError("insufficient_data: need two complete volatility segments")
    squared = (y - y.mean()) ** 2
    scale = squared.std(ddof=1)
    if scale <= 0:
        raise ValueError("volatility change detection requires varying squared returns")
    penalty = 3 * np.log(len(y)) if penalty is None else float(penalty)
    if not np.isfinite(penalty) or penalty <= 0:
        raise ValueError("penalty must be finite and positive")
    signal = squared / scale
    endpoints = rpt.Pelt(model="l2", min_size=minimum, jump=jump).fit(signal).predict(pen=penalty)
    statistic, p, _ = breaks_cusumolsresid(squared - squared.mean(), ddof=1)
    return endpoints[:-1], float(statistic), float(p)


def run(ctx: ModelContext) -> StudyResult:
    y = input_series(ctx)
    minimum = positive_integer(ctx.params.get("min_segment", 30), "min_segment", 3)
    penalty = float(ctx.params.get("penalty", 0))
    penalty = 3 * np.log(len(y)) if penalty == 0 else penalty
    endpoints, statistic, p = volatility_changes(y.to_numpy(), minimum, penalty)
    tested = result(
        ctx, "volatility_change_points", QUESTION, Stat(name="Squared-return CUSUM", value=statistic, p=p),
        "PELT minimizes sum segment SSR((r-mean(r))^2/sd(squared_returns))+penalty*break_count",
        "PELT markers are descriptive change estimates, not individual significance tests. "
        "Global CUSUM p-value concerns squared-return instability; q=p. Default penalty=3 log(n), "
        "jump=5 observations. Detection is retrospective and has no break-date confidence interval.",
        "from lattice_quant.change_points import volatility_changes\n"
        f"breaks, statistic, p = volatility_changes(y, min_segment={minimum}, penalty={penalty!r})\n"
        "print(breaks, statistic, p)", params={"min_segment": minimum, "penalty": penalty},
        extra=[Stat(name="Fitted change points", value=len(endpoints))],
        assumptions=[Assumption(name="stable squared-return null", ok=False,
                                detail="Not established; CUSUM calibration requires appropriate "
                                "weak dependence and finite fourth moments. Heavy tails may distort it.")])
    tested.payload = OverlayPayload(markers=[Marker(t=y.index[i].isoformat(),
                                                    label="volatility change", kind="break")
                                             for i in endpoints])
    return tested


study = definition("volatility_change_points", QUESTION, "Squared-return PELT; CUSUM evidence",
                   [StudyInput(name="min_segment", kind="number", default=30),
                    StudyInput(name="penalty", kind="number", default=0)])
study.category, study.placement = "overlay", "overlay"
study.inputs = [StudyInput(name="y", kind="instrument")] + study.inputs[2:]
install(study, run)
