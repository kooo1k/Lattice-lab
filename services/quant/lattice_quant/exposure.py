"""Multifactor portfolio OLS with Bartlett HAC uncertainty and factor-family BH."""
from dataclasses import dataclass

import numpy as np
import pandas as pd
import statsmodels.api as sm
from lattice_contracts.models import Assumption, LensPayload, MethodInfo, Range, Stat, StudyDef, StudyInput, StudyResult

from lattice_quant.regression_warnings import inspect_fit
from lattice_quant.helpers import aligned_frame, positive_integer
from lattice_quant.registry import Model, ModelContext, register, verdict_from_q
from lattice_quant.study_helpers import VERSION
from lattice_quant.verdicts import adjust_fdr


@dataclass(frozen=True)
class ExposureFit:
    names: tuple[str, ...]
    coefficients: np.ndarray
    covariance: np.ndarray
    ci: np.ndarray
    p: np.ndarray
    q: np.ndarray
    fitted: np.ndarray
    residuals: np.ndarray
    r_squared: float
    joint_statistic: float
    joint_p: float


def fit_exposure(y: np.ndarray, factors: pd.DataFrame, maxlags: int | None = None) -> ExposureFit:
    target = np.asarray(y, dtype=float)
    values = factors.to_numpy(dtype=float)
    if (target.ndim != 1 or values.ndim != 2 or len(target) != len(values)
            or factors.shape[1] < 1 or not factors.columns.is_unique
            or not np.isfinite(target).all() or not np.isfinite(values).all()
            or len(values) < max(30, values.shape[1] + 10)):
        raise ValueError("insufficient_data: finite aligned target and factors need max(30,factors+10) observations")
    design = np.column_stack([np.ones(len(values)), values])
    if np.linalg.matrix_rank(design) < design.shape[1]:
        raise ValueError("factor exposure design is singular; remove constant or collinear factors")
    if target.std() <= 0:
        raise ValueError("portfolio return variance must be positive")
    lags = (int(np.floor(4 * (len(values) / 100) ** (2 / 9))) if maxlags is None
            else positive_integer(maxlags, "maxlags", 0))
    if lags >= len(values):
        raise ValueError("maxlags must be smaller than the sample size")
    fitted = sm.OLS(target, design).fit(cov_type="HAC", cov_kwds={
        "maxlags": lags, "use_correction": True}, use_t=False)
    inspect_fit({"portfolio": target, **{str(name): factors[name].to_numpy() for name in factors}},
                fitted.resid, design.shape[1], "Factor regression")
    covariance = np.asarray(fitted.cov_params())
    if not np.isfinite(covariance).all() or np.linalg.matrix_rank(covariance[1:, 1:]) < values.shape[1]:
        raise ValueError("factor slope uncertainty is singular")
    restrictions = np.column_stack([np.zeros(values.shape[1]), np.eye(values.shape[1])])
    joint = fitted.wald_test(restrictions, use_f=False, scalar=True)
    return ExposureFit(tuple(map(str, factors.columns)), np.asarray(fitted.params), covariance,
                       np.asarray(fitted.conf_int()), np.asarray(fitted.pvalues),
                       adjust_fdr(fitted.pvalues[1:]), np.asarray(fitted.fittedvalues),
                       np.asarray(fitted.resid), float(fitted.rsquared),
                       float(joint.statistic), float(joint.pvalue))


def factor_context(ctx: ModelContext) -> tuple[pd.Series, pd.DataFrame]:
    target = str(ctx.params.get("y", "portfolio" if "portfolio" in ctx.inputs else "y"))
    if target not in ctx.inputs and "y" in ctx.inputs:
        target = "y"
    selection = ctx.params.get("factors", "all")
    names = sorted(k for k in ctx.inputs if k != target) if selection == "all" else str(selection).split(",")
    if target not in ctx.inputs or not names or target in names or len(set(names)) != len(names):
        raise ValueError("supply a portfolio target and distinct factor input names")
    if any(name not in ctx.inputs for name in names):
        raise ValueError("a requested factor input is missing")
    frame = aligned_frame({key: ctx.inputs[key] for key in [target, *names]})
    start, end = pd.Timestamp(ctx.range_from), pd.Timestamp(ctx.range_to)
    if start.tz is None or end.tz is None or start > end:
        raise ValueError("range must be ordered and timezone-aware")
    frame = frame.loc[start:end]
    if len(frame) < 30:
        raise ValueError("insufficient_data: at least 30 selected observations required")
    return frame[target], frame[names]


def fit_statistics(fitted: ExposureFit) -> list[Stat]:
    return [Stat(name="Joint factor HAC Wald chi-square", value=fitted.joint_statistic,
                 p=fitted.joint_p, q=fitted.joint_p),
            Stat(name="alpha", value=float(fitted.coefficients[0]), ci=tuple(fitted.ci[0]),
                 p=float(fitted.p[0]))] + [
        Stat(name=name, value=float(fitted.coefficients[i + 1]), ci=tuple(fitted.ci[i + 1]),
             p=float(fitted.p[i + 1]), q=float(fitted.q[i])) for i, name in enumerate(fitted.names)] + [
        Stat(name="In-sample R-squared", value=fitted.r_squared)]


def regression_assumptions() -> list[Assumption]:
    return [Assumption(name="aligned finite observations and full rank", ok=True,
                       detail="Checked; intercept included; no price-return transforms inferred."),
            Assumption(name="factor specification and weakly dependent errors", ok=False,
                       detail="Not established. HAC uses Bartlett kernel, finite-sample correction, "
                       "normal 95% intervals and default floor(4*(n/100)^(2/9)) lags. "
                       "Factor slope p-values form one BH family; alpha is reported separately. "
                       "Conditional associations, not causal exposures or out-of-sample forecasts.")]


def run(ctx: ModelContext) -> StudyResult:
    target, factors = factor_context(ctx)
    fitted = fit_exposure(target.to_numpy(), factors)
    statistics = fit_statistics(fitted)
    rows = [[s.name, s.value, None if s.ci is None else s.ci[0],
             None if s.ci is None else s.ci[1], s.p, s.q] for s in statistics[1:-1]]
    return StudyResult(study_id="portfolio_exposure",
                       params={"y": str(target.name), "factors": ",".join(fitted.names)},
                       range=Range(from_=ctx.range_from, to=ctx.range_to),
                       verdict=verdict_from_q(fitted.joint_p), stats=statistics,
                       payload=LensPayload(lens="table", title="Portfolio factor loadings",
                                           data={"columns": ["term", "loading", "ci_lo", "ci_hi", "p", "q"], "rows": rows}),
                       method=MethodInfo(model="portfolio_exposure", version=VERSION,
                                         formula="portfolio_return = alpha + factors @ beta + residual",
                                         assumptions=regression_assumptions()), provenance=ctx.provenance,
                       python_snippet="from lattice_quant.exposure import fit_exposure\n"
                       "fitted = fit_exposure(portfolio_returns, factors)\nprint(fitted.coefficients, fitted.ci)")


register(Model(StudyDef(id="portfolio_exposure", name="Portfolio exposure regression", category="risk", placement="lens",
                        question="Which factor loadings explain the supplied portfolio return series?",
                        method="Multifactor OLS; HAC 95% intervals; BH slope family",
                        inputs=[StudyInput(name="y", kind="instrument"),
                                StudyInput(name="factors", kind="choice", default="all")]), VERSION, run))
