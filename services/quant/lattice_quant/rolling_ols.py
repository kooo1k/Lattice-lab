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
from scipy.stats import norm

from lattice_quant.regression_warnings import inspect_fit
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
    # Batch windows of equal length. The slope's influence is centered_x * residual / Sxx;
    # its Bartlett-weighted autocovariances equal the slope entry of X'X HAC X'X.
    values = frame.to_numpy()
    fitted = {}
    critical = float(norm.ppf(0.975))
    for size in sorted({end - start for start, end in slices}):
        group = [(start, end) for start, end in slices if end - start == size]
        rows = np.array([start for start, _ in group])[:, None] + np.arange(size)
        x, y = values[rows, 0], values[rows, 1]
        centered = x - x.mean(axis=1, keepdims=True)
        sxx = (centered ** 2).sum(axis=1)
        valid = sxx > 0
        for i in np.flatnonzero(~valid):
            if group[i][1] == len(frame):
                raise ValueError("OLS requires a full-rank design (nonconstant x)")
        safe_sxx = np.where(valid, sxx, 1)
        beta = (centered * (y - y.mean(axis=1, keepdims=True))).sum(axis=1) / safe_sxx
        intercept = y.mean(axis=1) - beta * x.mean(axis=1)
        residual = y - intercept[:, None] - beta[:, None] * x
        influence = centered * residual / safe_sxx[:, None]
        variance = (influence ** 2).sum(axis=1)
        lags = int(np.floor(4 * (size / 100) ** (2 / 9)))
        for lag in range(1, lags + 1):
            variance += 2 * (1 - lag / (lags + 1)) * (
                influence[:, lag:] * influence[:, :-lag]).sum(axis=1)
        se = np.sqrt(np.maximum(variance, 0) * size / (size - 2))
        valid &= (se > 0) & np.isfinite(se)
        pvalues = 2 * norm.sf(np.abs(beta / np.where(valid, se, 1)))
        low, high = beta - critical * se, beta + critical * se
        for i, (_, end) in enumerate(group):
            if valid[i]:
                ci = (float(low[i]), float(high[i]))
                fitted[end] = OLSResult(float(intercept[i]), float(beta[i]), float(se[i]),
                                        ci, float(pvalues[i]), lags)
    latest = None
    for start, end in slices:
        result = fitted.get(end)
        if result is None:
            # Undefined historical windows produce gaps; never carry a coefficient forward.
            if end == len(frame):
                raise ValueError("OLS uncertainty is undefined on this sample")
            continue
        t = frame.index[end - 1].isoformat()
        points.append((t, result.beta))
        lows.append((t, result.ci[0]))
        highs.append((t, result.ci[1]))
        latest = result
    if latest is None or points[-1][0] != frame.index[-1].isoformat():
        raise ValueError("insufficient_data: at least 30 observations in the latest window required")
    start, end = slices[-1]
    last_x, last_y = values[start:end].T
    inspect_fit({"x": last_x, "y": last_y}, last_y - latest.intercept - latest.beta * last_x, 2,
                "Latest rolling window")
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
