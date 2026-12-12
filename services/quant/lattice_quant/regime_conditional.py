"""Conditional regression slopes and HAC Wald tests across volatility states."""
import numpy as np
import statsmodels.api as sm
from lattice_contracts.models import Assumption, LensPayload, Stat, StudyInput, StudyResult

from lattice_quant.helpers import aligned_frame
from lattice_quant.regimes import STATES, fit_regimes
from lattice_quant.registry import ModelContext
from lattice_quant.study_helpers import pair
from lattice_quant.test_support import definition, install, result
from lattice_quant.verdicts import correct_stats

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
