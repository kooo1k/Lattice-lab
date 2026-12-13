"""DA-28 calendar proxy, with prediction assessed beyond the known pre-open price."""
from dataclasses import dataclass

import numpy as np
import pandas as pd
import statsmodels.api as sm
from lattice_contracts.models import (
    Assumption, LensPayload, MethodInfo, Range, Series, Stat, StudyDef, StudyInput, StudyResult,
)
from scipy.stats import norm

from lattice_quant.regression_warnings import inspect_fit
from lattice_quant.bootstrap import stationary_interval
from lattice_quant.evidence import check, evidence_note, minimum_detectable_effect
from lattice_quant.helpers import ObservationShortfall, aligned_frame, positive_integer
from lattice_quant.model_fit_diagnostics import single_break
from lattice_quant.registry import Model, ModelContext, register
from lattice_quant.verdicts import evidence_verdict
from lattice_quant.rolling_ols import ols_hac
from lattice_quant.study_helpers import VERSION
from lattice_quant.series_units import encode_series_metadata, percent_log_return


@dataclass(frozen=True)
class WeekendEvidence:
    beta: float
    intercept: float
    beta_se: float
    beta_ci: tuple[float, float]
    beta_percentile_ci: tuple[float, float]
    slope_p: float
    placebo_p: float
    gain: float
    gain_ci: tuple[float, float]
    gain_se: float
    forecast_p: float
    predictions: np.ndarray
    hit_rate: float


def _beta_batch(a: np.ndarray) -> np.ndarray:
    centered = a - a.mean(axis=1, keepdims=True)
    x, y = centered[:, :, 0], centered[:, :, 1]
    sxx = (x * x).sum(axis=1)
    return np.divide((x * y).sum(axis=1), sxx,
                     out=np.full(len(a), np.nan), where=sxx > 0)


def _break_tests(y: np.ndarray, design: np.ndarray, residual: np.ndarray, dates: list[str],
                 *, used_for_verdict: bool = True) -> list[dict]:
    if len(y) < 20:
        return []
    diagnostic, location = single_break(y, design, residual, dates)
    return [{"id": "bai_perron", "methodName": "Bai–Perron single-break sup-F (block wild bootstrap)",
             "date": dates[location] if location is not None else None, "stat": diagnostic.stat,
             "sample": "selected_sample" if used_for_verdict else "trailing_52_weeks",
             "n": len(y), "p": diagnostic.p, "usedForVerdict": used_for_verdict}]


def _detected_break(tests: list[dict]) -> dict | None:
    return next(({key: test[key] for key in ("id", "methodName", "date", "p", "usedForVerdict")}
                 for test in tests if test["usedForVerdict"] and test["p"] is not None and test["p"] < .05), None)


def detected_weekend_break(windows) -> dict | None:
    """Use the same pre-open and opening observations as the weekend-gap fit."""
    if len(windows) < 20:
        return None
    x, y = percent_log_return([(window.weekend_return, window.monday_gap) for window in windows]).T
    design = sm.add_constant(x, has_constant="add")
    if np.linalg.matrix_rank(design) < 2:
        return None
    return _detected_break(_break_tests(y, design, sm.OLS(y, design).fit().resid,
                                        [window.monday_open_at for window in windows]))


def influence_diagnostic(x: np.ndarray, y: np.ndarray, dates: list[str], beta_se: float) -> dict:
    design = sm.add_constant(x, has_constant="add")
    fitted = sm.OLS(y, design).fit()
    influence = fitted.get_influence()
    leverage = influence.hat_matrix_diag
    supported = leverage < 1 - 1e-12
    change = np.divide(-fitted.resid * fitted.model.pinv_wexog[1], 1 - leverage,
                       out=np.full(len(y), np.nan), where=supported)
    cooks = influence.cooks_distance[0] if supported.all() else np.divide(
        fitted.resid ** 2 * leverage, 2 * fitted.mse_resid * (1 - leverage) ** 2,
        out=np.full(len(y), np.nan), where=supported)
    points = [{"date": date, "cooksDistance": float(cook) if np.isfinite(cook) else None,
               "betaWithout": float(fitted.params[1] + delta) if valid else None,
               "deltaBeta": float(delta) if valid else None,
               "flagged": bool(abs(delta) > beta_se)}
              for date, cook, delta, valid in zip(dates, cooks, change, supported, strict=True)]
    return {"id": "cooks_distance", "methodName": "Cook’s distance and leave-one-weekend-out OLS",
            "betaStandardError": beta_se, "points": points,
            "flaggedWeekends": [point for point in points if point["flagged"]],
            "flaggedDates": [point["date"] for point in points if point["flagged"]]}


def sensitivity_fits(x: np.ndarray, y: np.ndarray, dates: list[str], full: WeekendEvidence,
                     flagged: list[dict]) -> list[dict]:
    fits = [{"id": "fullFit", "methodName": "OLS with Newey–West uncertainty", "n": len(y), "excludedDate": None,
             "beta": full.beta, "ci": list(full.beta_ci)}]
    influential = max(flagged, key=lambda weekend: abs(weekend["deltaBeta"]), default=None)
    if influential is not None:
        keep = np.array([date != influential["date"] for date in dates])
        try:
            ci = list(ols_hac(x[keep], y[keep]).ci)
        except ValueError:
            ci = None  # The deletion slope may be finite even if its HAC uncertainty is undefined.
        fits.append({"id": "withoutFlaggedWeekend", "methodName": "OLS with Newey–West uncertainty", "n": int(keep.sum()),
                     "excludedDate": influential["date"][:10], "excludedWeekend": influential,
                     "beta": influential["betaWithout"], "ci": ci})
    robust = sm.RLM(y, sm.add_constant(x, has_constant="add"), M=sm.robust.norms.HuberT()).fit()
    robust_ci = robust.conf_int()[1]
    fits.append({"id": "huberFit", "methodName": "Huber regression (H1 uncertainty)", "n": len(y), "excludedDate": None,
                 "beta": float(robust.params[1]), "ci": robust_ci.tolist() if np.isfinite(robust_ci).all() else None})
    return fits


def weekend_evidence(values: np.ndarray, train_size: int = 8) -> WeekendEvidence:
    train_size = positive_integer(train_size, "train_size", 8)
    if values.ndim != 2 or values.shape[1] != 2 or not np.isfinite(values).all():
        raise ValueError("Weekend evidence needs two finite columns")
    minimum = max(12, train_size + 4)
    if len(values) < minimum:
        raise ObservationShortfall(f"At least {minimum} complete weekends required", len(values), minimum)
    x, y = values.T
    fitted = ols_hac(x, y)
    # Testing beta=0 would mostly rediscover the shared Friday-price denominator.
    incremental = ols_hac(x, y - x)
    interval = stationary_interval(values, lambda a: float(_beta_batch(a[None])[0]),
                                   block_size=min(3, len(values)), reps=399,
                                   vectorized_statistic=_beta_batch)
    forecasts = []
    for i in range(train_size, len(x)):
        design = np.column_stack([np.ones(i), x[:i]])
        coefficients, _, rank, _ = np.linalg.lstsq(design, y[:i], rcond=None)
        if rank < 2:
            raise ValueError("weekend forecast training predictor is constant")
        forecasts.append(float(np.array([1, x[i]]) @ coefficients))
    forecasts = np.asarray(forecasts)
    # Persistence baseline: Monday price equals the already observed pre-open price.
    actual, baseline = y[train_size:], x[train_size:]
    gains = (actual - baseline) ** 2 - (actual - forecasts) ** 2
    gain_interval = stationary_interval(gains, np.mean, block_size=min(3, len(gains)), reps=399,
                                        vectorized_statistic=lambda a: a.mean(axis=1))
    lags = min(len(gains) - 1, int(np.floor(4 * (len(gains) / 100) ** (2 / 9))))
    inference = sm.OLS(gains, np.ones((len(gains), 1))).fit(
        cov_type="HAC", cov_kwds={"maxlags": lags, "use_correction": True}, use_t=False)
    p_forecast = float(norm.sf(inference.tvalues[0])) if inference.bse[0] > 0 else 1.0
    xc, residual = x - x.mean(), (y - x) - (y - x).mean()
    scale = np.sqrt((xc @ xc) * (residual @ residual))
    observed = abs(float(xc @ residual / scale)) if scale > 0 else 0.0
    null = [abs(float(np.roll(xc, shift) @ residual / scale)) if scale > 0 else 0.0
            for shift in range(1, len(x))]
    placebo = float((1 + np.count_nonzero(np.asarray(null) >= observed - 1e-12)) / len(x))
    hit = float(np.mean(np.sign(forecasts - baseline) == np.sign(actual - baseline)))
    return WeekendEvidence(fitted.beta, fitted.intercept, fitted.se, fitted.ci, interval.ci, incremental.p, placebo,
                           float(gains.mean()), gain_interval.ci, float(inference.bse[0]), p_forecast, forecasts, hit)


def run(ctx: ModelContext) -> StudyResult:
    # Local import keeps quant's other models independent of the data service.
    from lattice_data.monday_open import extract_monday_open_windows

    asset = str(ctx.params.get("asset", next(iter(ctx.inputs), "nvdax")))
    if asset not in ctx.inputs or not ctx.provenance:
        raise ValueError("weekend_gap requires tokenized prices and their provenance")
    frame = aligned_frame({asset: ctx.inputs[asset]}, min_obs=3)
    start, end = pd.Timestamp(ctx.range_from), pd.Timestamp(ctx.range_to)
    if start.tz is None or end.tz is None or start > end:
        raise ValueError("range must be ordered and timezone-aware")
    prices = frame.loc[start:end, asset]
    if (prices <= 0).any():
        raise ValueError("tokenized prices must be positive")
    source = Series(instrument_id=asset, field="price", freq="1h",
                    points=[(t.isoformat(), float(p)) for t, p in prices.items()],
                    provenance=ctx.provenance[0])
    windows = extract_monday_open_windows(source)
    values = percent_log_return([(w.weekend_return, w.monday_gap) for w in windows]).reshape(-1, 2)
    train = positive_integer(ctx.params.get("train_size", 8), "train_size", 8)
    evidence = weekend_evidence(values, train)
    x, y = values.T
    inspect_fit({"weekend move": x, "Monday gap": y}, y - (evidence.intercept + evidence.beta * x), 2,
                "Weekend-move regression")
    dates = [window.monday_open_at for window in windows]
    x, y = values.T
    design = sm.add_constant(x, has_constant="add")
    breaks = _break_tests(y, design, y - evidence.intercept - evidence.beta * x, dates)
    recent = np.asarray(pd.to_datetime(dates, utc=True) >= end - pd.Timedelta(weeks=52))
    if 20 <= recent.sum() < len(y) and np.linalg.matrix_rank(design[recent]) == 2:
        trailing_dates = [date for date, keep in zip(dates, recent, strict=True) if keep]
        trailing = sm.OLS(y[recent], design[recent]).fit()
        breaks.extend(_break_tests(y[recent], design[recent], trailing.resid, trailing_dates, used_for_verdict=False))
    detected = _detected_break(breaks)
    influence = influence_diagnostic(x, y, dates, evidence.beta_se)
    fits = sensitivity_fits(x, y, dates, evidence, influence["flaggedWeekends"])
    sensitivity = {fit["id"]: fit for fit in fits}
    sensitivity.setdefault("withoutFlaggedWeekend", None)
    ps = [evidence.slope_p, evidence.forecast_p, evidence.placebo_p]
    adequate = len(windows) >= 30 and len(evidence.predictions) >= 12
    effect = (evidence.gain > 0 and evidence.gain_ci[0] > 0
              and (evidence.beta_ci[0] > 1 or evidence.beta_ci[1] < 1))
    verdict = evidence_verdict(ps, effect_ok=effect, adequate=adequate)
    if detected and verdict in ("significant", "weak"):
        verdict = "unstable"
    checks = [check("Beat the pre-open price on later weekends", evidence.forecast_p, 0.05),
              check("Weekend link beyond the pre-open price", evidence.slope_p, 0.05),
              check("Beat shifted weekend comparisons", evidence.placebo_p, 0.05)]
    if not adequate:
        checks = [check("Complete weekends", len(windows), 30, minimum=True, scale=30),
                  check("Weekends held back for testing", len(evidence.predictions), 12, minimum=True, scale=12)]
    note = evidence_note(evidence.gain, evidence.gain_se, len(evidence.predictions),
                         "squared percentage points", "Reduction in forecast error versus the pre-open price",
                         checks, one_sided=True, expected_sign=1)
    note["betaMinimumDetectableEffect"] = minimum_detectable_effect(evidence.beta_se)
    stats = [Stat(name="Monday-gap beta", value=evidence.beta, ci=evidence.beta_ci,
                  p=evidence.slope_p, q=evidence.slope_p),
             Stat(name="Walk-forward MSE gain over pre-open persistence", value=evidence.gain,
                  ci=evidence.gain_ci, p=evidence.forecast_p, q=evidence.forecast_p),
             Stat(name="Incremental-link placebo p", value=evidence.placebo_p,
                  p=evidence.placebo_p, q=evidence.placebo_p),
             Stat(name="Incremental-direction hit rate", value=evidence.hit_rate),
             Stat(name="Complete weekends", value=len(windows)),
             Stat(name="Held-out weekends", value=len(evidence.predictions)),
             Stat(name="10:00 ET hourly observations", value=len(windows)),
             Stat(name="Monday-gap beta (stationary bootstrap percentile)", value=evidence.beta,
                  ci=evidence.beta_percentile_ci)]
    return StudyResult(
        study_id="weekend_gap", params={"asset": asset, "train_size": train, "seriesMetadata": encode_series_metadata({
            "x": {"label": "Weekend move, percent log return", "unit": "%"},
            "y": {"label": "Monday gap, percent log return", "unit": "%"},
        })},
        range=Range(from_=ctx.range_from, to=ctx.range_to), verdict=verdict, stats=stats,
        payload=LensPayload(lens="scatter", title="Weekend tokenized trading → opening-price proxy",
                            data={"points": [{"x": float(x), "y": float(y), "group": "weekend", "date": date}
                                             for (x, y), date in zip(values, dates, strict=True)],
                                  "fits": [{"group": "weekend", "slope": evidence.beta,
                                            "intercept": evidence.intercept, "ci": list(evidence.beta_ci)}],
                                  "evidenceNote": note, "detectedBreak": detected, "breakTests": breaks,
                                  "influence": influence,
                                  "diagnostics": [{"id": influence["id"], "methodName": influence["methodName"],
                                                   "pass": not influence["flaggedDates"],
                                                   "detail": "Flag each weekend whose removal changes beta by more "
                                                             "than one full-fit Newey–West standard error.",
                                                   "flaggedDates": influence["flaggedDates"]}],
                                  "sensitivityFits": fits, "sensitivity": sensitivity}),
        method=MethodInfo(model="weekend_gap", version=VERSION,
                          formula="x=100 log(P_pre/P_Fri); y=100 log(P_open/P_Fri); y=a+b*x; incremental null b=1",
                          assumptions=[
                              Assumption(name="Monday open proxy", ok=True,
                                         detail="DA-28 uses the 10:00 ET hourly bar, 30 minutes after the NYSE open. "
                                         "It pairs the Friday 16:00 ET close with the latest price before 09:30 ET. "
                                         "NYSE holidays shift the session and timestamps respect ET daylight saving."),
                              Assumption(name="adequate validation history", ok=adequate,
                                         detail="Strong verdict requires 30 complete weekends and 12 "
                                         "held-out weekends; shorter history is conditional."),
                              Assumption(name="incremental prediction", ok=effect,
                                         detail="The primary 95% slope interval uses Bartlett Newey–West with "
                                         "finite-sample correction and normal critical values, consistent with "
                                         "the test of beta=1. The paired bootstrap percentile interval is a "
                                         "separate sensitivity check and can be asymmetric. Forecasts must beat holding "
                                         "the pre-open price. Max of three prespecified p-values "
                                         "gates the conjunction; no cross-study FDR claim."),
                              Assumption(name="Stable relationship", ok=detected is None,
                                         detail="The Bai–Perron result for the selected sample blocks a supportive "
                                         "forecast verdict. The trailing 52-week result is a sensitivity check."),
                              Assumption(name="weak dependence and shift-invariant null", ok=False,
                                         detail="Not established. Paired stationary bootstrap uses "
                                         "399 draws, expected block length 3 and seed 0. Circular "
                                         "placebo shifts pre-open returns against incremental gaps. "
                                         "On-chain tokenized prices are not exchange prints. "
                                         "Data by CoinGecko API.")]), provenance=ctx.provenance,
        python_snippet="import numpy as np\nfrom lattice_quant.weekend_gap import weekend_evidence\n"
        f"evidence = weekend_evidence(np.column_stack([weekend_return, monday_gap]), {train})\n"
        "print(evidence.beta, evidence.beta_ci, evidence.beta_percentile_ci, evidence.gain, evidence.gain_ci)")


register(Model(StudyDef(id="weekend_gap", name="Weekend-gap prediction", category="lens",
                        placement="lens", question="Does weekend trading predict the opening proxy?",
                        method="DA-28; bootstrap; walk-forward; persistence baseline; placebo",
                        inputs=[StudyInput(name="asset", kind="instrument", default="nvdax"),
                                StudyInput(name="train_size", kind="number", default=8)]),
               VERSION, run, min_obs=12))
