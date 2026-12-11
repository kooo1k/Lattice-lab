"""Local adapters for the frozen study contract."""
import re

import numpy as np
import pandas as pd
from lattice_contracts.models import (
    Assumption,
    MethodInfo,
    PaneLine,
    Range,
    Stat,
    StudyResult,
)

from lattice_quant.helpers import aligned_frame, positive_integer
from lattice_quant.registry import ModelContext, verdict_from_q

VERSION = "0.1.0"


def pair(ctx: ModelContext) -> pd.DataFrame:
    selected = {}
    for role in ("x", "y"):
        key = str(ctx.params.get(role, role))
        if key not in ctx.inputs and role in ctx.inputs:
            key = role
        if key not in ctx.inputs:
            raise ValueError(f"missing input: {role}")
        selected[role] = ctx.inputs[key]
    frame = aligned_frame(selected)
    start, end = pd.Timestamp(ctx.range_from), pd.Timestamp(ctx.range_to)
    if start.tz is None or end.tz is None or start > end:
        raise ValueError("range must contain ordered timezone-aware timestamps")
    frame = frame.loc[start:end]
    if len(frame) < 30:
        raise ValueError("insufficient_data: at least 30 observations in range required")
    return frame


def window_slices(
    index: pd.DatetimeIndex, window: object, min_obs: int,
) -> list[tuple[int, int]]:
    """Calendar windows are right-closed; numeric windows count observations."""
    if isinstance(window, str):
        if not re.fullmatch(r"[1-9][0-9]*[DdhH]", window):
            raise ValueError("window must be a positive observation count or duration like 60D")
        duration = pd.Timedelta(window[:-1] + ("D" if window[-1].lower() == "d" else "h"))
        starts = index.searchsorted(index - duration, side="right")
        required = min_obs
    else:
        count = positive_integer(window, "window", min_obs)
        starts = np.maximum(0, np.arange(len(index)) - count + 1)
        required = count
    return [(int(start), end + 1) for end, start in enumerate(starts)
            if end + 1 - start >= required]


def study_result(
    ctx: ModelContext, study_id: str, params: dict[str, str | float],
    lines: list[PaneLine], stats: list[Stat], formula: str,
    assumptions: list[Assumption], snippet: str,
) -> StudyResult:
    from lattice_contracts.models import PanePayload, RefLine

    q = max(stat.q for stat in stats)
    return StudyResult(
        study_id=study_id,
        params={**{role: str(ctx.params[role]) for role in ("x", "y") if role in ctx.params},
                **params},
        range=Range(from_=ctx.range_from, to=ctx.range_to),
        verdict=verdict_from_q(q, all(s.ci[0] > 0 or s.ci[1] < 0 for s in stats)),
        stats=stats,
        payload=PanePayload(title=study_id.replace("_", " "), lines=lines,
                            ref_lines=[RefLine(value=0, label="0")]),
        method=MethodInfo(model=study_id, version=VERSION, formula=formula,
                          assumptions=[Assumption(name="aligned finite UTC inputs", ok=True,
                                                  detail="Validated; no implicit transforms.")]
                          + assumptions),
        provenance=ctx.provenance, python_snippet=snippet)
