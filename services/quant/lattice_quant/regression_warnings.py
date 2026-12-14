"""Advisory diagnostics for the sample and residuals of fitted regressions."""
from contextvars import ContextVar
from dataclasses import dataclass
import json
from typing import Any

import numpy as np
from statsmodels.stats.diagnostic import acorr_ljungbox
from statsmodels.tsa.stattools import acf

from lattice_quant.stationarity import diagnostic_stationarity

REGRESSIONS = frozenset({
    "model_fit", "rolling_beta", "adf_residuals", "granger", "structural_break_test", "structural_breaks",
    "regime_conditional", "regime_scatter", "regime_comparison", "portfolio_exposure", "exposure_xray",
    "move_decomposition", "walk_forward", "weekend_gap", "weekend_sensitivity", "weekend_walk_forward",
    "weekend_placebo", "weekend_bootstrap", "execution_cost", "signal_backtest", "compass", "pairwise_edges",
    "edge_change",
})


@dataclass(frozen=True)
class RegressionSample:
    series: dict[str, np.ndarray]
    residuals: np.ndarray | None
    parameters: int
    label: str


_samples: ContextVar[list[RegressionSample] | None] = ContextVar("regression_samples", default=None)


def inspect_fit(series: dict[str, np.ndarray], residuals: np.ndarray | None, parameters: int,
                label: str = "Reported regression") -> None:
    pending = _samples.get()
    if pending is not None:
        pending.append(RegressionSample(series, residuals, parameters, label))


def inspect_beta(x: np.ndarray, y: np.ndarray, beta: float, label: str) -> None:
    inspect_fit({"x": x, "y": y}, (y - y.mean()) - beta * (x - x.mean()), 2, label)


def short_sample_warning(n: int, minimum: int, label: str) -> dict[str, Any]:
    return {"code": "too_few_observations", "fit": label, "n": n, "minimum": minimum,
            "message": "The regression has too few observations for firm inference."}


def warnings_for(sample: RegressionSample) -> list[dict]:
    warnings = []
    n = min((len(series) for series in sample.series.values()), default=0)
    minimum = max(30, 8 * sample.parameters)
    if n < minimum:
        warnings.append(short_sample_warning(n, minimum, sample.label))
    for name, values in sample.series.items():
        if len(values) < 30 or not np.isfinite(values).all() or np.ptp(values) == 0:
            continue
        tested = diagnostic_stationarity(tuple(values))
        if tested is not None and tested[1] < .05:
            adf, kpss = tested
            warnings.append({"code": "non_stationary_input", "fit": sample.label, "series": name,
                             "n": len(values), "pAdf": adf, "pKpss": kpss,
                             "message": "This series shows changes in its level or spread over time."})
    errors = sample.residuals
    if errors is not None and len(errors) >= 12 and np.isfinite(errors).all() and np.ptp(errors) > 0:
        correlations = acf(errors, nlags=4, fft=True)[1:]
        greatest = int(np.argmax(abs(correlations)))
        p = float(acorr_ljungbox(errors, lags=[4], return_df=True)["lb_pvalue"].iloc[0])
        if p < .01 and abs(correlations[greatest]) >= .3:
            warnings.append({"code": "heavy_residual_autocorrelation", "fit": sample.label,
                             "pLjungBox": p, "lag": greatest + 1, "correlation": float(correlations[greatest]),
                             "message": "Large regression errors tend to be followed by related errors."})
    return warnings


def attach_warnings(result, warnings: list[dict]) -> None:
    result.params["assumptionWarnings"] = json.dumps(warnings)
    if result.payload.kind == "lens":
        result.payload.data["assumptionWarnings"] = warnings


def run_with_warnings(run, ctx):
    pending: list[RegressionSample] = []
    token = _samples.set(pending)
    try:
        result = run(ctx)
    finally:
        _samples.reset(token)
    if not pending:
        numeric = {name: series.loc[ctx.range_from:ctx.range_to].to_numpy(dtype=float) for name, series in ctx.inputs.items()
                   if getattr(series.dtype, "kind", "") in {"i", "u", "f"}}
        if numeric:
            pending.append(RegressionSample(numeric, None, len(numeric), "Selected regression inputs"))
    warnings = [warning for sample in pending for warning in warnings_for(sample)]
    attach_warnings(result, warnings)
    return result
