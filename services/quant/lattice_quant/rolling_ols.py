"""Rolling OLS with an intercept and Bartlett-kernel Newey-West covariance."""
from dataclasses import dataclass

import numpy as np
import statsmodels.api as sm
from lattice_contracts.models import (
    Assumption,
    Band,
    PaneLine,
    Stat,
    StudyDef,
    StudyInput,
    StudyResult,
)
from numpy.typing import ArrayLike

from lattice_quant.helpers import positive_integer
from lattice_quant.registry import Model, ModelContext, register
from lattice_quant.study_helpers import VERSION, pair, study_result, window_slices


@dataclass(frozen=True)
class OLSResult:
    intercept: float
    beta: float
    se: float
    ci: tuple[float, float]
    p: float
    maxlags: int


def ols_hac(x: ArrayLike, y: ArrayLike, maxlags: int | None = None) -> OLSResult:
    x, y = np.asarray(x, dtype=float), np.asarray(y, dtype=float)
    if (x.ndim != 1 or x.shape != y.shape or len(x) < 3
            or not np.isfinite(x).all() or not np.isfinite(y).all()):
        raise ValueError("OLS requires aligned finite vectors with at least 3 observations")
    design = sm.add_constant(x, has_constant="add")
    if np.linalg.matrix_rank(design) < 2:
        raise ValueError("OLS requires a full-rank design (nonconstant x)")
    lags = int(np.floor(4 * (len(x) / 100) ** (2 / 9))) if maxlags is None else (
        positive_integer(maxlags, "maxlags", 0))
    if lags >= len(x):
        raise ValueError("maxlags must be smaller than the window sample size")
    fit = sm.OLS(y, design).fit(cov_type="HAC", cov_kwds={
        "maxlags": lags, "kernel": "bartlett", "use_correction": True}, use_t=False)
    low, high = fit.conf_int(alpha=0.05)[1]
    numbers = [*fit.params, fit.bse[1], low, high, fit.pvalues[1]]
    if not np.isfinite(numbers).all() or fit.bse[1] <= 0:
        raise ValueError("OLS uncertainty is undefined on this sample")
    return OLSResult(float(fit.params[0]), float(fit.params[1]), float(fit.bse[1]),
                     (float(low), float(high)), float(fit.pvalues[1]), lags)


def run(ctx: ModelContext) -> StudyResult:
    frame = pair(ctx)
    window = ctx.params.get("window", "60D")
    points, lows, highs = [], [], []
    slices = window_slices(frame.index, window, 30)
    latest = None
    for start, end in slices:
        try:
            result = ols_hac(frame.x.iloc[start:end], frame.y.iloc[start:end])
        except ValueError:
            # Undefined historical windows produce gaps; never carry a coefficient forward.
            if end == len(frame):
                raise
            continue
        t = frame.index[end - 1].isoformat()
        points.append((t, result.beta))
        lows.append((t, result.ci[0]))
        highs.append((t, result.ci[1]))
        latest = result
    if latest is None or points[-1][0] != frame.index[-1].isoformat():
        raise ValueError("insufficient_data: at least 30 observations in the latest window required")
    start, end = slices[-1]
    return study_result(
        ctx, "rolling_beta", {"window": window},
        [PaneLine(name="Beta", points=points, band=Band(lo=lows, hi=highs))],
        [Stat(name="Latest beta", value=latest.beta, ci=latest.ci, p=latest.p, q=latest.p)],
        "y_t = alpha + beta*x_t + error_t; Bartlett HAC, finite-sample correction; normal 95% CI",
        [Assumption(name="full-rank design", ok=True, detail="Checked in each reported window."),
         Assumption(name="weakly dependent stationary errors", ok=False,
                    detail="Not established; HAC assumes weak dependence. No causal claim. "
                    "Lag rule: floor(4*(n/100)^(2/9)). Latest-window inference only; "
                    "one prespecified coefficient, so q=p; no adjustment across time.")],
        "import statsmodels.api as sm\n"
        f"x, y = x[-{end - start}:], y[-{end - start}:]\n"
        "fit = sm.OLS(y, sm.add_constant(x, has_constant='add')).fit(\n"
        f"    cov_type='HAC', cov_kwds={{'maxlags': {latest.maxlags}, "
        "'kernel': 'bartlett', 'use_correction': True}, use_t=False)\n"
        "print(fit.params[1], fit.conf_int()[1], fit.pvalues[1])")


register(Model(StudyDef(
    id="rolling_beta", name="Rolling beta with HAC errors", category="time_series",
    placement="pane", question="How much does Y move per unit of X right now?",
    method="OLS; Newey-West; 95% CI",
    inputs=[StudyInput(name="x", kind="instrument"), StudyInput(name="y", kind="instrument"),
            StudyInput(name="window", kind="window", default="60D")]), VERSION, run))
