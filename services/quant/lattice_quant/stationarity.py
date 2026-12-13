"""Level or trend stationarity checks using complementary null hypotheses."""
from functools import lru_cache
from inspect import signature
import json
import warnings

import numpy as np
from lattice_contracts.models import Assumption, Stat, StudyDef, StudyInput, StudyResult
from statsmodels.tools.sm_exceptions import InterpolationWarning
from statsmodels.tsa.stattools import adfuller, kpss

from lattice_quant.evidence import check, evidence_note
from lattice_quant.helpers import ObservationShortfall
from lattice_quant.registry import ModelContext
from lattice_quant.test_support import install, result

MIN_OBS = 30
_ADF_OPTIONS = {"result_object": False} if "result_object" in signature(adfuller).parameters else {}
_KPSS_OPTIONS = {"result_object": False} if "result_object" in signature(kpss).parameters else {}


def stationarity_test(values: np.ndarray, method: str, deterministic: str) -> tuple[float, float, int, dict]:
    if deterministic not in {"c", "ct"}:
        raise ValueError("Use an intercept (c) or an intercept and trend (ct)")
    if len(values) < MIN_OBS:
        raise ObservationShortfall("Stationarity tests need at least 30 observations", len(values), MIN_OBS)
    if not np.isfinite(values).all() or np.ptp(values) == 0:
        raise ValueError("Stationarity tests need a finite, varying series")
    if method == "adf":
        statistic, p, lags, _, critical, _ = adfuller(
            values, regression=deterministic, autolag="BIC", **_ADF_OPTIONS)
    else:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", InterpolationWarning)
            statistic, p, lags, critical = kpss(values, regression=deterministic, nlags="auto", **_KPSS_OPTIONS)
    return float(statistic), float(p), int(lags), {key: float(value) for key, value in critical.items()}


@lru_cache(maxsize=256)
def diagnostic_stationarity(values: tuple[float, ...]) -> tuple[float, float] | None:
    try:
        series = np.asarray(values)
        _, kpss_p, _, _ = stationarity_test(series, "kpss", "c")
        if kpss_p >= .05:
            return None
        _, adf, _, _ = stationarity_test(series, "adf", "c")
        return adf, kpss_p
    except (ValueError, FloatingPointError, np.linalg.LinAlgError):
        return None


def _run(ctx: ModelContext, method: str) -> StudyResult:
    name = str(ctx.params.get("y", "y"))
    series = ctx.inputs.get(name, next(iter(ctx.inputs.values())))
    trend = str(ctx.params.get("deterministic", "c"))
    values = series.loc[ctx.range_from:ctx.range_to].to_numpy()
    statistic, p, lag, critical = stationarity_test(values, method, trend)
    adf = method == "adf"
    null = "the series has a unit root" if adf else "the series is stationary around the selected level or trend"
    label = ("Does the series show evidence against a unit root?" if adf
             else "Does the series show evidence against stationarity?")
    evidence = evidence_note(None, None, len(values), "test statistic", method.upper(),
                             [check("Evidence against the null hypothesis", p, .05)])
    evidence["text"] = ("The p-value shows how close the result is to rejecting the test's starting assumption. "
                        "A sample target is unavailable for this test.")
    tested = result(ctx, method, label, Stat(name=method.upper(), value=statistic, p=p),
                  null, "A large p-value alone does not establish the null. "
                  + ("ADF lags are selected by BIC." if adf else
                     "KPSS uses automatic bandwidth; reported p-values are bounded by its reference table."),
                  "from lattice_quant.stationarity import stationarity_test\n"
                  f"print(stationarity_test(y, {method!r}, {trend!r}))",
                  params={"deterministic": trend, "lags": lag, "criticalValues": json.dumps(critical),
                          "transform": str(ctx.params.get("transform", "level")), "evidenceNote": json.dumps(evidence),
                          "finding": f"The test {'rejects' if p < .05 else 'does not reject'} the hypothesis that {null}."},
                  assumptions=[Assumption(name="Reference distribution", ok=True,
                                          detail="Uses the selected intercept or deterministic linear trend.")])
    if not adf and p == .10:
        tested.params["pBound"] = "at_least"
        tested.verdict = tested.payload.verdict = "not_significant"
    elif not adf and p == .01:
        tested.params["pBound"] = "at_most"
    return tested


for study, question, method_name in (
    ("adf", "Does the series show evidence against a unit root?", "Augmented Dickey–Fuller"),
    ("kpss", "Does the series show evidence against stationarity?", "Kwiatkowski–Phillips–Schmidt–Shin"),
):
    install(StudyDef(id=study, name=question, question=question, method=method_name, category="test", placement="test",
                     inputs=[StudyInput(name="y", kind="instrument", default="btc"),
                             StudyInput(name="deterministic", kind="choice", default="c", options=["c", "ct"]),
                             StudyInput(name="transform", kind="choice", default="level", options=["level", "change"])]),
            lambda ctx, kind=study: _run(ctx, kind))
