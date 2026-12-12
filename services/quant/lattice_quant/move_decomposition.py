"""Realized arithmetic-move attribution using coefficients fitted strictly before the move."""
import numpy as np
import pandas as pd
from lattice_contracts.models import Assumption, LensPayload, MethodInfo, Range, Stat, StudyDef, StudyInput, StudyResult
from scipy.stats import norm

from lattice_quant.exposure import factor_context, fit_exposure, regression_assumptions
from lattice_quant.helpers import positive_integer
from lattice_quant.registry import Model, ModelContext, register, verdict_from_q
from lattice_quant.study_helpers import VERSION
from lattice_quant.verdicts import adjust_fdr


def run(ctx: ModelContext) -> StudyResult:
    target, factors = factor_context(ctx)
    event_from = pd.Timestamp(ctx.params.get("event_from", target.index[-1]))
    event_to = pd.Timestamp(ctx.params.get("event_to", event_from))
    if (event_from.tz is None or event_to.tz is None or event_from > event_to
            or event_from < pd.Timestamp(ctx.range_from) or event_to > pd.Timestamp(ctx.range_to)):
        raise ValueError("event range must be ordered, timezone-aware and inside the selected range")
    train_mask = target.index < event_from
    train_y, train_x = target.loc[train_mask], factors.loc[train_mask]
    if "training_window" in ctx.params:
        window = positive_integer(ctx.params["training_window"], "training_window", 30)
        train_y, train_x = train_y.iloc[-window:], train_x.iloc[-window:]
    event_mask = (target.index >= event_from) & (target.index <= event_to)
    event_y, event_x = target.loc[event_mask], factors.loc[event_mask]
    if not len(event_y):
        raise ValueError("insufficient_data: event range has no observations")
    fitted = fit_exposure(train_y.to_numpy(), train_x)
    n_event = len(event_y)
    shocks = event_x.sum(axis=0).to_numpy()
    gradient = np.r_[n_event, shocks]
    actual = float(event_y.sum())
    explained = float(gradient @ fitted.coefficients)
    residual = actual - explained
    variance = float(gradient @ fitted.covariance @ gradient)
    se = np.sqrt(max(variance, 0))
    critical = float(norm.ppf(0.975))
    explained_ci = (explained - critical * se, explained + critical * se)
    p = float(2 * norm.sf(abs(explained / se))) if se > 0 else None
    statistics = [Stat(name="Observed arithmetic move", value=actual),
                  Stat(name="Explained arithmetic move", value=explained, ci=explained_ci, p=p, q=p),
                  Stat(name="Unexplained arithmetic move", value=residual,
                       ci=(actual - explained_ci[1], actual - explained_ci[0]))]
    alpha = float(n_event * fitted.coefficients[0])
    rows = [["alpha", alpha, float(n_event * fitted.ci[0, 0]), float(n_event * fitted.ci[0, 1]),
             float(fitted.p[0]), None]]
    factor_ps = [float(fitted.p[i + 1]) if shocks[i] != 0 else 1.0 for i in range(len(shocks))]
    for j, (name, q) in enumerate(zip(fitted.names, adjust_fdr(factor_ps), strict=True)):
        low, high = sorted((shocks[j] * fitted.ci[j + 1]).tolist())
        contribution = float(shocks[j] * fitted.coefficients[j + 1])
        rows.append([name, contribution, float(low), float(high), factor_ps[j], float(q)])
        statistics.append(Stat(name=f"{name} contribution", value=contribution,
                               ci=(float(low), float(high)), p=factor_ps[j], q=float(q)))
    rows.append(["unexplained", residual, statistics[2].ci[0], statistics[2].ci[1], None, None])
    assumptions = regression_assumptions() + [
        Assumption(name="strict pre-event fitting", ok=True,
                   detail=f"Fit on {len(train_y)} observations through {train_y.index[-1].isoformat()}; "
                   "event target observations never enter the regression."),
        Assumption(name="arithmetic attribution", ok=True,
                   detail="Components sum to the sum of supplied target returns/changes. This is not "
                   "compounded wealth attribution or a causal explanation. Intervals condition on observed "
                   "factor moves and include coefficient uncertainty with full cross-factor covariance; "
                   "they are not future-return predictive intervals. Zero factor moves have point intervals "
                   "and p=1. Explained-move contrast is a separate prespecified test from factor-family BH.")]
    return StudyResult(
        study_id="move_decomposition",
        params={"y": str(target.name), "factors": ",".join(fitted.names),
                "event_from": event_from.isoformat(), "event_to": event_to.isoformat(),
                "training_observations": len(train_y)}, range=Range(from_=ctx.range_from, to=ctx.range_to),
        verdict=verdict_from_q(p) if p is not None else "conditional", stats=statistics,
        payload=LensPayload(lens="table", title="Move decomposition using pre-event exposures", data={
            "columns": ["component", "arithmetic_move", "ci_lo", "ci_hi", "p", "q"], "rows": rows}),
        method=MethodInfo(model="move_decomposition", version=VERSION,
                          formula="sum_event(y)=n*alpha+sum_j beta_j*sum_event(f_j)+unexplained",
                          assumptions=assumptions), provenance=ctx.provenance,
        python_snippet="import numpy as np\nfrom lattice_quant.exposure import fit_exposure\n"
        "fit = fit_exposure(training_target, training_factors)\n"
        "gradient = np.r_[len(event_factors), event_factors.sum(axis=0).to_numpy()]\n"
        "explained = gradient @ fit.coefficients\n"
        "print(explained, event_target.sum() - explained, gradient @ fit.covariance @ gradient)")


register(Model(StudyDef(id="move_decomposition", name="Factor move decomposition", category="lens", placement="lens",
                        question="Which observed factor moves account for the selected arithmetic move?",
                        method="Strict pre-event multifactor OLS; covariance-aware HAC attribution intervals",
                        inputs=[StudyInput(name="y", kind="instrument"),
                                StudyInput(name="factors", kind="choice", default="all"),
                                StudyInput(name="event_from", kind="choice"),
                                StudyInput(name="event_to", kind="choice")]), VERSION, run))
