"""QE-26 historical stress replays.

Stress windows are found in the data: the reference series' largest peak-to-trough drawdowns in the sample (each
episode runs from a running high to its lowest point before the next new high, so episodes never overlap). A
holdings set (one or more instruments with weights, bought at the start of each window and held) is replayed
through every window. The loss distribution compares the holdings' daily returns inside the stress windows with
the other days; a one-sided Mann-Whitney test asks whether stress days are worse.
Inputs are percent log returns, aligned on shared dates.
"""
from __future__ import annotations

import json
from dataclasses import dataclass

import numpy as np
import pandas as pd
from lattice_contracts.models import Assumption, LensPayload, MethodInfo, Range, Stat, StudyDef, StudyInput, StudyResult
from scipy.stats import mannwhitneyu

from lattice_quant.evidence import check, evidence_note
from lattice_quant.helpers import ObservationShortfall, positive_integer
from lattice_quant.registry import Model, ModelContext, register
from lattice_quant.study_helpers import VERSION
from lattice_quant.verdicts import from_q

STUDY_ID = "stress_replay"
QUESTION = "How would these holdings have done in the worst stretches in the data?"
QUANTILES = (0.01, 0.05, 0.25, 0.5, 0.75, 0.95)


@dataclass(frozen=True)
class Episode:
    peak: int      # index of the running high (the window starts the day after)
    trough: int    # index of the lowest point
    depth: float   # simple-return fall from peak to trough, as a fraction (negative)


def drawdown_episodes(log_returns: np.ndarray) -> list[Episode]:
    """Every peak-to-trough episode of the cumulative path, deepest first. Returns in percent log units."""
    level = np.concatenate([[0.0], np.cumsum(np.asarray(log_returns, dtype=float) / 100)])
    episodes: list[Episode] = []
    peak = 0
    for i in range(1, len(level) + 1):
        if i == len(level) or level[i] >= level[peak]:
            if i - peak > 1:
                seg = level[peak + 1:i]
                trough = peak + 1 + int(np.argmin(seg))
                depth = float(np.expm1(level[trough] - level[peak]))
                if depth < 0:
                    episodes.append(Episode(peak, trough, depth))
            peak = i if i < len(level) else peak
    return sorted(episodes, key=lambda e: e.depth)


def replay(log_returns: np.ndarray, weights: np.ndarray, start: int, end: int) -> dict[str, float]:
    """Buy-and-hold over days start..end-1 (0-based return rows): total return, worst day and max drawdown, %."""
    r = np.asarray(log_returns, dtype=float)[start:end] / 100
    growth = np.exp(np.cumsum(r, axis=0))                  # each holding's value, start = 1
    value = np.concatenate([[1.0], growth @ weights])      # portfolio value, weights fixed at the start
    daily = value[1:] / value[:-1] - 1
    peak = np.maximum.accumulate(value)
    return {"total": float(100 * (value[-1] - 1)), "worstDay": float(100 * daily.min()),
            "maxDrawdown": float(100 * (value / peak - 1).min())}


def portfolio_daily(log_returns: np.ndarray, weights: np.ndarray) -> np.ndarray:
    """Daily simple return of a portfolio rebalanced to `weights` each day, in percent (the loss distribution)."""
    return 100 * (np.expm1(np.asarray(log_returns, dtype=float) / 100) @ weights)


def _weights(raw: object, n: int) -> np.ndarray:
    if raw in (None, ""):
        return np.full(n, 1 / n)
    parts = [float(v) for v in (raw.split(",") if isinstance(raw, str) else [raw])]
    if len(parts) != n or not np.all(np.isfinite(parts)) or sum(parts) <= 0 or min(parts) < 0:
        raise ValueError(f"weights must be {n} non-negative numbers, one per holding, with a positive sum")
    w = np.array(parts)
    return w / w.sum()


def _distribution(values: np.ndarray) -> dict[str, float]:
    return {f"p{int(q * 100):02d}": float(np.quantile(values, q)) for q in QUANTILES} | {
        "min": float(values.min()), "max": float(values.max()), "mean": float(values.mean()), "n": int(len(values)),
    }


def _contributors(holdings: list[str], weights: np.ndarray, losses: np.ndarray) -> list[dict]:
    return sorted([{"instrumentId": key, "weight": float(weight), "lossContribution": float(loss)}
                   for key, weight, loss in zip(holdings, weights, losses, strict=True)],
                  key=lambda item: -item["lossContribution"])[:5]


def run(ctx: ModelContext) -> StudyResult:
    ref = str(ctx.params.get("x", "btc"))
    holdings = [str(ctx.params.get("y", ref))]
    for member in str(ctx.params.get("series") or "").split(","):
        if member.strip() and member.strip() not in holdings:
            holdings.append(member.strip())
    missing = [k for k in [ref, *holdings] if k not in ctx.inputs]
    if missing:
        raise ValueError(f"missing input: {', '.join(missing)}")
    frame = pd.DataFrame({k: ctx.inputs[k] for k in dict.fromkeys([ref, *holdings])}).dropna()
    frame = frame.loc[pd.Timestamp(ctx.range_from):pd.Timestamp(ctx.range_to)]
    count = positive_integer(ctx.params.get("windows", 5), "windows")
    weights = _weights(ctx.params.get("weights"), len(holdings))
    if len(frame) < 60:
        raise ObservationShortfall("At least 60 aligned days are needed to find stress windows.", len(frame), 60)

    episodes = [e for e in drawdown_episodes(frame[ref].to_numpy()) if e.trough - e.peak >= 2][:count]
    if not episodes:
        raise ObservationShortfall("The reference has no drawdown lasting two days or more in this range.", 0, 1)
    held = frame[holdings].to_numpy()
    dates = frame.index
    windows, rows = [], []
    stress = np.zeros(len(frame), dtype=bool)
    for e in episodes:
        # Level index i is the close after return row i-1: the window's returns are rows peak..trough-1.
        start, end = e.peak, e.trough
        out = replay(held, weights, start, end)
        stress[start:end] = True
        first = dates[start - 1] if start > 0 else dates[0]
        losses = -100 * weights * np.expm1(held[start:end].sum(axis=0) / 100)
        windows.append({"from": first.isoformat(), "to": dates[end - 1].isoformat(), "days": end - start,
                        "referenceFall": 100 * e.depth, "topContributors": _contributors(holdings, weights, losses),
                        **out})
        rows.append([f"{first:%d %b %Y} to {dates[end - 1]:%d %b %Y}", end - start, 100 * e.depth,
                     out["total"], out["worstDay"], out["maxDrawdown"]])

    daily = portfolio_daily(held, weights)
    inside, outside = daily[stress], daily[~stress]
    if len(outside) < 10:
        raise ObservationShortfall("Too few days outside the stress windows to compare.", len(outside), 10)
    if len(inside) < 5:
        raise ObservationShortfall("Too few days inside the stress windows to compare.", len(inside), 5)
    test = mannwhitneyu(inside, outside, alternative="less")
    p = float(test.pvalue)
    effect = float(inside.mean() - outside.mean())
    se = float(np.sqrt(inside.var(ddof=1) / len(inside) + outside.var(ddof=1) / len(outside)))
    note = evidence_note(effect, se, len(daily), "% a day", "stress-day mean return minus other days",
                         [check("Mann-Whitney p", p, 0.05, scale=0.05)], one_sided=True, expected_sign=-1)
    dist = {"stress": _distribution(inside) | {"worst": float(inside.min())},
            "other": _distribution(outside) | {"worst": float(outside.min())}}
    daily_losses = -100 * weights * np.expm1(held[stress] / 100)
    edges = np.linspace(min(daily.min(), -1e-9), max(daily.max(), 1e-9), 31)
    hist = {"edges": edges.tolist(), "stress": np.histogram(inside, edges)[0].tolist(),
            "other": np.histogram(outside, edges)[0].tolist()}
    stats = [Stat(name="Stress-day returns lower (Mann-Whitney U)", value=float(test.statistic), p=p, q=p),
             Stat(name="Stress-day mean return, %", value=float(inside.mean())),
             Stat(name="Other-day mean return, %", value=float(outside.mean())),
             Stat(name="Worst replayed window, %", value=min(w["total"] for w in windows)),
             Stat(name="Stress days", value=int(stress.sum()))]
    return StudyResult(
        study_id=STUDY_ID,
        params={"x": ref, "y": holdings[0], "holdings": ",".join(holdings),
                "weights": ",".join(f"{w:.4g}" for w in weights), "windows": len(windows),
                "evidenceNote": json.dumps(note)},
        range=Range(from_=ctx.range_from, to=ctx.range_to),
        verdict=from_q(p, effect < 0),
        stats=stats,
        payload=LensPayload(lens="table", title="Historical stress replays", data={
            "columns": ["Stress window", "Days", "Reference fall, %", "Holdings return, %", "Worst day, %",
                        "Max drawdown, %"],
            "rows": rows, "windows": windows, "distribution": dist, "histogram": hist,
            "lossDistribution": {"stress": _distribution(-inside), "other": _distribution(-outside)},
            "topContributors": _contributors(holdings, weights, daily_losses.mean(axis=0)),
            "holdings": holdings, "weights": weights.tolist(), "reference": ref}),
        method=MethodInfo(
            model=STUDY_ID, version=VERSION,
            formula="windows = largest peak-to-trough drawdowns of the reference; holdings bought at each window "
                    "start and held; Mann-Whitney U: stress-day returns < other-day returns",
            assumptions=[
                Assumption(name="windows from the reference's own history", ok=True,
                           detail="The stress windows are the deepest drawdowns in the selected range, not chosen by hand."),
                Assumption(name="raw daily returns", ok=True, detail="Extreme days are kept as recorded."),
                Assumption(name="past stress repeats", ok=False,
                           detail="A replay shows what happened in these windows; a future stress can be deeper or "
                                  "hit the holdings differently."),
                Assumption(name="windows chosen from the same data", ok=False,
                           detail="The windows are selected on the reference's worst days, so when the holdings "
                                  "include the reference the test is not an independent check."),
            ]),
        provenance=ctx.provenance,
        python_snippet=("import numpy as np\nfrom lattice_quant.stress_replay import drawdown_episodes, replay\n"
                        "# ref: reference percent log returns; held: holdings returns, one column each\n"
                        f"for e in drawdown_episodes(ref)[:{count}]:\n"
                        f"    print(e, replay(held, np.array({weights.round(4).tolist()}), e.peak, e.trough))"),
    )


register(Model(StudyDef(id=STUDY_ID, name="Stress replay", category="risk", placement="lens", question=QUESTION,
                        method="Largest reference drawdowns; buy-and-hold replay; Mann-Whitney on stress-day losses",
                        inputs=[StudyInput(name="x", kind="instrument", default="btc"),
                                StudyInput(name="y", kind="instrument", default="btc"),
                                StudyInput(name="series", kind="choice", default=""),
                                StudyInput(name="weights", kind="choice", default=""),
                                StudyInput(name="windows", kind="number", default=5)]),
               VERSION, run, min_obs=60))
