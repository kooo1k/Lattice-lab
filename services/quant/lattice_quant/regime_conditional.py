"""Conditional regression slopes and HAC Wald tests across volatility states."""
import numpy as np
import pandas as pd
import statsmodels.api as sm
from scipy.stats import norm
from lattice_contracts.models import Assumption, LensPayload, Stat, StudyDef, StudyInput, StudyResult

from lattice_quant.regression_warnings import inspect_fit
from lattice_quant.helpers import aligned_frame
from lattice_quant.regimes import FILTER_CALIBRATION, STATES, causal_probabilities, fit_regimes
from lattice_quant.registry import ModelContext
from lattice_quant.study_helpers import pair
from lattice_quant.test_support import definition, install, result
from lattice_quant.verdicts import adjust_fdr, correct_stats

QUESTION = "Does X sensitivity differ across the three volatility states?"


def conditional_fit(x: np.ndarray, y: np.ndarray, labels: np.ndarray) -> tuple[Stat, list[Stat], list[dict]]:
    x, y, labels = np.asarray(x), np.asarray(y), np.asarray(labels)
    if (x.ndim != 1 or x.shape != y.shape or labels.shape != y.shape
            or not np.isfinite(x).all() or not np.isfinite(y).all()
            or not np.isin(labels, [0, 1, 2]).all()):
        raise ValueError("conditional regression requires aligned finite x,y and state codes 0,1,2")
    indicators = np.column_stack([labels == state for state in range(3)]).astype(float)
    if (indicators.sum(axis=0) < 10).any():
        raise ValueError("insufficient_data: at least 10 observations in every state required")
    design = np.column_stack([indicators, indicators * x[:, None]])
    if np.linalg.matrix_rank(design) < 6:
        raise ValueError("conditional regression design is singular")
    lags = int(np.floor(4 * (len(y) / 100) ** (2 / 9)))
    fitted = sm.OLS(y, design).fit(cov_type="HAC", cov_kwds={
        "maxlags": lags, "use_correction": True}, use_t=False)
    inspect_fit({"x": x, "y": y}, fitted.resid, design.shape[1], "Regime regression")
    restriction = np.zeros((2, 6))
    restriction[0, [3, 4]] = [-1, 1]
    restriction[1, [3, 5]] = [-1, 1]
    if np.linalg.matrix_rank(restriction @ fitted.cov_params() @ restriction.T) < 2:
        raise ValueError("conditional slope contrast covariance is singular")
    tested = fitted.wald_test(restriction, use_f=False, scalar=True)
    joint = Stat(name="Equal-slopes HAC Wald chi-square", value=float(tested.statistic),
                 p=float(tested.pvalue), q=float(tested.pvalue))
    statistics, fits = [], []
    for state, name in enumerate(STATES):
        index = state + 3
        ci = tuple(float(v) for v in fitted.conf_int()[index])
        statistics.append(Stat(name=f"beta_{name}", value=float(fitted.params[index]),
                               ci=ci, p=float(fitted.pvalues[index])))
        fits.append({"group": name, "slope": float(fitted.params[index]),
                     "intercept": float(fitted.params[state]), "ci": list(ci)})
    return joint, correct_stats(statistics), fits


def run(ctx: ModelContext) -> StudyResult:
    frame = pair(ctx)
    provided = "state" in ctx.inputs
    stable = True
    if provided:
        state = aligned_frame({"state": ctx.inputs["state"]}, min_obs=30)["state"]
        if not frame.index.isin(state.index).all():
            raise ValueError("state series must already be aligned with the selected x/y inputs")
        labels = state.loc[frame.index].to_numpy()
    else:
        fitted = fit_regimes(frame.y.to_numpy())
        labels, stable = fitted.labels, fitted.converged
    joint, statistics, _ = conditional_fit(frame.x.to_numpy(), frame.y.to_numpy(), labels)
    tested = result(ctx, "regime_conditional", QUESTION, joint,
                    "Y=sum a_s*I(S=s)+sum b_s*X*I(S=s)+e; H0: b_calm=b_normal=b_stressed",
                    "HAC Wald chi-square with two restrictions. q=p for the joint test; "
                    "three conditional slopes form their own BH family. Confidence intervals "
                    "condition on state assignments and ignore state-estimation uncertainty. "
                    "Estimated states use Y itself, so their inference is descriptive/conditional.",
                    "from lattice_quant.regime_conditional import conditional_fit\n"
                    "joint, slopes, fits = conditional_fit(x, y, state)\nprint(joint, slopes)",
                    extra=statistics,
                    assumptions=[Assumption(name="prespecified state assignments", ok=provided,
                                            detail="Caller-supplied state codes should be determined independently "
                                            "of this test; otherwise Markov states estimated on selected Y "
                                            "make the reported test conditional."),
                                 Assumption(name="stable regime fit", ok=stable,
                                            detail="Optimizer convergence checked when states are estimated.")])
    if not stable:
        tested.verdict = tested.payload.verdict = "unstable"
    elif not provided:
        tested.verdict = tested.payload.verdict = "conditional"
    return tested


def scatter(ctx: ModelContext) -> StudyResult:
    tested = run(ctx)
    frame = pair(ctx)
    labels = (ctx.inputs["state"].loc[frame.index].to_numpy() if "state" in ctx.inputs
              else fit_regimes(frame.y.to_numpy()).labels)
    _, _, fits = conditional_fit(frame.x.to_numpy(), frame.y.to_numpy(), labels)
    tested.study_id = tested.method.model = "regime_scatter"
    tested.payload = LensPayload(lens="scatter", title="Regime-conditional sensitivity",
                                data={"points": [{"x": float(x), "y": float(y), "group": STATES[int(s)]}
                                                 for x, y, s in zip(frame.x, frame.y, labels, strict=True)],
                                      "fits": fits})
    return tested


extra = [StudyInput(name="state", kind="choice", default="estimated",
                    options=["estimated", "provided"])]
install(definition("regime_conditional", QUESTION, "Conditional OLS; HAC equal-slopes Wald; BH", extra), run)
scatter_def = definition("regime_scatter", QUESTION, "Conditional OLS fits and 95% HAC intervals", extra)
scatter_def.category, scatter_def.placement = "lens", "lens"
install(scatter_def, scatter)


def compare_pair(frame: pd.DataFrame, metric: str) -> dict:
    """HAC delta-method intervals on a shared calendar, including the cross-state covariance."""
    n = len(frame)
    effects, scores, counts = [], np.zeros((n, len(STATES))), []
    residuals = np.full(n, np.nan)
    for index, state in enumerate(STATES):
        mask = frame.state.to_numpy() == index
        x, y = frame.loc[mask, ["x", "y"]].to_numpy().T
        count = len(x)
        counts.append(count)
        if count < 10 or np.ptp(x) == 0 or (metric == "correlation" and np.ptp(y) == 0):
            effects.append(None)
            continue
        x, y = x - x.mean(), y - y.mean()
        if metric == "beta":
            effect = np.dot(x, y) / np.dot(x, x)
            residuals[mask] = y - effect * x
            score = x * residuals[mask] / np.mean(x ** 2)
        else:
            x, y = x / x.std(), y / y.std()
            effect = np.mean(x * y)
            score = x * y - effect * (x ** 2 + y ** 2) / 2
        effects.append(float(effect))
        scores[mask, index] = score * n / count
    if metric == "beta":
        complete = np.isfinite(residuals)
        inspect_fit({name: frame[name].to_numpy()[complete] for name in ("x", "y")},
                    residuals[complete], 2 * sum(effect is not None for effect in effects),
                    "Regime-specific beta comparison")
    lags = int(np.floor(4 * (n / 100) ** (2 / 9)))
    # The sample mean covariance of zero-mean influence scores with Bartlett weights.
    covariance = scores.T @ scores
    for lag in range(1, lags + 1):
        cross = scores[lag:].T @ scores[:-lag]
        covariance += (1 - lag / (lags + 1)) * (cross + cross.T)
    covariance /= max(1, n) ** 2
    width = float(norm.isf(.025))
    states = []
    for i, name in enumerate(STATES):
        value = effects[i]
        error = float(np.sqrt(max(0, covariance[i, i])))
        low, high = (None, None) if value is None else (value - width * error, value + width * error)
        if value is not None and metric == "correlation":
            low, high = max(-1., low), min(1., high)
        states.append({"regime": name, "estimate": value, "n": counts[i], "ciLow": low, "ciHigh": high})
    contrast = None
    if effects[0] is not None and effects[2] is not None:
        difference = effects[2] - effects[0]
        error = float(np.sqrt(max(0, covariance[0, 0] + covariance[2, 2] - 2 * covariance[0, 2])))
        if error > 0:
            contrast = {"estimate": difference, "ciLow": difference - width * error, "ciHigh": difference + width * error,
                        "p": float(2 * norm.sf(abs(difference / error)))}
    return {"states": states, "stressedMinusCalm": contrast}


def compare_regimes(ctx: ModelContext) -> StudyResult:
    metric = str(ctx.params.get("metric", "beta"))
    if metric not in {"beta", "correlation"}:
        raise ValueError("metric must be beta or correlation")
    pairs = ctx.params["pairs"]
    source = str(ctx.params.get("regimeSource", pairs[0]["y"]))
    provided = "state" in ctx.inputs
    if provided:
        labels = ctx.inputs["state"]
    else:
        regime_returns = ctx.inputs[source]
        filtered, _, _, converged = causal_probabilities(regime_returns.to_numpy())
        labels = pd.Series(filtered.argmax(axis=1), index=regime_returns.index[FILTER_CALIBRATION - 1:])
    rows = []
    for item in pairs:
        x, y = item["x"], item["y"]
        frame = pd.DataFrame({"x": ctx.inputs[x], "y": ctx.inputs[y], "state": labels}).dropna()
        rows.append({"x": x, "y": y, **compare_pair(frame, metric)})
    tests = [row["stressedMinusCalm"] for row in rows if row["stressedMinusCalm"] is not None]
    for test, q in zip(tests, adjust_fdr([row["p"] for row in tests]), strict=True):
        test["q"] = float(q)
    title = "Does the relationship change in a stressed market?"
    return StudyResult(
        study_id="regime_comparison", range={"from": ctx.range_from, "to": ctx.range_to},
        params={"metric": metric, "regimeSource": source},
        stats=[Stat(name=f"{row['x']} and {row['y']}, stressed minus calm", value=test["estimate"],
                    p=test["p"], q=test["q"], ci=(test["ciLow"], test["ciHigh"]))
               for row in rows if (test := row["stressedMinusCalm"]) is not None],
        verdict="conditional" if provided or converged else "unstable",
        payload=LensPayload(lens="table", title=title,
                            data={"metric": metric, "regimeSource": source, "pairs": rows, "testCount": len(tests)}),
        method={"model": "regime_comparison", "version": "1", "formula": "stressed estimate minus calm estimate",
                "assumptions": [{"name": "State assignment", "ok": provided,
                                 "detail": "HAC intervals condition on assigned states. Estimated states use a causal "
                                           "filter. BH correction covers all available calm–stressed tests in the request."}]},
        provenance=ctx.provenance,
    )


install(StudyDef(id="regime_comparison", name="Compare calm and stressed markets", category="lens", placement="lens",
                 question="Does the relationship change in a stressed market?",
                 method="Regime estimate and HAC contrast; Benjamini–Hochberg",
                 inputs=[StudyInput(name="regimeSource", kind="instrument",
                          default="btc"), StudyInput(name="metric", kind="choice", default="beta",
                          options=["beta", "correlation"])]), compare_regimes)
