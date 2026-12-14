"""Date the changes in a pair's correlation or directed beta (GR-04)."""

import json

import numpy as np
from lattice_contracts.models import Assumption, LensPayload, MethodInfo, Range, Stat, StudyDef, StudyInput, StudyResult
from scipy.stats import norm

from lattice_quant.edges import _hac
from lattice_quant.evidence import check, evidence_note
from lattice_quant.helpers import ObservationShortfall, aligned_frame, positive_integer
from lattice_quant.regression_warnings import inspect_beta
from lattice_quant.registry import Model, ModelContext, register, verdict_from_q

STUDY_ID = "edge_change"
VERSION = "0.1.0"


def _estimates(x: np.ndarray, y: np.ndarray, metric: str) -> tuple[np.ndarray, np.ndarray]:
    x, y = x - x.mean(axis=1, keepdims=True), y - y.mean(axis=1, keepdims=True)
    xx, yy = (x ** 2).sum(axis=1), (y ** 2).sum(axis=1)
    xy = (x * y).sum(axis=1)
    if metric == "beta":
        beta = xy / xx
        return beta, x * (y - beta[:, None] * x) / xx[:, None]
    rho = np.clip(xy / np.sqrt(xx * yy), -1, 1)
    zx, zy = x / np.sqrt(xx[:, None]), y / np.sqrt(yy[:, None])
    return rho, zx * zy - rho[:, None] * (zx ** 2 + zy ** 2) / 2


def _state(prior: float, current: float, prior_p: float, current_p: float, change_p: float) -> str:
    if change_p > .05:
        return "unchanged"
    if prior_p <= .05 and (current_p > .05 or prior * current < 0):
        return "broken"
    if prior_p > .05 and current_p <= .05:
        return "new"
    if prior_p <= .05 and current_p <= .05:
        return "strengthened" if abs(current) > abs(prior) else "weakened"
    return "unchanged"


def run(ctx: ModelContext) -> StudyResult:
    x, y = str(ctx.params["x"]), str(ctx.params["y"])
    if x == y:
        raise ValueError("Select two distinct series to compare.")
    window = positive_integer(ctx.params.get("window", 60), "window", 12)
    metric = str(ctx.params.get("metric", "beta"))
    if metric not in {"beta", "correlation"}:
        raise ValueError("metric must be beta or correlation")
    frame = aligned_frame({key: ctx.inputs[key] for key in (x, y)}, min_obs=2 * window)
    frame = frame.loc[ctx.range_from:ctx.range_to]
    if len(frame) < 2 * window:
        raise ObservationShortfall("Each edge comparison needs two complete windows.", len(frame), 2 * window)

    chunks = np.lib.stride_tricks.sliding_window_view(frame.to_numpy(), window, axis=0)
    valid = (np.ptp(chunks[:, 0], axis=1) > 0) & (np.ptp(chunks[:, 1], axis=1) > 0)
    ends = np.flatnonzero(valid[window:] & valid[:-window]) + window
    if not len(ends):
        raise ObservationShortfall("No adjacent windows have varying inputs.", 0, 2)
    prior_chunks, current_chunks = chunks[ends - window], chunks[ends]
    prior, prior_i = _estimates(prior_chunks[:, 0], prior_chunks[:, 1], metric)
    current, current_i = _estimates(current_chunks[:, 0], current_chunks[:, 1], metric)
    prior_lo, prior_hi, prior_p = _hac(prior_i, prior)
    current_lo, current_hi, current_p = _hac(current_i, current)
    if metric == "correlation":
        prior_lo, prior_hi = np.clip(prior_lo, -1, 1), np.clip(prior_hi, -1, 1)
        current_lo, current_hi = np.clip(current_lo, -1, 1), np.clip(current_hi, -1, 1)
    change = current - prior
    # The pooled design has two window intercepts and two slopes. Keep Bartlett cross-boundary covariances.
    influence = np.column_stack([-prior_i, current_i]) * np.sqrt((2 * window - 2) / (2 * window - 4))
    low, high, p = _hac(influence, change)
    points = []
    for i, end in enumerate(ends):
        previous = {"from": frame.index[end - window].isoformat(), "to": frame.index[end - 1].isoformat(),
                    "estimate": float(prior[i]), "ci": [float(prior_lo[i]), float(prior_hi[i])], "p": float(prior_p[i])}
        recent = {"from": frame.index[end].isoformat(), "to": frame.index[end + window - 1].isoformat(),
                  "estimate": float(current[i]), "ci": [float(current_lo[i]), float(current_hi[i])],
                  "p": float(current_p[i])}
        points.append({"date": recent["to"], "previous": previous, "current": recent, "change": float(change[i]),
                       "ci": [float(low[i]), float(high[i])], "p": float(p[i]),
                       "status": _state(prior[i], current[i], prior_p[i], current_p[i], p[i]),
                       "directionReversed": bool(prior[i] * current[i] < 0 and max(p[i], prior_p[i], current_p[i]) <= .05)})
    latest = points[-1]
    if metric == "beta":
        inspect_beta(*current_chunks[-1], current[-1], "Latest comparison window")
    note = evidence_note(latest["change"], float((high[-1] - low[-1]) / (2 * norm.ppf(.975))),
                         2 * window, metric, f"Change in {metric}", [check("Change between windows", latest["p"], .05)])
    finding = (f"The latest {metric} changed direction and differs between windows."
               if latest["directionReversed"] else
               f"The {metric} difference was not distinguishable from zero in the latest windows."
               if latest["p"] > .05 else
               f"The {metric} differs between the latest windows; link status is {latest['status']}.")
    return StudyResult(
        study_id=STUDY_ID, range=Range(from_=ctx.range_from, to=ctx.range_to),
        params={"x": x, "y": y, "metric": metric, "window": window, "evidenceNote": json.dumps(note)},
        stats=[Stat(name=f"Change in {metric}", value=latest["change"], p=latest["p"], ci=tuple(latest["ci"]))],
        verdict=verdict_from_q(latest["p"]), provenance=ctx.provenance,
        payload=LensPayload(lens="table", title="Has the link changed?",
                            data={"columns": ["Date", "Previous", "Current", "Change", "p", "Link"],
                                  "rows": [[point["date"], point["previous"]["estimate"], point["current"]["estimate"],
                                            point["change"], point["p"], point["status"]] for point in points],
                                  "latest": latest, "points": points, "finding": finding}),
        method=MethodInfo(model=STUDY_ID, version=VERSION, assumptions=[
            Assumption(name="Adjacent, nonoverlapping observations per comparison", ok=True,
                       detail="Compares the current window with the immediately preceding window of equal length."),
            Assumption(name="Pointwise inference", ok=False,
                       detail="Newey–West tests compare a single pair. Earlier rolling comparisons are exploratory "
                              "and p-values are not adjusted across dates."),
        ]),
    )


register(Model(StudyDef(id=STUDY_ID, name="Has the link changed?", question="Has the link changed?",
                        category="lens", placement="lens", method="Adjacent-window estimate differences with Newey–West",
                        inputs=[StudyInput(name="x", kind="instrument"), StudyInput(name="y", kind="instrument"),
                                StudyInput(name="window", kind="number", default=60),
                                StudyInput(name="metric", kind="choice", default="beta",
                                           options=["beta", "correlation"])]), VERSION, run, min_obs=24))
