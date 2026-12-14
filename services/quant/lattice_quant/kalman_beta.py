"""QE-21 Kalman-filter betas.

y_t = a + b_t x_t + e_t,  e_t ~ N(0, s_e^2);  b_t = b_(t-1) + n_t,  n_t ~ N(0, s_n^2); a is constant.
The two variances are estimated by maximum likelihood (approximately diffuse start, the first two observations
burned). The pane shows the filtered beta, which uses only data up to each day, with its 95% band, beside the
rolling OLS beta over the same window as the rolling-beta pane. A likelihood-ratio test of s_n^2 = 0 (a constant
beta, on the boundary: half chi-square(1)) says whether the beta moves.
"""
from __future__ import annotations

import json
from math import log, pi

import numpy as np
from lattice_contracts.models import (
    Assumption,
    Band,
    MethodInfo,
    PaneLine,
    PanePayload,
    Range,
    RefLine,
    Stat,
    StudyDef,
    StudyInput,
    StudyResult,
)
from scipy.optimize import minimize
from scipy.stats import chi2
from statsmodels.regression.rolling import RollingOLS

from lattice_quant.evidence import check, evidence_note
from lattice_quant.helpers import positive_integer
from lattice_quant.registry import Model, ModelContext, register
from lattice_quant.study_helpers import VERSION, pair
from lattice_quant.verdicts import from_q

STUDY_ID = "kalman_beta"
QUESTION = "Does Y's sensitivity to X change over time?"
DIFFUSE = 1e6
BURN = 2


def kalman_filter(y: np.ndarray, x: np.ndarray, var_e: float, var_n: float) -> dict[str, np.ndarray | float]:
    """Filtered states [a, b_t], their variances, and the log-likelihood after BURN observations."""
    # The 2x2 algebra written out in scalars: numpy's per-call overhead would dominate on a 2-state model.
    n = len(y)
    ys, xs = [float(v) for v in y], [float(v) for v in x]
    a = b = 0.0
    paa, pab, pbb = DIFFUSE, 0.0, DIFFUSE
    states, covs = np.empty((n, 2)), np.empty((n, 2, 2))
    loglik, half_log_2pi = 0.0, 0.5 * log(2 * pi)
    for t in range(n):
        if t:
            pbb += var_n                   # predict: a fixed, b a random walk (the start is the prior itself)
        xt = xs[t]
        ca, cb = paa + pab * xt, pab + pbb * xt          # cov @ z
        f = ca + cb * xt + var_e
        v = ys[t] - a - b * xt
        ka, kb = ca / f, cb / f
        a, b = a + ka * v, b + kb * v
        paa, pab, pbb = paa - ka * ca, pab - ka * cb, pbb - kb * cb
        states[t, 0], states[t, 1] = a, b
        covs[t, 0, 0], covs[t, 0, 1], covs[t, 1, 0], covs[t, 1, 1] = paa, pab, pab, pbb
        if t >= BURN:
            loglik -= half_log_2pi + 0.5 * log(f) + 0.5 * v * v / f
    return {"states": states, "covs": covs, "loglik": float(loglik)}


def fit(y: np.ndarray, x: np.ndarray) -> dict[str, float]:
    """MLE of (var_e, var_n) over log variances, plus the constant-beta likelihood for the test."""
    scale = float(np.var(y))

    def neg(theta: np.ndarray) -> float:
        return -kalman_filter(y, x, scale * np.exp(theta[0]), scale * np.exp(theta[1]))["loglik"]

    starts = [np.array([0.0, s]) for s in (-12.0, -8.0, -4.0)]
    best = min((minimize(neg, s, method="Nelder-Mead", options={"xatol": 1e-6, "fatol": 1e-8, "maxiter": 2000})
                for s in starts), key=lambda r: r.fun)
    constant = minimize(lambda th: -kalman_filter(y, x, scale * np.exp(th[0]), 0.0)["loglik"], np.array([0.0]),
                        method="Nelder-Mead", options={"xatol": 1e-7, "fatol": 1e-9})
    var_e, var_n = scale * float(np.exp(best.x[0])), scale * float(np.exp(best.x[1]))
    ll, ll0 = -float(best.fun), -float(constant.fun)
    lr = max(2 * (ll - ll0), 0.0)
    return {"var_e": var_e, "var_n": var_n, "loglik": ll, "loglik_constant": ll0, "lr": lr,
            "p": float(0.5 * chi2.sf(lr, 1)) if lr > 0 else 1.0}


def run(ctx: ModelContext) -> StudyResult:
    frame = pair(ctx)
    window = positive_integer(ctx.params.get("window", 60), "window", 10)
    if len(frame) < window + 10:
        raise ValueError(f"insufficient_data: needs more than {window + 10} aligned observations")
    x, y = frame["x"].to_numpy(float), frame["y"].to_numpy(float)
    est = fit(y, x)
    out = kalman_filter(y, x, est["var_e"], est["var_n"])
    beta = out["states"][:, 1]
    sd = np.sqrt(np.maximum(out["covs"][:, 1, 1], 0))
    rolling = RollingOLS(y, np.column_stack([np.ones(len(x)), x]), window=window).fit().params[:, 1]
    idx = [ts.isoformat() for ts in frame.index]
    start = max(BURN, window - 1)  # show both from the first day the rolling beta exists
    pts = lambda v: [(idx[i], float(v[i])) for i in range(start, len(idx)) if np.isfinite(v[i])]  # noqa: E731
    both = np.isfinite(rolling) & (np.arange(len(x)) >= start)
    gap = float(np.mean(np.abs(beta[both] - rolling[both])))
    agree = float(np.corrcoef(beta[both], rolling[both])[0, 1]) if both.sum() > 2 else float("nan")
    last_b, last_sd = float(beta[-1]), float(sd[-1])
    constant_b = float(np.polyfit(x, y, 1)[0])
    p = est["p"]
    note = evidence_note(last_b - constant_b, last_sd, len(y), "beta", "latest beta minus the constant beta",
                         [check("constant-beta test p", p, 0.05, scale=0.05)])
    stats = [Stat(name="Beta moves (likelihood ratio, half chi-square)", value=est["lr"], p=p, q=p),
             Stat(name="Latest beta", value=last_b, ci=(last_b - 1.96 * last_sd, last_b + 1.96 * last_sd)),
             Stat(name="Constant beta", value=constant_b),
             Stat(name="Beta drift per day, sd", value=float(np.sqrt(est["var_n"]))),
             Stat(name="Noise sd", value=float(np.sqrt(est["var_e"]))),
             Stat(name=f"Mean gap to rolling {window}-day beta", value=gap),
             Stat(name=f"Correlation with rolling {window}-day beta", value=agree)]
    lines = [PaneLine(name="Kalman beta (real time)", points=pts(beta),
                      band=Band(lo=pts(beta - 1.96 * sd), hi=pts(beta + 1.96 * sd))),
             PaneLine(name=f"Rolling beta, {window} days", points=pts(rolling))]
    return StudyResult(
        study_id=STUDY_ID,
        params={"x": str(ctx.params.get("x", "x")), "y": str(ctx.params.get("y", "y")), "window": window,
                "evidenceNote": json.dumps(note)},
        range=Range(from_=ctx.range_from, to=ctx.range_to),
        verdict=from_q(p),
        stats=stats,
        payload=PanePayload(title="Kalman beta", lines=lines, ref_lines=[RefLine(value=0, label="0")]),
        method=MethodInfo(
            model=STUDY_ID, version=VERSION,
            formula="y_t = a + b_t x_t + e_t; b_t = b_(t-1) + n_t; MLE of var(e), var(n); "
                    "H0: var(n) = 0, LR ~ 0.5 chi2(0) + 0.5 chi2(1)",
            assumptions=[
                Assumption(name="real-time estimate", ok=True,
                           detail="The line is the filtered beta: each day uses only data up to that day "
                                  "(the variances are estimated on the whole range)."),
                Assumption(name="beta drifts as a random walk", ok=False,
                           detail="Sudden jumps are smoothed into gradual drift; a break test finds those better."),
                Assumption(name="normal errors with constant variance", ok=False,
                           detail="Not checked; heavy tails widen the true band beyond the one shown."),
            ]),
        provenance=ctx.provenance,
        python_snippet=("import numpy as np\nfrom lattice_quant.kalman_beta import fit, kalman_filter\n"
                        "est = fit(y, x)\nout = kalman_filter(y, x, est['var_e'], est['var_n'])\n"
                        "print(est, out['states'][-1])"),
    )


register(Model(StudyDef(id=STUDY_ID, name="Kalman beta", category="time_series", placement="pane", question=QUESTION,
                        method="Kalman filter, random-walk beta, MLE variances; compared with rolling OLS beta",
                        inputs=[StudyInput(name="x", kind="instrument"), StudyInput(name="y", kind="instrument"),
                                StudyInput(name="window", kind="number", default=60)]),
               VERSION, run, min_obs=60))
