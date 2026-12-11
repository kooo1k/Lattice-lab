"""Correlation reference methods and the rolling multi-horizon pane."""
from dataclasses import dataclass

import numpy as np
import pandas as pd
from lattice_contracts.models import (
    Assumption,
    PaneLine,
    Stat,
    StudyDef,
    StudyInput,
    StudyResult,
)
from numpy.typing import ArrayLike, NDArray
from scipy import stats
from statsmodels.stats.multitest import multipletests

from lattice_quant.bootstrap import stationary_interval
from lattice_quant.registry import Model, ModelContext, register
from lattice_quant.study_helpers import VERSION, pair, study_result, window_slices


@dataclass(frozen=True)
class Correlation:
    value: float
    p: float


def correlation_suite(x: ArrayLike, y: ArrayLike) -> dict[str, Correlation]:
    """Pearson, Spearman and Kendall; nominal p-values assume independent rows."""
    x, y = np.asarray(x, dtype=float), np.asarray(y, dtype=float)
    if (x.ndim != 1 or x.shape != y.shape or len(x) < 3
            or not np.isfinite(x).all() or not np.isfinite(y).all()
            or np.ptp(x) == 0 or np.ptp(y) == 0):
        raise ValueError("correlations require aligned, finite, nonconstant vectors")
    methods = {"pearson": stats.pearsonr, "spearman": stats.spearmanr,
               "kendall": stats.kendalltau}
    return {name: Correlation(float(r.statistic), float(r.pvalue))
            for name, method in methods.items() for r in [method(x, y)]}


def _rho(values: NDArray[np.float64]) -> float:
    x, y = values[:, 0], values[:, 1]
    if np.ptp(x) == 0 or np.ptp(y) == 0:
        return np.nan
    return float(np.corrcoef(x, y)[0, 1])


def _rho_batch(values: NDArray[np.float64]) -> NDArray[np.float64]:
    centered = values - values.mean(axis=1, keepdims=True)
    x, y = centered[:, :, 0], centered[:, :, 1]
    denominator = np.sqrt((x ** 2).sum(axis=1) * (y ** 2).sum(axis=1))
    return np.divide((x * y).sum(axis=1), denominator,
                     out=np.full(len(values), np.nan), where=denominator > 0)


def run(ctx: ModelContext) -> StudyResult:
    frame = pair(ctx)
    windows = str(ctx.params.get("window", "7D,30D,60D")).split(",")
    # A numeric contract window counts observations; a comma list uses durations.
    if isinstance(ctx.params.get("window"), (int, float)):
        windows = [ctx.params["window"]]
    if len(windows) != len(set(windows)):
        raise ValueError("windows must be distinct")
    lines, statistics, ps = [], [], []
    for window in windows:
        slices = window_slices(frame.index, window, 3)
        if isinstance(window, str):
            duration = pd.Timedelta(window[:-1] + ("D" if window[-1].lower() == "d" else "h"))
            rolling = frame.x.rolling(duration, min_periods=3).corr(frame.y)
        else:
            rolling = frame.x.rolling(int(window), min_periods=int(window)).corr(frame.y)
        rolling = rolling[np.isfinite(rolling)]
        points = [(t.isoformat(), float(value)) for t, value in rolling.items()]
        if not points or points[-1][0] != frame.index[-1].isoformat():
            raise ValueError("insufficient_data: latest correlation window is undefined")
        start, end = slices[-1]
        values = frame.iloc[start:end].to_numpy()
        interval = stationary_interval(values, _rho, block_size=min(5, len(values)), reps=399,
                                       vectorized_statistic=_rho_batch)
        # Centered two-sided bootstrap test of zero correlation, with add-one correction.
        p = float((1 + np.count_nonzero(np.abs(interval.draws - interval.estimate)
                                        >= abs(interval.estimate))) / (len(interval.draws) + 1))
        statistics.append(Stat(name=f"Pearson {window}", value=interval.estimate,
                               ci=interval.ci, p=p))
        ps.append(p)
        lines.append(PaneLine(name=f"Pearson {window}", points=points))
    for statistic, q in zip(statistics, multipletests(ps, method="fdr_bh")[1], strict=True):
        statistic.q = float(q)
    return study_result(
        ctx, "rolling_corr_multi", {"window": ctx.params.get("window", "7D,30D,60D")},
        lines, statistics, "rho = cov(x,y) / (sd(x) sd(y))",
        [Assumption(name="local stationarity", ok=False,
                    detail="Not established; stationary bootstrap assumes local weak dependence. "
                    "95% percentile intervals and centered bootstrap p-values summarize only "
                    "the latest windows; BH adjusts across these horizons, not across time.")],
        "import numpy as np\nfrom lattice_quant.bootstrap import stationary_interval\n"
        f"values = np.column_stack([x, y])[-{len(values)}:]\n"
        "result = stationary_interval(values, lambda a: np.corrcoef(a.T)[0, 1], "
        f"block_size={min(5, len(values))}, reps=399, seed=0)\nprint(result.estimate, result.ci)")


register(Model(StudyDef(
    id="rolling_corr_multi", name="Rolling correlations", category="time_series",
    placement="pane", question="How does the link change across horizons?",
    method="Pearson; stationary bootstrap 95% CI; BH across latest horizons",
    inputs=[StudyInput(name="x", kind="instrument"), StudyInput(name="y", kind="instrument"),
            StudyInput(name="window", kind="window", default="7D,30D,60D")]), VERSION, run))
