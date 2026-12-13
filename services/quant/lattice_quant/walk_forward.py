"""Expanding-window forecasts and a nested-model Clark-West loss test."""
from dataclasses import dataclass

import numpy as np
import statsmodels.api as sm
from lattice_contracts.models import Assumption, Stat, StudyInput, StudyResult
from scipy.stats import norm

from lattice_quant.regression_warnings import inspect_fit
from lattice_quant.helpers import positive_integer
from lattice_quant.registry import ModelContext
from lattice_quant.study_helpers import pair
from lattice_quant.test_support import definition, install, result

QUESTION = "Does lagged X improve Y forecasts on observations withheld from training?"


@dataclass(frozen=True)
class ForecastResult:
    baseline: np.ndarray
    augmented: np.ndarray
    actual: np.ndarray
    adjusted_gain: float
    raw_gain: float
    ci: tuple[float, float]
    p: float


def expanding_forecasts(values: np.ndarray, train_size: int = 120) -> ForecastResult:
    train_size = positive_integer(train_size, "train_size", 30)
    if (values.ndim != 2 or values.shape[1] != 2 or not np.isfinite(values).all()
            or len(values) < train_size + 31):
        raise ValueError(f"insufficient_data: at least {train_size + 31} observations required")
    x, y = values.T
    target = y[1:]
    base_design = np.column_stack([np.ones(len(y) - 1), y[:-1]])
    full_design = np.column_stack([base_design, x[:-1]])
    base, full = [], []
    for origin in range(train_size, len(target)):
        for design, forecasts in [(base_design, base), (full_design, full)]:
            coefficients, _, rank, _ = np.linalg.lstsq(design[:origin], target[:origin], rcond=None)
            if rank < design.shape[1]:
                raise ValueError("forecast training design is singular")
            forecasts.append(float(design[origin] @ coefficients))
    base, full = np.asarray(base), np.asarray(full)
    actual = target[train_size:]
    inspect_fit({"x": x[-len(actual):], "y": actual}, actual - full, 3, "Held-out forecast errors")
    raw = (actual - base) ** 2 - (actual - full) ** 2
    adjusted = raw + (base - full) ** 2
    lags = int(np.floor(4 * (len(adjusted) / 100) ** (2 / 9)))
    inference = sm.OLS(adjusted, np.ones((len(adjusted), 1))).fit(
        cov_type="HAC", cov_kwds={"maxlags": lags, "use_correction": True}, use_t=False)
    if not np.isfinite(inference.bse[0]) or inference.bse[0] <= 0:
        raise ValueError("forecast loss uncertainty is undefined")
    low, high = inference.conf_int()[0]
    return ForecastResult(base, full, actual, float(adjusted.mean()), float(raw.mean()),
                          (float(low), float(high)), float(norm.sf(inference.tvalues[0])))


def run(ctx: ModelContext) -> StudyResult:
    train_size = positive_integer(ctx.params.get("train_size", 120), "train_size", 30)
    tested = expanding_forecasts(pair(ctx).to_numpy(), train_size)
    return result(ctx, "walk_forward", QUESTION,
                  Stat(name="Clark-West adjusted MSE gain", value=tested.adjusted_gain,
                       ci=tested.ci, p=tested.p),
                  "CW_t=e_base,t^2-e_full,t^2+(f_base,t-f_full,t)^2; H1: mean(CW)>0",
                  "One-step expanding OLS: AR(1) baseline versus AR(1)+lagged X. "
                  "Each forecast uses only past targets. One-sided HAC normal p-value; q=p. "
                  "Significance also requires positive unadjusted out-of-sample MSE gain. "
                  "CI is a two-sided 95% interval for mean adjusted gain.",
                  "import numpy as np\nfrom lattice_quant.walk_forward import expanding_forecasts\n"
                  f"tested = expanding_forecasts(np.column_stack([x, y]), train_size={train_size})\n"
                  "print(tested.adjusted_gain, tested.ci, tested.p)",
                  params={"train_size": train_size}, effect_ok=tested.raw_gain > 0,
                  extra=[Stat(name="Raw out-of-sample MSE gain", value=tested.raw_gain),
                         Stat(name="Held-out forecasts", value=len(tested.actual))],
                  assumptions=[Assumption(name="loss differential stationarity", ok=False,
                                          detail="Not established; HAC/Clark-West calibration "
                                          "requires weak dependence and nested stable models.")])


install(definition("walk_forward", QUESTION, "Expanding OLS; Clark-West; HAC uncertainty",
                   [StudyInput(name="train_size", kind="number", default=120)]), run)
