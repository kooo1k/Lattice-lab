"""Residual checks, single-break search and chronological forecast diagnostics."""
from math import ceil

import numpy as np
from scipy.stats import binomtest
from statsmodels.stats.diagnostic import acorr_ljungbox, het_breuschpagan
from statsmodels.stats.stattools import durbin_watson, jarque_bera
from statsmodels.stats.proportion import proportion_confint

from lattice_contracts.models import ModelDiagnostic, ModelForecastPoint, ModelPlacebo, ModelWalkForward


def _r_squared(y: np.ndarray, design: np.ndarray) -> float:
    fitted = design @ np.linalg.lstsq(design, y, rcond=None)[0]
    return float(np.clip(1 - np.sum((y - fitted) ** 2) / np.sum((y - y.mean()) ** 2), 0, 1))


def shift_placebo(y: np.ndarray, design: np.ndarray, observed: float) -> ModelPlacebo:
    # Shift the complete regressor design relative to Y, preserving interactions and column structure.
    shifts = np.unique(np.linspace(1, len(y) - 1, min(199, len(y) - 1), dtype=int))
    shuffled = [_r_squared(y, np.roll(design, shift, axis=0)) for shift in shifts]
    p = (1 + sum(score >= observed - 1e-12 for score in shuffled)) / (1 + len(shuffled))
    return ModelPlacebo(observed=observed, shuffled=shuffled, p=p)


def expanding_walk(y: np.ndarray, design: np.ndarray, dates: list[str]) -> ModelWalkForward:
    points = []
    for i in range(max(8, 2 * design.shape[1], ceil(len(y) / 2)), len(y)):
        beta, _, rank, _ = np.linalg.lstsq(design[:i], y[:i], rcond=None)
        if rank == design.shape[1]:
            predicted = float(design[i] @ beta)
            points.append(ModelForecastPoint(date=dates[i], predicted=predicted, actual=float(y[i]),
                                             hit=bool(np.sign(predicted) == np.sign(y[i]))))
    if not points:
        return ModelWalkForward(points=[], rate=None, ci_low=None, ci_high=None, p=None)
    hits = sum(point.hit for point in points)
    lo, hi = proportion_confint(hits, len(points), method="wilson")
    p = binomtest(hits, len(points), 0.5, alternative="greater").pvalue
    return ModelWalkForward(points=points, rate=hits / len(points), ci_low=lo, ci_high=hi, p=p)


def break_diagnostic(y: np.ndarray, design: np.ndarray, residual: np.ndarray,
                     dates: list[str]) -> ModelDiagnostic:
    return single_break(y, design, residual, dates)[0]


def single_break(y: np.ndarray, design: np.ndarray, residual: np.ndarray,
                 dates: list[str]) -> tuple[ModelDiagnostic, int | None]:
    """Bai–Perron single-break SSR search with a fixed-design block wild bootstrap."""
    n, k = design.shape
    trim = max(ceil(0.15 * n), k + 3)
    grid = np.arange(trim, n - trim + 1, max(1, n // 100))
    pooled_q = np.linalg.qr(design)[0]
    rng = np.random.default_rng(0)
    block_signs = rng.choice([-1, 1], size=(ceil(n / 4), 199))
    samples = np.column_stack([y, y[:, None] - residual[:, None]
                               + residual[:, None] * np.repeat(block_signs, 4, axis=0)[:n]])
    pooled = np.sum((samples - pooled_q @ (pooled_q.T @ samples)) ** 2, axis=0)
    best = np.full(samples.shape[1], np.inf)
    location = None
    for split in grid:
        left, right = design[:split], design[split:]
        if min(np.linalg.matrix_rank(left), np.linalg.matrix_rank(right)) < k:
            continue
        left_q, right_q = np.linalg.qr(left)[0], np.linalg.qr(right)[0]
        left_y, right_y = samples[:split], samples[split:]
        rss = (np.sum((left_y - left_q @ (left_q.T @ left_y)) ** 2, axis=0)
               + np.sum((right_y - right_q @ (right_q.T @ right_y)) ** 2, axis=0))
        if rss[0] < best[0]:
            location = int(split)
        best = np.minimum(best, rss)
    if location is None:
        return ModelDiagnostic(id="bai_perron", label="Bai–Perron", stat=None, p=None, passed=None,
                               detail="No admissible split with full rank in both trimmed segments."), None
    # Use fractional SSR reduction, a monotone transform of the single-break sup-F statistic.
    scores = 1 - best / np.maximum(pooled, np.finfo(float).tiny)
    p = (1 + int(np.count_nonzero(scores[1:] >= scores[0] - 1e-12))) / len(scores)
    return ModelDiagnostic(id="bai_perron", label="Bai–Perron", stat=float(scores[0]), p=p,
                           passed=p >= 0.05,
                           detail=f"Best single break starts {dates[location]}. Statistic is fractional SSR "
                                  "reduction. Approximate p from 199 fixed-design block wild draws (block 4)."), location


def residual_diagnostics(y: np.ndarray, design: np.ndarray, residual: np.ndarray,
                         dates: list[str], placebo: ModelPlacebo,
                         walk: ModelWalkForward) -> list[ModelDiagnostic]:
    dw = float(durbin_watson(residual))
    ljung = acorr_ljungbox(residual, lags=[4], return_df=True).iloc[0]
    jb, jb_p, _, _ = jarque_bera(residual)
    bp, bp_p, _, _ = het_breuschpagan(residual, design, robust=False)
    return [
        ModelDiagnostic(id="durbin_watson", label="Durbin–Watson", stat=dw, p=None, passed=None,
                        detail="A value near 2 indicates little first-order residual autocorrelation."),
        ModelDiagnostic(id="ljung_box", label="Ljung–Box Q(4)", stat=ljung.lb_stat, p=ljung.lb_pvalue,
                        passed=bool(ljung.lb_pvalue >= 0.05), detail="Tests residual autocorrelation through lag 4."),
        ModelDiagnostic(id="jarque_bera", label="Jarque–Bera", stat=jb, p=jb_p, passed=bool(jb_p >= 0.05),
                        detail="Asymptotic normality check based on residual skewness and kurtosis."),
        ModelDiagnostic(id="breusch_pagan", label="Breusch–Pagan", stat=bp, p=bp_p, passed=bool(bp_p >= 0.05),
                        detail="Classical LM test for heteroskedasticity, with normal-error calibration."),
        break_diagnostic(y, design, residual, dates),
        ModelDiagnostic(id="placebo", label="Circular-shift placebo", stat=placebo.observed, p=placebo.p,
                        passed=placebo.p < 0.05, detail="Upper-tail R² against up to 199 circular shifts of the "
                        "whole design. Calibration assumes stationary, shift-invariant inputs under the null."),
        ModelDiagnostic(id="walk_forward", label="Walk-forward direction", stat=walk.rate, p=walk.p,
                        passed=None if walk.p is None else walk.p < 0.05,
                        detail="Expanding fits use only earlier targets and the current row's regressors. "
                        "Wilson interval and one-sided binomial p against 50% assume independent hits."),
    ]
