"""Execute a planned battery without treating diagnostics as evidence for the claim."""
import hashlib
import json
from dataclasses import replace
from math import sqrt

import numpy as np
import pandas as pd
import statsmodels.api as sm
from lattice_contracts.models import (
    Assumption, HypothesisResult, HypothesisSpec, LensPayload, MethodInfo, Range, Series,
    StudyResult, TestPayload,
)
from pydantic import Field
from scipy.stats import norm

from lattice_quant.evidence import check, closest_check, evidence_note
from lattice_quant.helpers import aligned_frame
from lattice_quant.hypothesis_battery import BatteryTest, choose_battery, claim_type, weekend_component
from lattice_quant.registry import ModelContext, get, label_result, verdict_from_q
from lattice_quant.series_units import change_description, change_unit, percent_log_return, series_change
from lattice_quant.study_helpers import VERSION
from lattice_quant.verdicts import adjust_fdr


class HypothesisEvidenceResult(HypothesisResult):
    evidence_note: dict | None = Field(default=None, alias="evidenceNote")


def _unavailable(ctx: ModelContext, study_id: str, reason: str) -> StudyResult:
    # TestPayload requires a numeric statistic. A table avoids inventing a statistic/p-value.
    return label_result(StudyResult(study_id=study_id, range=Range(from_=ctx.range_from, to=ctx.range_to),
                       verdict="conditional", stats=[],
                       payload=LensPayload(lens="table", title="Test unavailable", data={
                           "columns": ["study", "status", "reason"],
                           "rows": [[study_id, "not computed", reason]]}),
                       method=MethodInfo(model=study_id, version=VERSION,
                                         assumptions=[Assumption(name="test available", ok=False, detail=reason)]),
                       provenance=ctx.provenance))


def prepare_pair(spec: HypothesisSpec, ctx: ModelContext) -> ModelContext:
    keys = [spec.cause.instrument_id, spec.effect.instrument_id]
    selected = {}
    for role, key in zip(("x", "y"), keys, strict=True):
        if key not in ctx.inputs:
            key = role
        if key not in ctx.inputs:
            raise ValueError(f"missing hypothesis source {role}")
        selected[role] = ctx.inputs[key]
    raw = aligned_frame(selected, min_obs=3)
    frame = raw.copy()
    metadata = {}
    transforms = spec.cause.transform, spec.effect.transform
    if not ctx.params.get("inputs_transformed", False):
        for role, transform in zip(("x", "y"), transforms, strict=True):
            source = ctx.series_metadata.get(role, {})
            label = source.get("label", role)
            field = source.get("field", "yield" if transform == "diff" else "price")
            if transform in ("return", "diff"):
                if field == "price" and (raw[role] <= 0).any():
                    raise ValueError("return transforms require positive raw price levels")
                frame[role] = series_change(raw[role], field)
                metadata[role] = {"label": f"{label}, {change_description(field)}", "unit": change_unit(field)}
            elif transform == "level":
                metadata[role] = {"label": label, "unit": "%" if field == "yield" else "native"}
            else:
                raise ValueError("unsupported pair transform")
        if any(t in ("return", "diff") for t in transforms):
            frame = frame.iloc[1:]  # only the known first-difference warm-up, never arbitrary gap dropping
    start, end = pd.Timestamp(spec.sample.from_), pd.Timestamp(spec.sample.to)
    if start.tz is None or end.tz is None or start > end:
        raise ValueError("hypothesis sample must be ordered and timezone-aware")
    frame = frame.loc[start:end]
    if not np.isfinite(frame.to_numpy()).all():
        raise ValueError("hypothesis transforms produced nonfinite observations")
    return ModelContext({name: frame[name] for name in frame}, {**ctx.params, "x": "x", "y": "y"},
                         spec.sample.from_, spec.sample.to, ctx.provenance, metadata or ctx.series_metadata)


def _weekend_source(spec: HypothesisSpec, ctx: ModelContext) -> tuple[StudyResult, ModelContext, ModelContext]:
    from lattice_data.monday_open import extract_monday_open_windows

    asset = spec.cause.instrument_id
    raw_ctx = replace(ctx, params={**ctx.params, "asset": asset},
                      range_from=spec.sample.from_, range_to=spec.sample.to)
    source = get("weekend_gap").run(raw_ctx)
    prices = ctx.inputs[asset].loc[pd.Timestamp(spec.sample.from_):pd.Timestamp(spec.sample.to)]
    series = Series(instrument_id=asset, field="price", freq="1h",
                    points=[(t.isoformat(), float(p)) for t, p in prices.items()], provenance=ctx.provenance[0])
    windows = extract_monday_open_windows(series)
    index = pd.to_datetime([w.monday_open_at for w in windows], utc=True)
    pair_ctx = ModelContext({"x": pd.Series(percent_log_return([w.weekend_return for w in windows]), index=index),
                             "y": pd.Series(percent_log_return([w.monday_gap for w in windows]), index=index)},
                             {"x": "x", "y": "y"}, spec.sample.from_, spec.sample.to, ctx.provenance,
                             json.loads(source.params["seriesMetadata"]))
    return source, raw_ctx, pair_ctx


def _lead_lag_profile(ctx: ModelContext, *, weekly: bool) -> LensPayload | None:
    pair = pd.DataFrame(ctx.inputs)
    shift_frequency = None
    if weekly:
        # Keep offsets in calendar weeks, including when a week is missing or a holiday shifts the session.
        pair.index = pair.index.tz_convert("America/New_York").tz_localize(None).to_period("W-SUN")
        if not pair.index.is_unique:
            return None
        shift_frequency = pair.index.freq

    lags, correlations, counts, bands = [], [], [], []
    for lag in range(-5, 6):
        driver = pair.x.shift(lag, freq=shift_frequency)
        aligned = pd.concat([driver, pair.y], axis=1, join="inner").dropna()
        n = len(aligned)
        if n < 3 or (aligned.nunique() < 2).any():
            continue
        correlation = float(aligned.x.corr(aligned.y))
        if np.isfinite(correlation):
            lags.append(lag)
            correlations.append(correlation)
            counts.append(n)
            bands.append(1.96 / sqrt(n))
    if not lags:
        return None
    return LensPayload(lens="leadlag", title="Descriptive lead–lag profile", data={
        "lags": lags, "corr": correlations, "n": counts, "bandByLag": bands,
        "band": bands[lags.index(0)] if 0 in lags else None,
        "lagConvention": "Positive offset means the driver leads the outcome.",
        "lagUnit": "calendar week" if weekly else "aligned observation",
        "detail": "Pearson correlations with approximate pointwise 95% reference bands of ±1.96/√n. "
                  "The profile is descriptive and does not enter the hypothesis tests or verdict.",
    })


def _direction(spec: HypothesisSpec, ctx: ModelContext, kind: str,
               weekend_source: StudyResult | None) -> bool:
    if spec.direction == "any":
        return True
    if weekend_source is not None:
        low, high = weekend_source.stats[0].ci
    else:
        frame = pd.DataFrame(ctx.inputs)
        if len(frame) < 10:
            return False
        if kind == "prediction":
            target = frame.y.to_numpy()[1:]
            design = np.column_stack([np.ones(len(target)), frame.y.to_numpy()[:-1], frame.x.to_numpy()[:-1]])
            index = 2
        else:
            target = frame.y.to_numpy()
            design = np.column_stack([np.ones(len(target)), frame.x.to_numpy()])
            index = 1
        if np.linalg.matrix_rank(design) < design.shape[1]:
            return False
        lags = min(len(target) - 1, int(np.floor(4 * (len(target) / 100) ** (2 / 9))))
        fitted = sm.OLS(target, design).fit(cov_type="HAC", cov_kwds={
            "maxlags": lags, "use_correction": True}, use_t=False)
        low, high = fitted.conf_int()[index]
    return bool(low > 0 if spec.direction == "same" else high < 0)


def combine_battery(spec: HypothesisSpec, plan: tuple[BatteryTest, ...],
                    tests: list[StudyResult], *, direction_ok: bool = True,
                    integration_checked: bool = True) -> tuple[str, int]:
    if len(plan) != len(tests) or not 0 < spec.alpha < 1:
        raise ValueError("battery results must match the plan and alpha must lie in (0,1)")
    computed = [(i, test.stats[0].p) for i, test in enumerate(tests)
                if test.stats and test.stats[0].p is not None]
    qs = adjust_fdr([p for _, p in computed])
    for (i, _), q in zip(computed, qs, strict=True):
        test, role = tests[i], plan[i].role
        test.stats[0].q = float(q)
        if isinstance(test.payload, TestPayload):
            test.payload.q = float(q)
            test.payload.note = (test.payload.note or "") + f" Battery role: {role}; BH over all computed primary tests."
        if test.verdict not in ("conditional", "unstable"):
            if role == "stability":
                test.verdict = "unstable" if q < spec.alpha else "passes"
            elif role == "support":
                original_effect = test.verdict != "not_significant"
                scaled_q = min(1, float(q) * 0.05 / spec.alpha)
                test.verdict = verdict_from_q(scaled_q, original_effect and direction_ok)
            if isinstance(test.payload, TestPayload):
                test.payload.verdict = test.verdict
    passed = sum(t.verdict == "significant" if p.role == "support" else
                 t.verdict == "passes" if p.role == "stability" else False
                 for p, t in zip(plan, tests, strict=True))
    required = [(p, t) for p, t in zip(plan, tests, strict=True) if p.role != "diagnostic"]
    if any(t.verdict == "unstable" for _, t in required):
        return "unstable", passed
    if any(not t.stats or t.verdict == "conditional" for _, t in required) or not integration_checked:
        return "conditional", passed
    if not direction_ok:
        return "not_significant", passed
    support = [t for p, t in required if p.role == "support"]
    if not support or any(t.verdict == "not_significant" for t in support):
        return "not_significant", passed
    return ("significant" if all(t.verdict == "significant" for t in support) else "weak"), passed


def run_hypothesis(spec: HypothesisSpec, ctx: ModelContext) -> HypothesisResult:
    if not ctx.provenance:
        raise ValueError("hypothesis source provenance is required")
    plan, kind = choose_battery(spec), claim_type(spec)
    source, raw_ctx = None, ctx
    preparation_error = None
    try:
        if kind == "weekend":
            source, raw_ctx, pair_ctx = _weekend_source(spec, ctx)
        else:
            pair_ctx = prepare_pair(spec, ctx)
    except (ValueError, KeyError, TypeError) as exc:
        preparation_error = str(exc)
        pair_ctx = replace(ctx, range_from=spec.sample.from_, range_to=spec.sample.to)
    tests = []
    for test in plan:
        if preparation_error is not None:
            tests.append(_unavailable(pair_ctx, test.study_id, preparation_error))
            continue
        try:
            if kind == "weekend" and test.study_id.startswith("weekend_"):
                from lattice_quant.regression_warnings import run_with_warnings

                values = np.column_stack([pair_ctx.inputs["x"], pair_ctx.inputs["y"]])
                computed = label_result(run_with_warnings(
                    lambda selected: weekend_component(selected, test.study_id, source, values), raw_ctx))
            else:
                computed = get(test.study_id).run(pair_ctx)
            tests.append(computed)
        except (ValueError, TypeError, np.linalg.LinAlgError) as exc:
            tests.append(_unavailable(pair_ctx, test.study_id, str(exc)))
    direction_ok = preparation_error is None and _direction(spec, pair_ctx, kind, source)
    integration_checked = kind != "cointegration" or ctx.params.get("integration_orders_checked") is True
    overall, passed = combine_battery(spec, plan, tests, direction_ok=direction_ok,
                                      integration_checked=integration_checked)
    checks = [check(str(test.params.get("label", "Does the claim hold?")), stat.q, spec.alpha,
                    minimum=item.role == "stability")
              for item, test in zip(plan, tests, strict=True) if item.role != "diagnostic"
              for stat in test.stats[:1] if stat.q is not None]
    if overall == "unstable":
        checks = [item for item in checks if item["direction"] == "at_least"]
    n, effect, se = 0, None, None
    unit, measure = "outcome units per input unit", "The size of the link"
    expected_sign = 1 if spec.direction == "same" else -1 if spec.direction == "opposite" else None
    if source is not None and expected_sign is not None:
        beta = source.stats[0]
        n, effect, unit, measure = len(pair_ctx.inputs["x"]), beta.value, "beta", "The direction of the weekend link"
        lo, hi = beta.ci
        se = (hi - lo) / (2 * norm.isf(.025))
    elif source is None and preparation_error is None and kind != "cointegration":
        frame = pd.DataFrame(pair_ctx.inputs)
        x, y = frame.x.to_numpy(), frame.y.to_numpy()
        if kind == "prediction":
            design = np.column_stack([np.ones_like(x[:-1]), x[:-1], y[:-1]])
            y = y[1:]
        else:
            design = np.column_stack([np.ones(len(x)), x])
        n = len(y)
        if n > design.shape[1] and np.linalg.matrix_rank(design) == design.shape[1]:
            fit = sm.OLS(y, design).fit(cov_type="HAC", cov_kwds={"maxlags": min(3, n - 1), "use_correction": True})
            effect, se = float(fit.params[-1]), float(fit.bse[-1])
            units = pair_ctx.series_metadata
            unit = f"{units.get('y', {}).get('unit', 'outcome units')} per {units.get('x', {}).get('unit', 'input unit')}"
    if source is not None and expected_sign is None:
        note = {**source.payload.data["evidenceNote"], "closestCheck": closest_check(checks)}
    else:
        note = evidence_note(effect, se, n, unit, measure, checks, expected_sign=expected_sign)
    changes = []
    for item, test in zip(plan, tests, strict=True):
        if not test.stats and item.role != "diagnostic":
            changes.append(f"Supply enough valid observations to compute {item.study_id}: "
                           f"{test.method.assumptions[0].detail}")
    if kind == "cointegration" and not integration_checked:
        changes.append("Independently establish I(1) input levels before interpreting residual stationarity as cointegration.")
    if not direction_ok and preparation_error is None:
        changes.append("The requested sign must be supported by a directional HAC interval, not just an unsigned test.")
    if overall == "unstable":
        changes.append("Validate the relationship out of sample within stable regimes after the detected instability.")
    if overall in ("weak", "not_significant", "conditional"):
        changes.append("All required support tests must survive the battery-wide BH correction and adequacy/effect gates.")
    else:
        changes.append("New held-out evidence, loss of the requested direction, or detected instability would change this verdict.")
    digest = hashlib.sha256((spec.model_dump_json(by_alias=True) + json.dumps(
        [test.model_dump(mode="json", by_alias=True) for test in tests], sort_keys=True)).encode()).hexdigest()[:16]
    profile = _lead_lag_profile(pair_ctx, weekly=spec.sample.freq == "1w") if preparation_error is None else None
    return HypothesisEvidenceResult(id=f"hyp_{digest}", spec=spec, tests=tests, overall=overall,
                                    passed=int(passed), total=len(plan), would_change=changes, evidenceNote=note,
                                    lead_lag=profile)
