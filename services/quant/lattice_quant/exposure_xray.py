"""Fixed-weight portfolio look-through; group returns preserve cross-holding covariance."""
from collections.abc import Mapping
from dataclasses import dataclass

import numpy as np
import pandas as pd
from lattice_contracts.models import LensPayload, MethodInfo, Range, StudyDef, StudyInput, StudyResult

from lattice_quant.exposure import ExposureFit, fit_exposure, fit_statistics, regression_assumptions
from lattice_quant.helpers import aligned_frame
from lattice_quant.registry import Model, ModelContext, register, verdict_from_q
from lattice_quant.study_helpers import VERSION
from lattice_quant.verdicts import adjust_fdr


def weights_from_mapping(raw: object) -> dict[str, float]:
    if not isinstance(raw, Mapping) or not raw:
        raise ValueError("weights must map asset-return input names to signed portfolio weights")
    weights = {}
    for name, value in raw.items():
        if not isinstance(name, str) or not name or isinstance(value, bool):
            raise ValueError("weights need nonempty asset names and finite signed values")
        number = float(value)
        if not np.isfinite(number):
            raise ValueError("weights must be finite")
        if number != 0:
            weights[name] = number
    if not weights or not np.isclose(sum(weights.values()), 1, rtol=0, atol=1e-8):
        raise ValueError("signed weights must sum to one; supply a cash-return series for any cash allocation")
    return weights


@dataclass(frozen=True)
class XRay:
    portfolio: ExposureFit
    portfolio_returns: np.ndarray
    rows: list[list]


def _component_fit(target: np.ndarray, factors: pd.DataFrame) -> ExposureFit:
    if np.ptp(target) != 0:
        return fit_exposure(target, factors)
    # Explicitly supplied constant cash/hedge returns have zero slope, not missing data.
    values = factors.to_numpy(dtype=float)
    if (len(target) < max(30, factors.shape[1] + 10) or factors.shape[1] < 1
            or len(target) != len(values) or not np.isfinite(target).all() or not np.isfinite(values).all()):
        raise ValueError("insufficient_data: constant component still requires finite aligned factor observations")
    design = np.column_stack([np.ones(len(values)), values])
    if np.linalg.matrix_rank(design) < design.shape[1]:
        raise ValueError("constant component requires a full-rank factor design")
    coefficients = np.r_[float(target[0]), np.zeros(factors.shape[1])]
    return ExposureFit(tuple(map(str, factors.columns)), coefficients,
                       np.zeros((len(coefficients), len(coefficients))),
                       np.column_stack([coefficients, coefficients]), np.ones(len(coefficients)),
                       np.ones(factors.shape[1]), target.copy(), np.zeros(len(target)), 0, 0, 1)


def xray(assets: pd.DataFrame, factors: pd.DataFrame, weights: Mapping[str, float],
         groups: Mapping[str, str] | None = None) -> XRay:
    weights = weights_from_mapping(weights)
    if not assets.index.equals(factors.index) or any(name not in assets for name in weights):
        raise ValueError("asset and factor returns must already be aligned; all weighted assets are required")
    group_map = {name: str((groups or {}).get(name, name)) for name in weights}
    portfolio_returns = assets[list(weights)].to_numpy() @ np.array(list(weights.values()))
    fitted = _component_fit(portfolio_returns, factors)
    variance = float(np.var(portfolio_returns, ddof=1))
    rows, ps = [], []
    for name, weight in weights.items():
        own = _component_fit(assets[name].to_numpy(), factors)
        risk_share = (float(weight * np.cov(assets[name], portfolio_returns, ddof=1)[0, 1] / variance)
                      if variance > 0 else None)
        for j, factor in enumerate(fitted.names):
            low, high = sorted((weight * own.ci[j + 1]).tolist())
            rows.append(["holding", name, group_map[name], weight, abs(weight), factor,
                         float(weight * own.coefficients[j + 1]), float(low), float(high),
                         float(own.p[j + 1]), None, risk_share])
            ps.append(float(own.p[j + 1]))
    for label in sorted(set(group_map.values())):
        members = [name for name in weights if group_map[name] == label]
        group_return = assets[members].to_numpy() @ np.array([weights[name] for name in members])
        grouped = _component_fit(group_return, factors)
        risk_share = float(np.cov(group_return, portfolio_returns, ddof=1)[0, 1] / variance) if variance > 0 else None
        for j, factor in enumerate(fitted.names):
            rows.append(["group", label, label, sum(weights[n] for n in members),
                         sum(abs(weights[n]) for n in members), factor,
                         float(grouped.coefficients[j + 1]), float(grouped.ci[j + 1, 0]),
                         float(grouped.ci[j + 1, 1]), float(grouped.p[j + 1]), None, risk_share])
            ps.append(float(grouped.p[j + 1]))
    for j, factor in enumerate(fitted.names):
        rows.append(["portfolio", "portfolio", "all", sum(weights.values()),
                     sum(abs(w) for w in weights.values()), factor,
                     float(fitted.coefficients[j + 1]), float(fitted.ci[j + 1, 0]),
                     float(fitted.ci[j + 1, 1]), float(fitted.p[j + 1]), None, 1.0 if variance > 0 else None])
        ps.append(float(fitted.p[j + 1]))
    for row, q in zip(rows, adjust_fdr(ps), strict=True):
        row[10] = float(q)
    return XRay(fitted, portfolio_returns, rows)


def run(ctx: ModelContext) -> StudyResult:
    weights = weights_from_mapping(ctx.params.get("weights"))
    factor_names = str(ctx.params.get("factors", "")).split(",")
    if not all(factor_names) or len(set(factor_names)) != len(factor_names) or set(weights) & set(factor_names):
        raise ValueError("supply distinct factor names separate from weighted asset-return names")
    names = [*weights, *factor_names]
    if any(name not in ctx.inputs for name in names):
        raise ValueError("all holding and factor return inputs are required; unknown holdings cannot be filled")
    frame = aligned_frame({name: ctx.inputs[name] for name in names})
    start, end = pd.Timestamp(ctx.range_from), pd.Timestamp(ctx.range_to)
    if start.tz is None or end.tz is None or start > end:
        raise ValueError("range must be ordered and timezone-aware")
    frame = frame.loc[start:end]
    groups = ctx.params.get("groups")
    if groups is not None and not isinstance(groups, Mapping):
        raise ValueError("groups must map asset names to group labels")
    fitted = xray(frame[list(weights)], frame[factor_names], weights, groups)
    statistics = fit_statistics(fitted.portfolio)
    displayed_q = {row[5]: row[10] for row in fitted.rows if row[0] == "portfolio"}
    for stat in statistics[2:-1]:
        stat.q = displayed_q[stat.name]
    assumptions = regression_assumptions()
    assumptions[-1].detail += (
        " X-ray uses fixed weights throughout the selected period, not historical wallet P&L. "
        "Group covariance is fitted on group contribution returns, including cross-holding covariance. "
        "Table BH family includes all displayed holding/group/portfolio factor rows. "
        "Variance shares can be negative for hedges and repeat across factors; count each holding once. "
        "Explicit constant components have exact zero slopes and conservative p=1. All-constant portfolio "
        "returns have undefined variance shares (null) and a conditional verdict.")
    return StudyResult(study_id="exposure_xray", params={"factors": ",".join(factor_names)},
                       range=Range(from_=ctx.range_from, to=ctx.range_to),
                       verdict=(verdict_from_q(fitted.portfolio.joint_p)
                                if np.ptp(fitted.portfolio_returns) > 0 else "conditional"),
                       stats=statistics,
                       payload=LensPayload(lens="table", title="Portfolio exposure X-ray", data={
                           "columns": ["kind", "name", "group", "net_weight", "gross_weight", "factor",
                                       "weighted_loading", "ci_lo", "ci_hi", "p", "q", "variance_share"],
                           "rows": fitted.rows}),
                       method=MethodInfo(model="exposure_xray", version=VERSION,
                                         formula="r_portfolio=sum w_i*r_i; beta_group=OLS(sum w_i*r_i ~ factors)",
                                         assumptions=assumptions), provenance=ctx.provenance,
                       python_snippet="from lattice_quant.exposure_xray import xray\n"
                       "result = xray(asset_returns, factors, weights, groups)\nprint(result.rows)")


register(Model(StudyDef(id="exposure_xray", name="Exposure X-ray", category="risk", placement="lens",
                        question="Which holdings and groups produce the portfolio's factor exposures?",
                        method="Fixed-weight look-through; HAC; covariance-aware groups; full-table BH",
                        inputs=[StudyInput(name="weights", kind="choice"),
                                StudyInput(name="factors", kind="choice")]), VERSION, run))
