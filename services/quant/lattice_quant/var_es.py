"""QE-11 Value at Risk and Expected Shortfall with coverage backtests.

Two one-day-ahead forecasts on a trailing estimation window, at 95% and 99%:
- historical simulation: the empirical loss quantile of the window, and the mean loss beyond it;
- filtered historical simulation (Barone-Adesi et al.): a GARCH(1,1) fitted by arch on the window rescales the
  window's standardized residuals by the next day's forecast volatility.
Every forecast uses only data before the day it covers. Each day's loss is compared with that day's forecast; the
exceedances are tested with Kupiec's proportion-of-failures test and Christoffersen's independence and conditional
coverage tests. Coverage holds when no conditional-coverage test rejects after BH correction across the four.
Inputs are percent log returns; a loss is the negative return, in percent.
"""
from __future__ import annotations

import json
from dataclasses import dataclass

import numpy as np
import pandas as pd
from arch import arch_model
from lattice_contracts.models import Assumption, LensPayload, MethodInfo, Range, Stat, StudyDef, StudyInput, StudyResult
from scipy.special import xlogy
from scipy.stats import chi2

from lattice_quant.evidence import check, evidence_note
from lattice_quant.helpers import positive_integer
from lattice_quant.registry import Model, ModelContext, register
from lattice_quant.study_helpers import VERSION
from lattice_quant.verdicts import adjust_fdr

STUDY_ID = "var_es"
QUESTION = "How much could this lose in a day, and do those estimates hold up?"
LEVELS = (0.95, 0.99)
METHODS = ("historical", "filtered")
METHOD_LABEL = {"historical": "Historical simulation", "filtered": "Filtered historical simulation"}
REFIT_EVERY = 20


def historical(window: np.ndarray, level: float) -> tuple[float, float]:
    """VaR and ES of the loss -r at `level`, from the window's empirical distribution (linear quantile)."""
    losses = -np.asarray(window, dtype=float)
    var = float(np.quantile(losses, level))
    tail = losses[losses >= var]
    return var, float(tail.mean())


def garch_fit(window: np.ndarray) -> dict[str, float]:
    """GARCH(1,1) with a constant mean and normal quasi-likelihood, by arch."""
    fitted = arch_model(window, mean="Constant", vol="GARCH", p=1, q=1, dist="normal", rescale=False).fit(
        disp="off", options={"maxiter": 500})
    p = fitted.params
    return {"mu": float(p["mu"]), "omega": float(p["omega"]), "alpha": float(p["alpha[1]"]),
            "beta": float(p["beta[1]"])}


def garch_sigma(returns: np.ndarray, params: dict[str, float]) -> np.ndarray:
    """Conditional volatility path, sigma_t for each t and one more for the day after; arch's backcast start."""
    r = np.asarray(returns, dtype=float)
    eps = r - params["mu"]
    # arch backcasts the first variance with exponentially weighted squared residuals (tau = 75).
    tau = min(75, len(eps))
    w = 0.94 ** np.arange(tau)
    w = w / w.sum()
    var = np.empty(len(eps) + 1)
    start = r[:tau] - r.mean()  # arch backcasts from residuals around the sample mean
    backcast = float(np.sum(w * start ** 2))
    var[0] = params["omega"] + (params["alpha"] + params["beta"]) * backcast
    for t in range(len(eps)):
        var[t + 1] = params["omega"] + params["alpha"] * eps[t] ** 2 + params["beta"] * var[t]
    return np.sqrt(var)


def filtered(window: np.ndarray, level: float, params: dict[str, float]) -> tuple[float, float]:
    """FHS VaR and ES for the day after the window: standardized residuals rescaled by the forecast volatility."""
    sigma = garch_sigma(window, params)
    z = (np.asarray(window, dtype=float) - params["mu"]) / sigma[:-1]
    zq = float(np.quantile(-z, level))
    tail = -z[-z >= zq]
    return -params["mu"] + sigma[-1] * zq, -params["mu"] + sigma[-1] * float(tail.mean())


def kupiec(hits: np.ndarray, level: float) -> tuple[float, float]:
    """Proportion-of-failures likelihood ratio, chi-square with 1 df."""
    h = np.asarray(hits, dtype=bool)
    n, x, p = len(h), int(h.sum()), 1 - level
    phat = x / n
    lr = -2 * (xlogy(n - x, 1 - p) + xlogy(x, p) - xlogy(n - x, 1 - phat) - xlogy(x, phat))
    lr = max(float(lr), 0.0)
    return lr, float(chi2.sf(lr, 1))


def christoffersen(hits: np.ndarray) -> tuple[float, float]:
    """Independence likelihood ratio (first-order Markov against independent hits), chi-square with 1 df."""
    h = np.asarray(hits, dtype=int)
    prev, cur = h[:-1], h[1:]
    n00 = int(np.sum((prev == 0) & (cur == 0)))
    n01 = int(np.sum((prev == 0) & (cur == 1)))
    n10 = int(np.sum((prev == 1) & (cur == 0)))
    n11 = int(np.sum((prev == 1) & (cur == 1)))
    p01 = n01 / (n00 + n01) if n00 + n01 else 0.0
    p11 = n11 / (n10 + n11) if n10 + n11 else 0.0
    p = (n01 + n11) / (n00 + n01 + n10 + n11)
    restricted = xlogy(n00 + n10, 1 - p) + xlogy(n01 + n11, p)
    free = xlogy(n00, 1 - p01) + xlogy(n01, p01) + xlogy(n10, 1 - p11) + xlogy(n11, p11)
    lr = max(float(-2 * (restricted - free)), 0.0)
    return lr, float(chi2.sf(lr, 1))


@dataclass(frozen=True)
class Backtest:
    method: str
    level: float
    forecasts: np.ndarray      # VaR per tested day
    shortfalls: np.ndarray     # ES per tested day
    hits: np.ndarray
    kupiec: tuple[float, float]
    independence: tuple[float, float]
    conditional: tuple[float, float]


def backtest(returns: np.ndarray, window: int, *, refit_every: int = REFIT_EVERY) -> list[Backtest]:
    """One-day-ahead forecasts for every day after the first window, each from the `window` days before it."""
    r = np.asarray(returns, dtype=float)
    days = range(window, len(r))
    out: dict[tuple[str, float], tuple[list[float], list[float]]] = {
        (m, lv): ([], []) for m in METHODS for lv in LEVELS}
    params = None
    for k, t in enumerate(days):
        win = r[t - window:t]
        if k % refit_every == 0:
            params = garch_fit(win)
        for lv in LEVELS:
            for m, (var, es) in (("historical", historical(win, lv)), ("filtered", filtered(win, lv, params))):
                out[(m, lv)][0].append(var)
                out[(m, lv)][1].append(es)
    losses = -r[window:]
    tests = []
    for (m, lv), (vars_, ess) in out.items():
        f = np.array(vars_)
        hits = losses > f
        ku, ind = kupiec(hits, lv), christoffersen(hits)
        cc_lr = ku[0] + ind[0]
        tests.append(Backtest(m, lv, f, np.array(ess), hits, ku, ind, (cc_lr, float(chi2.sf(cc_lr, 2)))))
    return tests


def _pct(level: float) -> str:
    return f"{level * 100:g}%"


def run(ctx: ModelContext) -> StudyResult:
    key = str(ctx.params.get("y", "y"))
    if key not in ctx.inputs:
        key = "y" if "y" in ctx.inputs else next(iter(ctx.inputs))
    series = ctx.inputs[key].loc[pd.Timestamp(ctx.range_from):pd.Timestamp(ctx.range_to)].dropna()
    window = positive_integer(ctx.params.get("window", 250), "window", 100)
    if len(series) < window + 60:
        raise ValueError(f"insufficient_data: needs the {window}-day estimation window plus at least 60 days to test")
    r = series.to_numpy(dtype=float)
    tests = backtest(r, window)
    qs = adjust_fdr([b.conditional[1] for b in tests])
    holds = bool(np.all(qs >= 0.05))

    # Tomorrow's estimates, from the last window.
    last = r[-window:]
    params = garch_fit(last)
    current = []
    for m in METHODS:
        for lv in LEVELS:
            var, es = historical(last, lv) if m == "historical" else filtered(last, lv, params)
            current.append({"method": m, "level": lv, "var": var, "es": es})

    stats: list[Stat] = []
    rows: list[list[str | float | None]] = []
    for b, q in zip(tests, qs, strict=True):
        name = f"{METHOD_LABEL[b.method]} {_pct(b.level)}"
        n, x = len(b.hits), int(b.hits.sum())
        stats.append(Stat(name=f"{name} conditional coverage LR", value=b.conditional[0], p=b.conditional[1], q=float(q)))
        stats.append(Stat(name=f"{name} Kupiec LR", value=b.kupiec[0], p=b.kupiec[1]))
        stats.append(Stat(name=f"{name} independence LR", value=b.independence[0], p=b.independence[1]))
        stats.append(Stat(name=f"{name} exceedances", value=x))
        cur = next(c for c in current if c["method"] == b.method and c["level"] == b.level)
        rows.append([METHOD_LABEL[b.method], _pct(b.level), cur["var"], cur["es"], x, round(n * (1 - b.level), 1),
                     b.kupiec[1], b.independence[1], float(q), "holds" if q >= 0.05 else "fails"])

    tested_index = series.index[window:]
    main = next(b for b in tests if b.method == "filtered" and b.level == 0.99)
    n = len(main.hits)
    rate, expected = float(main.hits.mean()), 0.01
    note = evidence_note(100 * (rate - expected), 100 * float(np.sqrt(expected * (1 - expected) / n)), n,
                         "percentage points", "excess exceedance rate, filtered 99%",
                         [check("conditional coverage q, filtered 99%", float(qs[tests.index(main)]), 0.05,
                                minimum=True, scale=0.05)])
    data = {
        "columns": ["Method", "Level", "VaR, % loss", "ES, % loss", "Exceedances", "Expected", "Kupiec p",
                    "Independence p", "Coverage q", "Coverage"],
        "rows": rows,
        "current": current,
        "dates": [ts.isoformat() for ts in tested_index],
        "losses": (-r[window:]).tolist(),
        "forecasts": [{"method": b.method, "level": b.level, "var": b.forecasts.tolist(), "es": b.shortfalls.tolist(),
                       "hits": [int(i) for i in np.flatnonzero(b.hits)]} for b in tests],
        "window": window,
        "tested": n,
    }
    verdict = "passes" if holds else "fails"
    return StudyResult(
        study_id=STUDY_ID,
        params={"y": key, "window": window, "evidenceNote": json.dumps(note)},
        range=Range(from_=ctx.range_from, to=ctx.range_to),
        verdict=verdict,
        stats=stats,
        payload=LensPayload(lens="table", title="Value at Risk and Expected Shortfall", data=data),
        method=MethodInfo(
            model=STUDY_ID, version=VERSION,
            formula="VaR_a = quantile_a(loss over the trailing window); ES_a = mean(loss | loss >= VaR_a); "
                    "FHS: loss = -mu + sigma_(t+1) * z, z = standardized GARCH(1,1) residuals",
            assumptions=[
                Assumption(name="one-day-ahead, out of sample", ok=True,
                           detail=f"Each day's estimate uses only the {window} days before it; the GARCH model is "
                                  f"refitted every {REFIT_EVERY} days."),
                Assumption(name="raw daily returns", ok=True,
                           detail="Extreme days are kept as recorded; the tails are what this study measures."),
                Assumption(name="past window is representative", ok=False,
                           detail="Historical simulation cannot produce a loss larger than the worst in its window; "
                                  "the filtered version scales the window by current volatility but keeps its shape."),
            ]),
        provenance=ctx.provenance,
        python_snippet=("import numpy as np\nfrom lattice_quant.var_es import backtest, historical\n"
                        "# r: daily percent log returns, oldest first\n"
                        f"for b in backtest(r, window={window}):\n"
                        "    print(b.method, b.level, b.hits.sum(), b.kupiec, b.independence, b.conditional)\n"
                        f"print(historical(r[-{window}:], 0.99))"),
    )


register(Model(StudyDef(id=STUDY_ID, name="Value at Risk", category="risk", placement="lens", question=QUESTION,
                        method="Historical and filtered historical simulation; Kupiec and Christoffersen backtests",
                        inputs=[StudyInput(name="y", kind="instrument", default="btc"),
                                StudyInput(name="window", kind="number", default=250)]),
               VERSION, run, min_obs=160))
