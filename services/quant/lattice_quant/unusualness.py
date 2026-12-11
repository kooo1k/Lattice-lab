"""Latest observation versus historical observations, excluding the latest value."""
import numpy as np
import pandas as pd
from lattice_contracts.models import Assumption, Stat, StudyInput, StudyResult
from numpy.typing import ArrayLike
from statsmodels.stats.proportion import proportion_confint

from lattice_quant.helpers import aligned_frame
from lattice_quant.registry import ModelContext
from lattice_quant.test_support import definition, install, result

QUESTION = "How unusual is the latest observation relative to its history?"


def unusualness(values: ArrayLike) -> tuple[float, float, float, tuple[float, float]]:
    values = np.asarray(values, dtype=float)
    if values.ndim != 1 or len(values) < 30 or not np.isfinite(values).all():
        raise ValueError("insufficient_data: at least 30 finite observations required")
    history, latest = values[:-1], values[-1]
    sd = history.std(ddof=1)
    if sd <= 0:
        raise ValueError("historical variance must be positive")
    below, above = int((history <= latest).sum()), int((history >= latest).sum())
    percentile = below / len(history)
    p = min(1.0, 2 * (1 + min(below, above)) / len(values))
    low, high = proportion_confint(below, len(history), alpha=0.05, method="beta")
    return float((latest - history.mean()) / sd), percentile, p, (float(low), float(high))


def run(ctx: ModelContext) -> StudyResult:
    key = str(ctx.params.get("y", "y"))
    if key not in ctx.inputs:
        if "y" in ctx.inputs:
            key = "y"
        elif len(ctx.inputs) == 1:
            key = next(iter(ctx.inputs))
        else:
            raise ValueError("missing input: y")
    frame = aligned_frame({"y": ctx.inputs[key]})
    start, end = pd.Timestamp(ctx.range_from), pd.Timestamp(ctx.range_to)
    if start.tz is None or end.tz is None or start > end:
        raise ValueError("range must be ordered and timezone-aware")
    values = frame.loc[start:end, "y"].to_numpy()
    z, percentile, p, ci = unusualness(values)
    return result(ctx, "unusualness", QUESTION, Stat(name="Z-score", value=z, p=p),
                  "z=(latest-mean(history))/sd(history,ddof=1); ECDF=P(history<=latest)",
                  "Two-sided add-one empirical tail p-value; ties counted inclusively. "
                  "Percentile CI is a 95% Clopper-Pearson interval under independent history. "
                  "q=p for one prespecified latest-observation test.",
                  "from lattice_quant.unusualness import unusualness\n"
                  "z, percentile, p, ci = unusualness(y)\nprint(z, percentile, p, ci)",
                  extra=[Stat(name="Empirical percentile", value=percentile, ci=ci, p=p)],
                  assumptions=[Assumption(name="exchangeable observations", ok=False,
                                          detail="Not established; tail calibration and binomial "
                                          "interval require exchangeable independent history.")])


study = definition("unusualness", QUESTION, "Historical z-score; ECDF; empirical tail test")
study.inputs = [StudyInput(name="y", kind="instrument")]
install(study, run)
