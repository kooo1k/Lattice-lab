"""Average abnormal returns around observed macro releases."""
import numpy as np
import pandas as pd
from lattice_contracts.models import Assumption, CleaningStep, LensPayload, MethodInfo, Range, Stat, StudyDef, StudyInput, StudyResult
from scipy.stats import t

from lattice_quant.evidence import check, evidence_note
from lattice_quant.helpers import ObservationShortfall
from lattice_quant.registry import Model, ModelContext, register
from lattice_quant.study_helpers import VERSION
from lattice_quant.verdicts import adjust_fdr

WINDOWS = {"hourly": ("h", 1, 4, 24), "daily": ("D", 1, 3, 20)}
EVENT_NAMES = {"cpi": "CPI", "fomc": "FOMC", "payrolls": "Payrolls"}
MIN_EVENTS = 8
TITLE = "How did prices move around macro releases?"


def event_paths(prices: pd.Series, events: pd.Series, window: str) -> tuple[np.ndarray, dict[str, list[np.ndarray]]]:
    """Index each event to the last hourly/day boundary at or before the release."""
    unit, before, after, baseline_size = WINDOWS[window]
    step = pd.Timedelta(1, unit)
    prices = prices.sort_index()
    prices = prices[~prices.index.duplicated(keep="last")]
    prices = np.log(prices.where(prices > 0)) * 100
    offsets = np.arange(-before, after + 1)
    paths: dict[str, list[np.ndarray]] = {name: [] for name in EVENT_NAMES}
    previous_end: dict[str, pd.Timestamp] = {}
    for stamp, kind in events.sort_index().items():
        anchor = stamp.floor(unit)
        start = anchor - before * step
        end = anchor + after * step
        if kind in previous_end and start < previous_end[kind]:
            continue
        targets = pd.date_range(start - baseline_size * step, end, freq=step)
        observed = prices.reindex(targets, method="pad", tolerance=step / 2).to_numpy()
        if not np.isfinite(observed).all():
            continue
        returns = np.diff(observed)
        baseline = returns[:baseline_size].mean()
        paths[kind].append(returns[baseline_size:] - baseline)
        previous_end[kind] = end
    return offsets, paths


def _mean_interval(values: np.ndarray) -> tuple[float, float, float, float, float]:
    n = len(values)
    mean = float(np.mean(values))
    se = float(np.std(values, ddof=1) / np.sqrt(n))
    half_width = float(t.isf(.025, n - 1)) * se
    p = float(2 * t.sf(abs(mean / se), n - 1)) if se else (0. if mean else 1.)
    return mean, mean - half_width, mean + half_width, p, se


def run(ctx: ModelContext) -> StudyResult:
    window = str(ctx.params["window"])
    offsets, paths = event_paths(ctx.inputs["prices"], ctx.inputs["events"], window)
    requested = str(ctx.params["types"]).split(",")
    available = max((len(paths[kind]) for kind in requested), default=0)
    if available < MIN_EVENTS:
        raise ObservationShortfall(f"Need at least {MIN_EVENTS} complete release windows of one type; "
                                   f"the largest sample has {available}. Try a longer range or daily prices.",
                                   available, MIN_EVENTS)
    rows, tested = [], []
    for kind in requested:
        n = len(paths[kind])
        row = {"type": kind, "label": EVENT_NAMES[kind], "n": n, "path": [], "cumulative": None}
        rows.append(row)
        if n < MIN_EVENTS:
            row["reason"] = f"Only {n} complete release windows were available."
            continue
        abnormal = np.stack(paths[kind])
        cumulative = np.cumsum(abnormal, axis=1)
        row["path"].append({"offset": int(offsets[0]), "abnormal": None, "arLow": None, "arHigh": None,
                            "cumulative": 0., "carLow": 0., "carHigh": 0.})
        for i, relative in enumerate(offsets[1:]):
            ar, ar_low, ar_high, _, _ = _mean_interval(abnormal[:, i])
            car, car_low, car_high, _, _ = _mean_interval(cumulative[:, i])
            row["path"].append({"offset": int(relative), "abnormal": ar, "arLow": ar_low, "arHigh": ar_high,
                                "cumulative": car, "carLow": car_low, "carHigh": car_high})
        car, low, high, p, se = _mean_interval(cumulative[:, -1])
        row["cumulative"] = {"estimate": car, "ciLow": low, "ciHigh": high, "p": p}
        tested.append((row, se))
    qs = adjust_fdr([row["cumulative"]["p"] for row, _ in tested])
    for (row, _), q in zip(tested, qs, strict=True):
        row["cumulative"]["q"] = float(q)
    best, se = min(tested, key=lambda item: item[0]["cumulative"]["p"])
    strongest = best["cumulative"]
    primary_p = min(1., len(tested) * strongest["p"])
    surviving = [row["label"] for row, _ in tested if row["cumulative"]["q"] < .05]
    finding = (f"The average price move around {', '.join(surviving)} exceeded its pre-release baseline."
               if surviving else "None of the tested release types showed a clear move beyond its pre-release baseline.")
    note = evidence_note(strongest["estimate"], se, best["n"], "% log return",
                         f"{best['label']} cumulative abnormal return", [check("Adjusted p-value", strongest["q"], .05)])
    sources = [source.model_copy(deep=True) for source in ctx.provenance]
    if sources:
        sources[0].cleaning.append(CleaningStep(kind="calendar_align", count=sum(len(paths[k]) for k in requested),
                                               detail="Used complete timestamp-aligned windows without filling gaps."))
    stats = [Stat(name="Any release type, Bonferroni p-value", value=primary_p, p=primary_p)]
    for row, _ in tested:
        values = row["cumulative"]
        stats.append(Stat(name=f"{row['label']} cumulative abnormal return", value=values["estimate"],
                          ci=(values["ciLow"], values["ciHigh"]), p=values["p"], q=values["q"]))
    return StudyResult(
        study_id="event_study", range=Range(from_=ctx.range_from, to=ctx.range_to),
        params={"asset": str(ctx.params["asset"]), "window": window, "types": str(ctx.params["types"])},
        verdict="significant" if surviving else "not_significant", stats=stats, provenance=sources,
        payload=LensPayload(lens="table", title=TITLE,
                            data={"window": window, "offsetUnit": WINDOWS[window][0], "unit": "% log return",
                                  "baselinePeriods": WINDOWS[window][3], "events": rows, "finding": finding,
                                  "evidenceNote": note, "columns": ["Release", "Complete events", "Cumulative move (%)"],
                                  "rows": [[row["label"], row["n"], row["cumulative"]["estimate"]
                                            if row["cumulative"] is not None else None] for row in rows]}),
        method=MethodInfo(model="event_study", version=VERSION, formula="AR = log return − pre-event mean; CAR = sum(AR)",
                          assumptions=[Assumption(name="Timing and baseline", ok=True,
                              detail="Offset is measured from the UTC hour or day boundary at or before release. "
                                     "Returns end at that offset. Each baseline ends before the first event return."),
                              Assumption(name="Attribution", ok=False,
                              detail="Pointwise Student t intervals treat distinct windows of one type as independent. "
                                     "BH adjusts terminal cumulative returns across release types. Other news can "
                                     "fall in these windows, especially with daily prices.")]),
    )


register(Model(StudyDef(id="event_study", name=TITLE, category="lens", placement="lens",
                        question=TITLE, method="Pre-release baseline, Student t intervals and Benjamini–Hochberg",
                        inputs=[StudyInput(name="asset", kind="instrument", default="btc"),
                                StudyInput(name="window", kind="choice", default="auto", options=["auto", *WINDOWS]),
                                StudyInput(name="types", kind="choice", default="cpi,fomc,payrolls")]),
               VERSION, run, MIN_EVENTS))
