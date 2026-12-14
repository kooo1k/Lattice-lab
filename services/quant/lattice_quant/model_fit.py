"""Regression workbench using supplied aligned inputs and an explicit design."""
import json

import numpy as np
import pandas as pd
import statsmodels.api as sm
from scipy.stats import probplot
from statsmodels.tsa.stattools import acf

from lattice_contracts.models import (
    Assumption, MethodInfo, ModelAcfPoint, ModelCoefficient, ModelComparison, ModelFitPoint,
    ModelFitSpec, ModelFitSummary, ModelPayload, ModelQqPoint, ModelTerm, Range, Stat,
    StudyDef, StudyInput, StudyResult,
)
from lattice_contracts.models import RegimeCounts
from lattice_quant.regression_warnings import inspect_fit
from lattice_quant.amm import finite
from lattice_quant.helpers import ObservationShortfall, aligned_frame, position_exposure, positive_integer
from lattice_quant.evidence import check, evidence_note
from lattice_quant.model_fit_diagnostics import expanding_walk, residual_diagnostics, shift_placebo
from lattice_quant.regimes import STATES, pre_period_regimes
from lattice_quant.registry import Model, ModelContext, register, verdict_from_q
from lattice_quant.series_units import encode_series_metadata
from lattice_quant.study_helpers import VERSION
from lattice_quant.verdicts import adjust_fdr

MIN_OBS = 12
MIN_REGIME_OBS = 3
MAX_DESIGN_CONDITION = 10_000


def _regime_definition(source: str) -> str:
    if source.startswith("regime history: "):
        source = f"{source.removeprefix('regime history: ').upper()} daily"
    return (f"QE-15 on {source} returns before the period starts. Each fit uses up to 365 prior "
            "observations and the latest filtered state. Stressed is the highest-variance state.")


def _design(ctx: ModelContext) -> tuple[
    pd.Series, pd.DataFrame, pd.Series, list[ModelTerm], set[str], dict[str, dict[str, str]], RegimeCounts | None
]:
    y_key = str(ctx.params.get("y", "y"))
    selection = ctx.params.get("regime", "all")
    if selection not in ("all", "calm", "stressed"):
        raise ValueError("regime must be all, calm or stressed")
    terms = ctx.params.get("terms")
    if isinstance(terms, str):
        terms = json.loads(terms)
    if not isinstance(terms, list) or not terms or y_key not in ctx.inputs:
        raise ValueError("model_fit requires a target and a nonempty list of terms")
    source_key = ctx.params.get("regimeSource")
    if source_key is not None and (source_key == y_key or source_key not in ctx.inputs
                                   or source_key in ("regime", "regime_cutoff") or "regime" in ctx.inputs):
        raise ValueError("regimeSource must name a separate return series with no supplied regime labels")
    inputs = {}
    for key, series in ctx.inputs.items():
        if key not in ("regime", "regime_cutoff", source_key):
            inputs[key] = series
    frame = aligned_frame(inputs, min_obs=MIN_OBS)
    if y_key not in frame:
        raise ValueError("the reserved regime input cannot be the target")
    states = pd.Series([None] * len(frame), index=frame.index, dtype=object)
    if "regime" in ctx.inputs:
        raw = ctx.inputs["regime"]
        if not raw.index.equals(frame.index):
            raise ValueError("regime labels must align with the model inputs")
        states = raw.map({0: "calm", 1: "normal", 2: "stressed", **{s: s for s in STATES}})
        if states.isna().any():
            raise ValueError("regime labels must be calm, normal, stressed or codes 0, 1, 2")
    elif selection != "all" and source_key is None:
        raise ValueError("regime filtering requires the regime input")

    start, end = pd.Timestamp(ctx.range_from), pd.Timestamp(ctx.range_to)
    if pd.isna(start) or pd.isna(end) or start.tz is None or end.tz is None or start > end:
        raise ValueError("sample range must be ordered and timezone-aware")
    frame, states = frame.loc[start:end], states.loc[start:end]
    if source_key is not None:
        cutoffs = ctx.inputs.get("regime_cutoff")
        if cutoffs is None or not cutoffs.index.equals(inputs[y_key].index):
            raise ValueError("regime_cutoff must provide a start timestamp for each target row")
        cutoffs = cutoffs.loc[frame.index]
        for date, cutoff in cutoffs.items():
            cutoff = pd.Timestamp(cutoff)
            if pd.isna(cutoff) or cutoff.tz is None or cutoff > date:
                raise ValueError("regime cutoff must be timezone-aware and at or before its target row")
        if len(frame):
            states = pre_period_regimes(ctx.inputs[source_key], cutoffs)
    design = pd.DataFrame(index=frame.index)
    definitions = []
    term_metadata = {}
    required_states = set()
    for item in terms:
        if isinstance(item, str):
            item = {"id": item}
        if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not item["id"].strip():
            raise ValueError("each term needs a nonempty string id")
        term_id = item["id"]
        role = item.get("role", "regressor")
        if term_id in design or term_id in (y_key, "intercept", "regime"):
            raise ValueError("term IDs must be unique and separate from the target and reserved IDs")
        label, unit = item.get("label", term_id), None
        if role == "regressor":
            source = item.get("source", term_id)
            if source not in frame or source == y_key:
                raise ValueError(f"regressor {term_id} requires an available source distinct from y")
            column = frame[source]
            metadata = ctx.series_metadata.get(source, {})
            label = item.get("label", metadata.get("label", term_id))
            unit = metadata.get("unit")
        elif role == "regime":
            state = item.get("state")
            if state not in STATES or ("regime" not in ctx.inputs and source_key is None):
                raise ValueError("regime terms require a state and aligned regime labels")
            column = states.eq(state).astype(float)
            required_states.add(state)
            unit = "1"
        elif role == "interaction":
            parts = item.get("inputs")
            if not isinstance(parts, list) or len(parts) < 2:
                raise ValueError("interaction terms need at least two input keys")
            column = pd.Series(1.0, index=frame.index)
            units = []
            known_units = True
            for part in parts:
                if isinstance(part, str) and part.startswith("regime:"):
                    state = part.split(":", 1)[1]
                    if state not in STATES or ("regime" not in ctx.inputs and source_key is None):
                        raise ValueError("regime interactions require valid states and regime inputs")
                    column *= states.eq(state).astype(float)
                    required_states.add(state)
                elif part in design:
                    column *= design[part]
                    part_unit = term_metadata.get(part, {}).get("unit")
                    known_units &= part_unit is not None
                    if part_unit not in (None, "1"):
                        units.append(part_unit)
                elif part in frame and part != y_key:
                    column *= frame[part]
                    part_unit = ctx.series_metadata.get(part, {}).get("unit")
                    known_units &= part_unit is not None
                    if part_unit not in (None, "1"):
                        units.append(part_unit)
                else:
                    raise ValueError(f"interaction input {part!r} must be a source or an earlier term")
            if known_units:
                unit = " × ".join(units) or "1"
        else:
            raise ValueError("term role must be regressor, regime or interaction")
        design[term_id] = column
        if unit is not None:
            term_metadata[term_id] = {"label": label, "unit": unit}
            if unit != "1" and not label.endswith(f" ({unit})"):
                label = f"{label} ({unit})"
        definitions.append(ModelTerm(id=term_id, label=label, role=role))
    counts = (RegimeCounts(**{state: int(states.eq(state).sum()) for state in STATES}) if states.notna().any() else None)
    if selection != "all":
        keep = states == selection
        frame, design, states = frame.loc[keep], design.loc[keep], states.loc[keep]
    if not np.isfinite(design.to_numpy()).all():
        raise ValueError("regressor terms must be finite")
    return frame[y_key], design, states, definitions, required_states, term_metadata, counts


def _check_design(terms: pd.DataFrame, labels: pd.Series, definitions: list[ModelTerm],
                  required_states: set[str], sample_unit: str) -> None:
    n = len(terms)
    names = [term.label for term in definitions]
    values = terms.to_numpy()
    centered = values - values.mean(axis=0)
    scale = np.linalg.norm(centered, axis=0)
    constant = np.flatnonzero(np.ptp(values, axis=0) == 0)
    if len(constant):
        raise ValueError(f"{names[constant[0]]} is constant across {n} {sample_unit}, making the model singular")
    # Center and scale each term so changing measurement units does not change this check.
    normalized = np.column_stack([np.ones(n) / np.sqrt(n), centered / scale])
    _, singular_values, directions = np.linalg.svd(normalized, full_matrices=False)
    rank = np.count_nonzero(singular_values > singular_values[0] * max(normalized.shape) * np.finfo(float).eps)
    if rank < normalized.shape[1] or singular_values[0] > MAX_DESIGN_CONDITION * singular_values[-1]:
        weakest = np.abs(directions[-1, 1:])
        involved = [name for name, weight in zip(names, weakest, strict=True) if weight > 0.1 * weakest.max()]
        raise ValueError(f"{' and '.join(involved)} are too similar with {n} {sample_unit}")
    for state in sorted(required_states):
        count = int(labels.eq(state).sum())
        if min(count, n - count) < MIN_REGIME_OBS:
            raise ValueError(f"Only {count} of {n} {sample_unit} are {state}; the model needs at least "
                             f"{MIN_REGIME_OBS} {sample_unit} in and outside that regime")


def _fit(y: np.ndarray, design: np.ndarray, estimator: str, lags: int):
    model = sm.OLS(y, design)
    if estimator == "OLS":
        return model.fit()
    return model.fit(cov_type="HAC", cov_kwds={
        "maxlags": lags, "kernel": "bartlett", "use_correction": True,
    }, use_t=False)


def _subset_fit(y: np.ndarray, design: np.ndarray, terms: list[ModelTerm],
                keep: np.ndarray, estimator: str, lags: int) -> dict:
    n = int(keep.sum())
    sample = design[keep]
    varies = np.ptp(sample[:, 1:], axis=0) > 1e-9 if n else np.zeros(len(terms), dtype=bool)
    columns = ["intercept", *(term.id for term, use in zip(terms, varies, strict=True) if use)]
    selected = sample[:, np.r_[True, varies]]
    result = {"n": n, "excludedTerms": [term.id for term, use in zip(terms, varies, strict=True) if not use]}
    if n < max(MIN_OBS, len(columns) + 5, lags + 1) or np.linalg.matrix_rank(selected) < len(columns):
        return {**result, "reason": "Too few independent observations for this fit."}
    fitted = _fit(y[keep], selected, estimator, lags)
    interval = fitted.conf_int()
    if not np.isfinite(interval).all() or not np.isfinite(fitted.pvalues).all():
        return {**result, "reason": "This sample does not support coefficient uncertainty."}
    q = adjust_fdr(fitted.pvalues[1:]) if len(columns) > 1 else []
    return {**result, "r2": float(fitted.rsquared) if len(columns) > 1 else 0.0, "coefficients": [
        {"term": term, "estimate": float(fitted.params[i]), "p": float(fitted.pvalues[i]),
         "q": float(q[i - 1]) if i else None, "ciLow": float(interval[i, 0]), "ciHigh": float(interval[i, 1])}
        for i, term in enumerate(columns)
    ]}


def _regressor_robustness(ctx: ModelContext, terms: list[ModelTerm], dates: list[str], y: np.ndarray,
                          design: np.ndarray, estimator: str, lags: int, slope_q: np.ndarray) -> dict:
    raw_terms = ctx.params["terms"]
    if isinstance(raw_terms, str):
        raw_terms = json.loads(raw_terms)
    concentration, robustness = [], []
    for i, (raw, term) in enumerate(zip(raw_terms, terms, strict=True), 1):
        if term.role != "regressor":
            continue
        x = design[:, i]
        influence = (x - np.median(x)) ** 2
        top = np.argsort(-influence, kind="stable")[:5]
        share = float(influence[top].sum() / influence.sum()) if influence.sum() else 0.0
        if share >= .5:
            concentration.append({"term": term.id, "count": int(np.count_nonzero(influence[top])),
                                  "share": share, "dates": [dates[j] for j in top if influence[j] > 0],
                                  "text": f"A few large changes in {term.label} account for most of its variation."})
        source = raw if isinstance(raw, str) else raw.get("source", term.id)
        if source != "sofr":
            continue
        changed = np.abs(x) > 1e-9
        without_largest = np.ones(len(y), dtype=bool)
        without_largest[top[influence[top] > 0]] = False
        robustness.append({"term": term.id, "n": len(y), "changedDays": int(changed.sum()),
                           "unchangedDays": int((~changed).sum()),
                           "changeDaysOnly": _subset_fit(y, design, terms, changed, estimator, lags),
                           "withoutChangeDays": _subset_fit(y, design, terms, ~changed, estimator, lags),
                           "withoutLargestChanges": _subset_fit(y, design, terms, without_largest, estimator, lags),
                           "detail": "Counts use the aligned design. A constant term is omitted in a subset. "
                                     "HAC lags count retained rows."})
    return {"qByTerm": {term.id: float(q) for term, q in zip(terms, slope_q, strict=True)},
            "sofr": robustness, "evidenceNotes": concentration}


def _rolling(y: np.ndarray, design: np.ndarray, first: int, window: int,
             estimator: str, lags: int) -> dict[int, tuple[float, float, float]]:
    results = {}
    for end in range(window, len(y) + 1):
        x, target = design[end - window:end], y[end - window:end]
        if np.linalg.matrix_rank(x) == x.shape[1]:
            fit = _fit(target, x, estimator, lags)
            lo, hi = fit.conf_int()[first]
            if np.isfinite([fit.params[first], lo, hi]).all():
                results[end - 1] = float(fit.params[first]), float(lo), float(hi)
    return results


def _comparison(y: np.ndarray, design: np.ndarray, terms: list[ModelTerm],
                full) -> list[ModelComparison]:
    reduced = [i + 1 for i, term in enumerate(terms) if term.role != "interaction"]
    rows = [("Intercept only", [], sm.OLS(y, design[:, :1]).fit())]
    if 0 < len(reduced) < len(terms):
        rows.append(("Without interactions", [terms[i - 1].id for i in reduced],
                     sm.OLS(y, design[:, [0, *reduced]]).fit()))
    rows.append(("Selected model", [term.id for term in terms], full))
    best = min(fit.aic for _, _, fit in rows)
    return [ModelComparison(model=name, terms=ids, r2=fit.rsquared, aic=fit.aic, delta_aic=fit.aic - best)
            for name, ids, fit in rows]


def run(ctx: ModelContext) -> StudyResult:
    target, terms, labels, definitions, required_states, term_metadata, counts = _design(ctx)
    estimator = str(ctx.params.get("estimator", "OLS")).upper()
    if estimator not in ("OLS", "HAC"):
        raise ValueError("estimator must be OLS or HAC")
    lags = positive_integer(ctx.params.get("hacLags", 0), "hacLags", 0)
    if estimator == "OLS" and lags:
        raise ValueError("hacLags applies only to HAC")
    window = positive_integer(ctx.params.get("rollingWindow", 30), "rollingWindow", 3)
    y = target.to_numpy()
    design = np.column_stack([np.ones(len(y)), terms.to_numpy()])
    n, k = design.shape
    minimum = max(MIN_OBS, k + 5, lags + 1)
    if n < minimum:
        regime = str(ctx.params.get("regime", "all"))
        raise ObservationShortfall(f"Model fit needs at least {minimum} selected observations", n, minimum,
                                   regime=regime if regime != "all" else None, regime_counts=counts)
    weekly_gap = str(target.name).casefold().replace(" ", "_").endswith("monday_gap")
    unit = "weekends" if weekly_gap else "observations"
    exposure = None
    if any(key in ctx.params for key in ("notionalUsd", "tradeSizeUsd", "capitalUsd", "startingCapitalUsd",
                                         "accountSizeUsd", "positionFraction", "feeBps", "costBps")):
        capital = finite(ctx.params.get("accountSizeUsd", ctx.params.get("capitalUsd", ctx.params.get("startingCapitalUsd", 10_000))),
                         "accountSizeUsd", positive=True)
        fraction = finite(ctx.params.get("positionFraction", 1), "positionFraction", positive=True)
        if fraction > 1:
            raise ValueError("positionFraction must be at most 1")
        size = ctx.params.get("tradeSizeUsd", ctx.params.get("notionalUsd"))
        if size is None and weekly_gap:
            size = 1_000
        exposure = position_exposure(capital, fraction, finite(size, "tradeSizeUsd", positive=True) if size is not None else None)
    if weekly_gap and n >= 60:
        # A third of the selected sample gives several windows while keeping at least 20 weekends per fit.
        window = min(60, n // 3) if window == 30 else max(20, window)
    _check_design(terms, labels, definitions, required_states, unit)
    fit = _fit(y, design, estimator, lags)
    if fit.ssr <= np.finfo(float).eps * (y @ y) or (fit.bse <= 0).any():
        raise ValueError("model_fit requires estimable uncertainty and nonzero residual variance")
    params = [("intercept", "Intercept"), *((term.id, term.label) for term in definitions)]
    ci = fit.conf_int()
    coefficients = [ModelCoefficient(term=term, label=label, estimate=fit.params[i], se=fit.bse[i],
                                     t=fit.tvalues[i], p=fit.pvalues[i], ci_low=ci[i, 0], ci_high=ci[i, 1])
                    for i, (term, label) in enumerate(params)]
    dates = [stamp.isoformat() for stamp in target.index]
    prediction = fit.get_prediction(design).summary_frame()
    leverage = np.sum(np.linalg.qr(design)[0] ** 2, axis=1)
    sigma = float(np.sqrt(fit.mse_resid))
    residual = fit.resid
    inspect_fit({str(target.name): y, **{term: terms[term].to_numpy() for term in terms}}, residual, k)
    first = next((i + 1 for i, term in enumerate(definitions) if term.role == "regressor"), 1)
    rolling = _rolling(y, design, first, window, estimator, lags) if window > max(k, lags) else {}
    points = []
    for i, date in enumerate(dates):
        beta, lo, hi = rolling.get(i, (None, None, None))
        points.append(ModelFitPoint(
            date=date, y=y[i], x=dict(zip(terms.columns, design[i, 1:], strict=True)),
            fitted=fit.fittedvalues[i], pi_low=prediction.obs_ci_lower.iloc[i],
            pi_high=prediction.obs_ci_upper.iloc[i],
            std_resid=residual[i] / (sigma * np.sqrt(1 - leverage[i])) if leverage[i] < 1 - 1e-12 else None,
            regime=labels.iloc[i], rolling_beta=beta, rolling_low=lo, rolling_high=hi,
        ))
    placebo = shift_placebo(y, design, float(fit.rsquared))
    walk = expanding_walk(y, design, dates)
    diagnostics = residual_diagnostics(y, design, residual, dates, placebo, walk)
    qq, _ = probplot(residual / sigma, fit=True)
    slope_q = adjust_fdr([coefficient.p for coefficient in coefficients[1:]])
    stats = [Stat(name=c.label, value=c.estimate, p=c.p, ci=(c.ci_low, c.ci_high),
                  q=None if i == 0 else float(slope_q[i - 1])) for i, c in enumerate(coefficients)]
    stability = next(item for item in diagnostics if item.id == "bai_perron")
    if stability.passed is False:
        verdict, phrase = "unstable", "the break check flags instability"
    elif n < 30 or stability.passed is None:
        verdict, phrase = "conditional", "the available sample limits inference"
    else:
        verdict = verdict_from_q(max(float(min(slope_q)), placebo.p))
        phrase = ("the in-sample association cleared the slope and placebo checks" if verdict == "significant"
                  else "the slope and placebo checks give limited evidence")
    metadata = {
        "breakTestUsedForVerdict": "bai_perron",
        "regressorRobustness": json.dumps(_regressor_robustness(ctx, definitions, dates, y, design, estimator,
                                                               lags, slope_q), ensure_ascii=False),
    }
    series_metadata = {**ctx.series_metadata, **term_metadata}
    coefficient = coefficients[1 + int(np.argmin(slope_q))]
    effect_unit = (f"{series_metadata.get(str(target.name), {}).get('unit', 'outcome units')} per "
                   f"{series_metadata.get(coefficient.term, {}).get('unit', 'input unit')}")
    checks = [check("At least one input has a clear link", min(slope_q), .05),
              check("The fit beats shifted comparisons", placebo.p, .05)]
    if stability.p is not None:
        checks.append(check("The link stays steady over time", stability.p, .05, minimum=True))
    if n < 30 and stability.passed is not False:
        checks = [check("Enough observations for the fit", n, 30, minimum=True, scale=30)]
    metadata["evidenceNote"] = json.dumps(evidence_note(coefficient.estimate, coefficient.se, n, effect_unit,
                                                        coefficient.label, checks), ensure_ascii=False)
    if series_metadata:
        metadata["seriesMetadata"] = encode_series_metadata(series_metadata)
    regime_method = []
    if "regimeSource" in ctx.params:
        source = str(ctx.params["regimeSource"])
        metadata["regimeSource"] = source
        regime_method.append(Assumption(name="Regime definition", ok=True, detail=_regime_definition(source)))
    payload = ModelPayload(
        spec=ModelFitSpec(y=str(target.name), terms=definitions, estimator=estimator,
                          hac_lags=lags, regime=ctx.params.get("regime", "all")),
        coefficients=coefficients,
        fit=ModelFitSummary(n=n, r2=fit.rsquared, adj_r2=fit.rsquared_adj, sigma=sigma, aic=fit.aic, bic=fit.bic),
        series=points, diagnostics=diagnostics,
        acf=[ModelAcfPoint(lag=lag, value=value)
             for lag, value in enumerate(acf(residual, nlags=min(20, n - 1), fft=True))],
        acf_bound=1.96 / np.sqrt(n),
        qq=[ModelQqPoint(theoretical=a, sample=b) for a, b in zip(*qq, strict=True)],
        placebo=placebo, walk_forward=walk, comparison=_comparison(y, design, definitions, fit),
        regime_counts=counts, exposure=exposure,
        finding=f"The fitted model explains {fit.rsquared:.0%} of the selected variation, and {phrase}.",
    )
    return StudyResult(
        study_id="model_fit", params={"y": str(target.name), "estimator": estimator, "hacLags": lags,
                                      "regime": payload.spec.regime, "rollingWindow": window, **metadata},
        range=Range(from_=ctx.range_from, to=ctx.range_to), provenance=ctx.provenance,
        verdict=verdict, stats=stats, payload=payload,
        method=MethodInfo(model="model_fit", version=VERSION, formula="y = intercept + X beta + error",
                          assumptions=[
                              *regime_method,
                              Assumption(name="identifiable design", ok=True,
                                         detail="Checked rank and the condition number of the scaled design. "
                                         "Regime terms require at least three rows in and outside their regime."),
                              Assumption(name="inference and forecast calibration", ok=False,
                                         detail="Lags count retained rows. "
                                         "HAC uses Bartlett weights, small-sample correction and normal inference. "
                                         "Observation intervals add pooled residual variance to coefficient uncertainty. "
                                         "Diagnostic p-values are nominal and slope q-values use BH. "
                                         f"Rolling intervals track {params[first][1]} over {window} retained rows."),
                          ]),
        python_snippet="from lattice_quant.registry import get\n"
        "result = get('model_fit').run(ctx)\nprint(result.payload.coefficients, result.payload.fit)",
    )


register(Model(StudyDef(id="model_fit", name="Regression model fit", category="time_series",
                        placement="lens", question="What does the supplied regression explain?",
                        method="OLS or Newey–West, residual diagnostics and expanding evaluation",
                        inputs=[StudyInput(name="y", kind="instrument"), StudyInput(name="terms", kind="choice"),
                                StudyInput(name="estimator", kind="choice", default="OLS", options=["OLS", "HAC"]),
                                StudyInput(name="hacLags", kind="number", default=0),
                                StudyInput(name="regime", kind="choice", default="all",
                                           options=["all", "calm", "stressed"]),
                                StudyInput(name="rollingWindow", kind="window", default=30)]),
               VERSION, run, min_obs=MIN_OBS))
