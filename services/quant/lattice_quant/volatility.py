"""Observed volatility estimators and conditional variance forecasts."""
from math import log
import warnings

from arch import arch_model
from arch.bootstrap import StationaryBootstrap
import numpy as np
import pandas as pd
from lattice_contracts.models import Assumption, LensPayload, MethodInfo, Range, Stat, StudyDef, StudyInput, StudyResult
from scipy.stats import jarque_bera, norm
from statsmodels.stats.diagnostic import acorr_ljungbox

from lattice_quant.evidence import check, evidence_note
from lattice_quant.helpers import ObservationShortfall, positive_integer
from lattice_quant.registry import Model, ModelContext, register
from lattice_quant.study_helpers import VERSION

ESTIMATORS = ("close_to_close", "parkinson", "garman_klass", "yang_zhang")
LABELS = dict(zip(ESTIMATORS, ("Close to close", "Parkinson", "Garman–Klass", "Yang–Zhang"), strict=True))
MIN_GARCH = 100


def log_components(bars: pd.DataFrame) -> pd.DataFrame:
    """Compute only consecutive daily changes and use the OHLC ratios as observed."""
    if not np.isfinite(bars.to_numpy()).all() or (bars <= 0).any().any():
        raise ValueError("Volatility requires finite positive prices")
    close = np.log(bars["close"]) * 100
    same_step = bars.index.to_series().dt.normalize().diff().eq(pd.Timedelta(days=1))
    components = pd.DataFrame({"close_to_close": close.diff().where(same_step)})
    if {"open", "high", "low"} <= set(bars):
        open_, high, low = (np.log(bars[name]) * 100 for name in ("open", "high", "low"))
        if ((high < np.maximum(open_, close)) | (low > np.minimum(open_, close))).any():
            raise ValueError("Candle high and low must enclose its opening and closing prices")
        oc = close - open_
        components["park"] = (high - low) ** 2 / (4 * log(2))
        components["gk"] = .5 * (high - low) ** 2 - (2 * log(2) - 1) * oc ** 2
        components["overnight"] = (open_ - close.shift()).where(same_step)
        components["intraday"] = oc
        components["rs"] = (high - close) * (high - open_) + (low - close) * (low - open_)
    return components


def _volatility(components: np.ndarray, estimator: str) -> float:
    if estimator == "close_to_close":
        variance = components[:, 0].var(ddof=1)
    elif estimator in {"parkinson", "garman_klass"}:
        variance = components[:, 0].mean()
    else:
        n = len(components)
        k = .34 / (1.34 + (n + 1) / (n - 1))
        variance = components[:, 0].var(ddof=1) + k * components[:, 1].var(ddof=1) + (1 - k) * components[:, 2].mean()
    return float(np.sqrt(max(0, variance)))


def realized(ctx: ModelContext) -> StudyResult:
    window = positive_integer(ctx.params["window"], "window", 5)
    requested = str(ctx.params["estimator"])
    if requested not in (*ESTIMATORS, "all"):
        raise ValueError("Choose an available volatility estimator or all")
    components = log_components(pd.DataFrame(ctx.inputs)).loc[ctx.range_from:ctx.range_to]
    columns = {"close_to_close": ["close_to_close"], "parkinson": ["park"], "garman_klass": ["gk"],
               "yang_zhang": ["overnight", "intraday", "rs"]}
    rows, stats, unavailable = [], [], []
    longest = 0
    for estimator in ESTIMATORS if requested == "all" else (requested,):
        names = columns[estimator]
        if any(name not in components for name in names):
            unavailable.append({"estimator": estimator, "reason": "Requires observed OHLC candles."})
            continue
        data = components[names]
        complete = data.notna().all(axis=1)
        longest = max(longest, int(complete.groupby((~complete).cumsum()).sum().max()) if len(complete) else 0)
        # Rolling rows with gaps are omitted. Latest intervals use the same observations as the estimate.
        points = []
        for end in range(window, len(data) + 1):
            frame = data.iloc[end - window:end]
            if frame.notna().all().all():
                points.append({"date": frame.index[-1].isoformat(), "value": _volatility(frame.to_numpy(), estimator)})
        if not points:
            unavailable.append({"estimator": estimator, "reason": f"Requires {window} complete daily bars."})
            continue
        last = pd.Timestamp(points[-1]["date"])
        sample = data.loc[:last].iloc[-window:].to_numpy()
        interval = StationaryBootstrap(max(2, round(window ** (1 / 3))), sample, seed=71).conf_int(
            lambda values: _volatility(values, estimator), reps=399, method="percentile")[:, 0]
        estimate = points[-1]["value"]
        stats.append(Stat(name=LABELS[estimator], value=estimate, ci=tuple(interval)))
        rows.append({"estimator": estimator, "points": points, "n": window, "value": estimate,
                     "ciLow": float(interval[0]), "ciHigh": float(interval[1]), "asOf": points[-1]["date"]})
    if not rows:
        raise ObservationShortfall(unavailable[0]["reason"], longest, window)
    finding = f"The latest {window}-bar estimates describe price variability in the observed sample."
    note = evidence_note(None, None, window, "% per daily bar", "Realized volatility", [])
    note["text"] = "The intervals show how much the estimates vary when contiguous blocks of price observations are resampled."
    return StudyResult(
        study_id="realized_volatility", range=Range(from_=ctx.range_from, to=ctx.range_to),
        params={"asset": str(ctx.params["asset"]), "window": window,
                **({"pool": str(ctx.params["pool"])} if ctx.params.get("pool") else {})},
        verdict="conditional", stats=stats,
        payload=LensPayload(lens="table", title="How variable were prices?", data={
            "unit": "% per daily bar", "estimates": rows, "unavailable": unavailable, "finding": finding,
            "evidenceNote": note, "columns": ["Estimator", "Volatility", "95% low", "95% high"],
            "rows": [[LABELS[row["estimator"]], row["value"], row["ciLow"], row["ciHigh"]] for row in rows],
        }),
        method=MethodInfo(model="realized_volatility", version=VERSION,
                          formula="Daily log-price variance estimates, expressed as standard deviations",
                          assumptions=[Assumption(name="Measurement", ok=True,
                              detail="Close-to-close uses sample variance. Parkinson and Garman–Klass use "
                                     "within-bar ranges. Yang–Zhang combines overnight variance, intraday variance "
                                     "and Rogers–Satchell. Pointwise latest-estimate intervals use stationary "
                                     "block resampling. These are descriptive per-bar estimates.")]),
        provenance=ctx.provenance,
    )


def garch(ctx: ModelContext) -> StudyResult:
    model = str(ctx.params["model"])
    if model not in {"garch", "gjr"}:
        raise ValueError("Model must be garch or gjr")
    horizon = positive_integer(ctx.params["horizon"], "horizon")
    if horizon > 30:
        raise ValueError("Horizon must be at most 30 observed periods")
    close = log_components(pd.DataFrame(ctx.inputs))["close_to_close"].loc[ctx.range_from:ctx.range_to]
    # Fit the longest recent uninterrupted segment ending at the last observed bar.
    if close.isna().any():
        close = close.iloc[int(np.flatnonzero(close.isna())[-1]) + 1:]
    n = len(close)
    if n < MIN_GARCH:
        raise ObservationShortfall("GARCH needs 100 consecutive daily returns", n, MIN_GARCH)
    if close.std() <= 0:
        raise ValueError("GARCH needs varying daily returns")
    with warnings.catch_warnings(record=True):
        fitted = arch_model(close, mean="Constant", vol="GARCH", p=1, o=int(model == "gjr"), q=1,
                            dist="normal", rescale=False).fit(disp="off", cov_type="robust")
    params, ci = fitted.params, fitted.conf_int()
    coefficients = [{"parameter": name, "estimate": float(value), "low": float(ci.loc[name, "lower"]),
                     "high": float(ci.loc[name, "upper"]), "p": float(fitted.pvalues[name])}
                    for name, value in params.items()]
    weights = np.array([{"alpha[1]": 1., "beta[1]": 1., "gamma[1]": .5}.get(name, 0.) for name in params.index])
    persistence = float(weights @ params.to_numpy())
    variance = float(weights @ fitted.param_cov.to_numpy() @ weights)
    if not np.isfinite(variance) or not np.isfinite(ci.to_numpy()).all():
        raise ValueError("GARCH coefficient uncertainty is unavailable for this sample")
    persistence_se = np.sqrt(max(0., variance))
    rng = np.random.default_rng(71)
    forecast = fitted.forecast(horizon=horizon, method="simulation", simulations=2000, rng=rng.standard_normal,
                               reindex=False)
    expected = fitted.forecast(horizon=horizon, method="analytic", reindex=False).variance.iloc[-1].to_numpy()
    low, high = np.quantile(np.sqrt(forecast.simulations.variances[-1]), [.025, .975], axis=0)
    forecasts = [{"period": i + 1, "volatility": float(np.sqrt(v)), "ciLow": float(lo), "ciHigh": float(hi),
                  "returnLow": float(params["mu"] - norm.isf(.025) * np.sqrt(v)),
                  "returnHigh": float(params["mu"] + norm.isf(.025) * np.sqrt(v))}
                 for i, (v, lo, hi) in enumerate(zip(expected, low, high, strict=True))]
    errors = fitted.std_resid.dropna()
    diagnostics = []
    for name, values in (("Ljung–Box Q(10)", errors), ("Ljung–Box Q(10) on squared residuals", errors**2)):
        tested = acorr_ljungbox(values, lags=[10]).iloc[0]
        diagnostics.append({"name": name, "stat": float(tested["lb_stat"]), "p": float(tested["lb_pvalue"])})
    jb = jarque_bera(errors)
    diagnostics.append({"name": "Jarque–Bera", "stat": float(jb.statistic), "p": float(jb.pvalue)})
    clean = all(row["p"] >= .05 for row in diagnostics)
    stable = fitted.convergence_flag == 0 and persistence < 1 - 1e-8
    verdict = "unstable" if not stable else ("passes" if clean else "conditional")
    note = evidence_note(1 - persistence, persistence_se, n, "persistence units", "Distance from unit persistence",
                         [check("Persistence below one", persistence, 1.),
                          *[check(row["name"], row["p"], .05, minimum=True) for row in diagnostics]],
                         expected_sign=1)
    header = f"Next-period volatility is {forecasts[0]['volatility']:.2f}%."
    finding = header + (" Persistence or convergence limits interpretation." if not stable else
                        " Residual checks flag limitations." if not clean else
                        " Residual checks found no clear violation.")
    return StudyResult(
        study_id="garch", range=Range(from_=ctx.range_from, to=ctx.range_to), verdict=verdict,
        params={"asset": str(ctx.params["asset"]), "model": model, "horizon": horizon},
        stats=[Stat(name="Persistence", value=persistence, ci=(persistence - 1.96 * persistence_se,
                                                              persistence + 1.96 * persistence_se)),
               Stat(name="Next-period volatility", value=forecasts[0]["volatility"])],
        payload=LensPayload(lens="table", title="What volatility does the model forecast?", data={
            "n": n, "asOf": close.index[-1].isoformat(), "unit": "% per daily bar", "parameters": coefficients,
            "forecast": forecasts, "persistence": persistence, "diagnostics": diagnostics,
            "standardizedResiduals": [{"date": date.isoformat(), "value": float(value)} for date, value in errors.items()],
            "finding": finding, "evidenceNote": note, "columns": ["Parameter", "Estimate", "95% low", "95% high"],
            "rows": [[r["parameter"], r["estimate"], r["low"], r["high"]] for r in coefficients],
        }),
        method=MethodInfo(model="garch", version=VERSION, formula="Conditional variance with one shock and one variance lag",
                          assumptions=[Assumption(name="Forecast calibration", ok=clean and stable,
                              detail="Robust parameter intervals. GJR includes half the leverage coefficient in "
                                     "persistence. Volatility bands use 2,000 simulated innovation paths and "
                                     "fixed fitted parameters. Return bands use normal quantiles at analytic "
                                     "variance forecasts.")]),
        provenance=ctx.provenance,
    )


register(Model(StudyDef(id="realized_volatility", name="Realized volatility", category="risk", placement="lens",
                        question="How variable were prices?", method="Close to close, Parkinson, Garman–Klass and Yang–Zhang",
                        inputs=[StudyInput(name="asset", kind="instrument", default="btc"),
                                StudyInput(name="window", kind="number", default=30),
                                StudyInput(name="estimator", kind="choice", default="all", options=["all", *ESTIMATORS])]),
               VERSION, realized, 5))
register(Model(StudyDef(id="garch", name="Volatility forecast", category="risk", placement="lens",
                        question="What volatility does the model forecast?", method="GARCH(1,1) or GJR-GARCH with normal errors",
                        inputs=[StudyInput(name="asset", kind="instrument", default="btc"),
                                StudyInput(name="model", kind="choice", default="garch", options=["garch", "gjr"]),
                                StudyInput(name="horizon", kind="number", default=5)]),
               VERSION, garch, MIN_GARCH))
