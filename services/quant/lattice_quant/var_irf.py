"""QE-23 vector autoregression with impulse responses.

A VAR with a constant on the aligned daily changes of X, Y and any extra series. The lag order is the one an
information criterion picks (AIC by default) up to `maxlags`, at least 1. Impulse responses are orthogonalized
(Cholesky, in the order X, Y, extras: a shock to an earlier series can move later ones the same day, not the
reverse), one standard deviation, over periods 1 to 10, with 95% percentile bands from a residual bootstrap
(the VAR refitted on each resampled path). A Granger summary tests every direction, BH-corrected together.
"""
from __future__ import annotations

import json

import numpy as np
import pandas as pd
from lattice_contracts.models import Assumption, LensPayload, MethodInfo, Range, Stat, StudyDef, StudyInput, StudyResult
from statsmodels.tsa.api import VAR

from lattice_quant.evidence import check, evidence_note
from lattice_quant.helpers import positive_integer
from lattice_quant.registry import Model, ModelContext, register
from lattice_quant.study_helpers import VERSION
from lattice_quant.verdicts import adjust_fdr, from_q

STUDY_ID = "var_irf"
QUESTION = "When one series moves, how do the others respond over the next days?"
HORIZON = 10
REPS = 400
CRITERIA = ("aic", "bic", "hqic")


def select_lag(values: np.ndarray, maxlags: int, ic: str) -> int:
    chosen = VAR(values).select_order(maxlags=maxlags, trend="c").selected_orders[ic]
    return max(int(chosen), 1)


def _ols_var(values: np.ndarray, lag: int) -> tuple[np.ndarray, np.ndarray]:
    """Coefficients (1 + k*lag, k) and residuals of a VAR(lag) with a constant, by least squares."""
    n, _ = values.shape
    design = np.column_stack([np.ones(n - lag)] + [values[lag - j:n - j] for j in range(1, lag + 1)])
    coefs, *_ = np.linalg.lstsq(design, values[lag:], rcond=None)
    return coefs, values[lag:] - design @ coefs


def orth_irf(coefs: np.ndarray, sigma: np.ndarray, k: int, lag: int, horizon: int) -> np.ndarray:
    """Orthogonalized responses, shape (horizon + 1, k, k): [h, response, impulse]."""
    a = [coefs[1 + (j - 1) * k:1 + j * k].T for j in range(1, lag + 1)]
    phi = [np.eye(k)]
    for h in range(1, horizon + 1):
        phi.append(sum(phi[h - j] @ a[j - 1] for j in range(1, min(h, lag) + 1)))
    p = np.linalg.cholesky(sigma)
    return np.array([m @ p for m in phi])


def bootstrap_bands(values: np.ndarray, lag: int, horizon: int = HORIZON, reps: int = REPS,
                    seed: int = 0) -> tuple[np.ndarray, np.ndarray]:
    """2.5% and 97.5% percentiles of the orthogonalized responses over residual-bootstrap paths."""
    n, k = values.shape
    coefs, resid = _ols_var(values, lag)
    rng = np.random.default_rng(seed)
    centred = resid - resid.mean(axis=0)
    shocks = centred[rng.integers(0, len(centred), (reps, n - lag))]          # (reps, n - lag, k)
    # Every path at once: step t uses the constant and the `lag` previous rows of all paths.
    paths = np.empty((reps, n, k))
    paths[:, :lag] = values[:lag]
    const, slopes = coefs[0], [coefs[1 + (j - 1) * k:1 + j * k] for j in range(1, lag + 1)]
    for t in range(lag, n):
        step = const + shocks[:, t - lag]
        for j in range(1, lag + 1):
            step = step + paths[:, t - j] @ slopes[j - 1]
        paths[:, t] = step
    # Refit each path by least squares, all at once through the normal equations.
    design = np.concatenate([np.ones((reps, n - lag, 1))] + [paths[:, lag - j:n - j] for j in range(1, lag + 1)],
                            axis=2)
    target = paths[:, lag:]
    fitted = np.linalg.solve(design.transpose(0, 2, 1) @ design, design.transpose(0, 2, 1) @ target)
    errors = target - design @ fitted
    sigmas = errors.transpose(0, 2, 1) @ errors / (n - lag - design.shape[2])
    draws = np.array([orth_irf(fitted[r], sigmas[r], k, lag, horizon) for r in range(reps)])
    return np.percentile(draws, 2.5, axis=0), np.percentile(draws, 97.5, axis=0)


def run(ctx: ModelContext) -> StudyResult:
    names = [str(ctx.params.get("x", "x")), str(ctx.params.get("y", "y"))]
    for member in str(ctx.params.get("series") or "").split(","):
        if member.strip() and member.strip() not in names:
            names.append(member.strip())
    names = [k if k in ctx.inputs else role for k, role in zip(names, ["x", "y", *names[2:]])]
    missing = [k for k in names if k not in ctx.inputs]
    if missing or len(set(names)) < 2:
        raise ValueError(f"missing input: {', '.join(missing) or 'two different series'}")
    if len(names) > 5:
        raise ValueError("A VAR here takes at most five series")
    frame = pd.DataFrame({k: ctx.inputs[k] for k in names}).dropna()
    frame = frame.loc[pd.Timestamp(ctx.range_from):pd.Timestamp(ctx.range_to)]
    maxlags = positive_integer(ctx.params.get("maxlags", 8), "maxlags")
    ic = str(ctx.params.get("ic", "aic")).lower()
    if ic not in CRITERIA:
        raise ValueError("ic must be one of aic, bic, hqic")
    k = len(names)
    if len(frame) < max(60, 10 * k * maxlags):
        raise ValueError(f"insufficient_data: a VAR with {k} series and up to {maxlags} lags needs "
                         f"{max(60, 10 * k * maxlags)} aligned days")
    values = frame.to_numpy(float)
    lag = select_lag(values, maxlags, ic)
    res = VAR(values).fit(lag, trend="c")
    irf = res.irf(HORIZON).orth_irfs
    lo, hi = bootstrap_bands(values, lag)

    pairs = [(i, j) for i in range(k) for j in range(k) if i != j]
    tests = [res.test_causality(j, [i], kind="f") for i, j in pairs]
    qs = adjust_fdr([float(t.pvalue) for t in tests])
    def plain(key: str) -> str:
        return str(ctx.series_metadata.get(key, {}).get("label", "")).split(",")[0].strip() or key

    stats = [Stat(name="Lag order", value=lag)]
    rows = []
    for (i, j), t, q in zip(pairs, tests, qs, strict=True):
        stats.append(Stat(name=f"{plain(names[i])} helps forecast {plain(names[j])} (Granger F)", value=float(t.test_statistic),
                          p=float(t.pvalue), q=float(q)))
        peak = int(np.argmax(np.abs(irf[1:, j, i]))) + 1
        sig = [h for h in range(1, HORIZON + 1) if lo[h, j, i] > 0 or hi[h, j, i] < 0]
        rows.append([names[i], names[j], float(t.test_statistic), float(t.pvalue), float(q),
                     peak, float(irf[peak, j, i]), len(sig)])
    best = int(np.argmin(qs))
    i, j = pairs[best]
    resp = irf[1:, j, i]
    peak_h = int(np.argmax(np.abs(resp)))
    se = float((hi[peak_h + 1, j, i] - lo[peak_h + 1, j, i]) / (2 * 1.96))
    note = evidence_note(float(resp[peak_h]), se, len(values), "per one-sd shock", f"peak response of {names[j]} "
                         f"to {names[i]}", [check("smallest Granger q", float(qs[best]), 0.05, scale=0.05)])
    responses = [{"impulse": names[i2], "response": names[j2], "point": irf[1:, j2, i2].tolist(),
                  "lo": lo[1:, j2, i2].tolist(), "hi": hi[1:, j2, i2].tolist(),
                  "impact": float(irf[0, j2, i2])} for i2 in range(k) for j2 in range(k)]
    return StudyResult(
        study_id=STUDY_ID,
        params={"x": names[0], "y": names[1], "series": ",".join(names[2:]), "maxlags": maxlags, "ic": ic,
                "lag": lag, "evidenceNote": json.dumps(note)},
        range=Range(from_=ctx.range_from, to=ctx.range_to),
        verdict=from_q(float(qs.min())),
        stats=stats,
        payload=LensPayload(lens="table", title="Impulse responses", data={
            "columns": ["Shock", "Response", "Granger F", "p", "q", "Peak period", "Peak response", "Periods outside band"],
            "rows": rows, "names": names, "horizons": list(range(1, HORIZON + 1)), "responses": responses,
            "lag": lag, "ic": ic, "reps": REPS}),
        method=MethodInfo(
            model=STUDY_ID, version=VERSION,
            formula="z_t = c + A_1 z_(t-1) + ... + A_p z_(t-p) + u_t; p by information criterion; "
                    "orthogonalized IRF Psi_h = Phi_h P, P = chol(Sigma_u)",
            assumptions=[
                Assumption(name="ordering matters", ok=False,
                           detail="Same-day effects run from earlier to later series in the order listed; "
                                  "reordering changes the responses on day 0 and after."),
                Assumption(name="stationary daily changes", ok=False,
                           detail="Not tested here; the inputs are daily changes, which are usually stationary."),
                Assumption(name="prediction, not causation", ok=True,
                           detail="Granger tests say whether past values help forecast, not what causes what."),
            ]),
        provenance=ctx.provenance,
        python_snippet=("import numpy as np\nfrom statsmodels.tsa.api import VAR\n"
                        "from lattice_quant.var_irf import bootstrap_bands, select_lag\n"
                        "# z: aligned daily changes, columns in the order shown\n"
                        f"lag = select_lag(z, maxlags={maxlags}, ic='{ic}')\n"
                        f"res = VAR(z).fit(lag, trend='c')\nirf = res.irf({HORIZON}).orth_irfs\n"
                        "lo, hi = bootstrap_bands(z, lag)\nprint(res.test_causality(1, [0], kind='f').summary())"),
    )


register(Model(StudyDef(id=STUDY_ID, name="VAR impulse responses", category="test", placement="lens",
                        question=QUESTION,
                        method="VAR; lag by information criterion; bootstrap impulse-response bands; Granger tests",
                        inputs=[StudyInput(name="x", kind="instrument"), StudyInput(name="y", kind="instrument"),
                                StudyInput(name="series", kind="choice", default=""),
                                StudyInput(name="maxlags", kind="number", default=8),
                                StudyInput(name="ic", kind="choice", default="aic", options=list(CRITERIA))]),
               VERSION, run, min_obs=60))
