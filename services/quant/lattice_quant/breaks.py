"""Fixed-count Bai-Perron regression segmentation and CUSUM stability testing."""
from dataclasses import dataclass

import numpy as np
import ruptures as rpt
import statsmodels.api as sm
from lattice_contracts.models import (
    Assumption,
    Marker,
    OverlayPayload,
    Stat,
    StudyInput,
    StudyResult,
)
from statsmodels.stats.diagnostic import breaks_cusumolsresid

from lattice_quant.regression_warnings import inspect_fit
from lattice_quant.helpers import positive_integer
from lattice_quant.registry import ModelContext
from lattice_quant.study_helpers import pair
from lattice_quant.test_support import definition, install, result

QUESTION = "Is the regression relationship stable over the selected range?"


@dataclass(frozen=True)
class BreakResult:
    statistic: float
    p: float
    breakpoints: list[int]
    rss: float


def regression_breaks(values: np.ndarray, n_breaks: int = 1,
                      min_segment: int = 30, jump: int = 5) -> BreakResult:
    n_breaks = positive_integer(n_breaks, "n_breaks", 0)
    min_segment = positive_integer(min_segment, "min_segment", 3)
    jump = positive_integer(jump, "jump")
    if (values.ndim != 2 or values.shape[1] != 2 or not np.isfinite(values).all()
            or len(values) < max(30, (n_breaks + 1) * min_segment)):
        raise ValueError("insufficient_data: each regression segment must meet min_segment")
    x, y = values.T
    design = sm.add_constant(x, has_constant="add")
    if np.linalg.matrix_rank(design) < 2:
        raise ValueError("regression requires a nonconstant predictor")
    fit = sm.OLS(y, design).fit()
    inspect_fit({"x": x, "y": y}, fit.resid, 2, "Pooled break-test fit")
    if fit.ssr <= np.finfo(float).eps * max(1, float(y @ y)):
        raise ValueError("CUSUM requires nonzero residual variance")
    statistic, p, _ = breaks_cusumolsresid(fit.resid, ddof=2)
    # CostLinear's first column is y, remaining columns are regressors including constant.
    signal = np.column_stack([y, x, np.ones(len(x))])
    if n_breaks:
        try:
            endpoints = rpt.Dynp(model="linear", min_size=min_segment, jump=jump).fit(
                signal).predict(n_bkps=n_breaks)
        except rpt.exceptions.BadSegmentationParameters as exc:
            raise ValueError("insufficient_data: no admissible segmentation on the search grid") from exc
    else:
        endpoints = [len(values)]
    start, rss = 0, 0.0
    for end in endpoints:
        local_x, local_y = design[start:end], y[start:end]
        if np.linalg.matrix_rank(local_x) < 2:
            raise ValueError("selected segment has a singular regression design")
        residual = local_y - local_x @ np.linalg.lstsq(local_x, local_y, rcond=None)[0]
        rss += float(residual @ residual)
        start = end
    return BreakResult(float(statistic), float(p), endpoints[:-1], rss)


def run(ctx: ModelContext) -> StudyResult:
    frame = pair(ctx)
    count = positive_integer(ctx.params.get("n_breaks", 1), "n_breaks", 0)
    minimum = positive_integer(ctx.params.get("min_segment", 30), "min_segment", 3)
    jump = positive_integer(ctx.params.get("jump", 5), "jump")
    tested = regression_breaks(frame.to_numpy(), count, minimum, jump)
    return result(ctx, "structural_break_test", QUESTION,
                  Stat(name="CUSUM", value=tested.statistic, p=tested.p),
                  "min sum_segment SSR(y ~ 1+x); CUSUM=max|cumsum(OLS residuals)|/scale",
                  "CUSUM p-value tests pooled-regression instability; q=p for this test. "
                  "Break count is prespecified, locations minimize segmented SSR and have no "
                  "location confidence intervals. Grid spacing is jump observations. "
                  "A fitted break does not itself establish a significant break.",
                  "import numpy as np\nfrom lattice_quant.breaks import regression_breaks\n"
                  f"tested = regression_breaks(np.column_stack([x, y]), {count}, {minimum}, {jump})\n"
                  "print(tested.statistic, tested.p, tested.breakpoints)",
                  params={"n_breaks": count, "min_segment": minimum, "jump": jump},
                  extra=[Stat(name="Segmented SSR", value=tested.rss)]
                  + [Stat(name=f"Break {i + 1} observation", value=b)
                     for i, b in enumerate(tested.breakpoints)],
                  assumptions=[Assumption(name="CUSUM error calibration", ok=False,
                                          detail="Not established; asymptotic calibration assumes "
                                          "stable, weakly dependent homoskedastic errors under H0. "
                                          "CUSUM can have low power for pure slope changes.")])


def overlay(ctx: ModelContext) -> StudyResult:
    tested = run(ctx)
    index = pair(ctx).index
    markers = [Marker(t=index[int(s.value)].isoformat(), label=s.name, kind="break")
               for s in tested.stats[2:]]
    tested.study_id = "structural_breaks"
    tested.method.model = "structural_breaks"
    tested.payload = OverlayPayload(markers=markers)
    return tested


inputs = [StudyInput(name="n_breaks", kind="number", default=1),
          StudyInput(name="min_segment", kind="number", default=30),
          StudyInput(name="jump", kind="number", default=5)]
install(definition("structural_break_test", QUESTION, "Bai-Perron dynamic program; OLS CUSUM", inputs), run)
overlay_def = definition("structural_breaks", QUESTION, "Regression break markers; OLS CUSUM", inputs)
overlay_def.category, overlay_def.placement = "overlay", "overlay"
install(overlay_def, overlay)
