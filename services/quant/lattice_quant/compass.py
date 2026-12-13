"""Three as-of snapshots of driver sensitivity, BTC correlation and realized volatility."""
from dataclasses import dataclass

import numpy as np
import pandas as pd
from lattice_contracts.models import Assumption, LensPayload, MethodInfo, Range, Stat, StudyDef, StudyInput, StudyResult

from lattice_quant.edges import _hac, windows_param
from lattice_quant.helpers import aligned_frame
from lattice_quant.registry import Model, ModelContext, register, verdict_from_q
from lattice_quant.regression_warnings import inspect_beta
from lattice_quant.study_helpers import VERSION
from lattice_quant.verdicts import adjust_fdr

OFFSETS = (0, 15, 30)
VOL_HISTORY = 252


@dataclass(frozen=True)
class Estimate:
    value: float | None = None
    low: float | None = None
    high: float | None = None
    p: float | None = None
    date: str | None = None


def _relationship(pair: pd.DataFrame, end: pd.Timestamp, window: int, *, correlation: bool,
                  identity: bool) -> Estimate:
    values = pair.loc[:end].iloc[-window:]
    if len(values) < window:
        return Estimate()
    x, y = values.to_numpy().T
    x, y = x - x.mean(), y - y.mean()
    sxx, syy = float(x @ x), float(y @ y)
    if min(sxx, syy) <= 0:
        return Estimate()
    date = values.index[-1].isoformat()
    if identity:
        return Estimate(1., 1., 1., date=date)
    cross = float(x @ y)
    if correlation:
        estimate = float(np.clip(cross / np.sqrt(sxx * syy), -1, 1))
        zx, zy = x / np.sqrt(sxx / window), y / np.sqrt(syy / window)
        influence = (zx * zy - 0.5 * estimate * (zx ** 2 + zy ** 2)) / window
    else:
        estimate = cross / sxx
        influence = x * (y - estimate * x) / sxx
    if np.linalg.norm(y - (cross / sxx) * x) <= 1e-12 * np.sqrt(syy):
        # Deterministic collinearity has no basis for an inferential p-value.
        return Estimate(estimate, date=date)
    low, high, p = _hac(influence[None, :], np.array([estimate]))
    if correlation:
        low, high = np.clip(low, -1, 1), np.clip(high, -1, 1)
    return Estimate(estimate, float(low[0]), float(high[0]), float(p[0]), date)


def _volatility(volatility: pd.Series, end: pd.Timestamp) -> tuple[float | None, float | None, int, str | None]:
    values = volatility.loc[:end].dropna().iloc[-(VOL_HISTORY + 1):]
    if values.empty:
        return None, None, 0, None
    current, history = float(values.iloc[-1]), values.iloc[:-1].to_numpy()
    rank = float(100 * np.mean(history <= current)) if len(history) else None
    return current, rank, len(history), values.index[-1].isoformat()


def _prepare(ctx: ModelContext) -> tuple[dict[str, pd.Series], list[str], str, str, pd.Timestamp]:
    driver = str(ctx.params.get("driver", "us10y_real"))
    btc = str(ctx.params.get("btc", "btc"))
    selected = ctx.params.get("series", "all")
    assets = sorted(name for name in ctx.inputs if name != driver or name == btc)
    if selected != "all":
        assets = [part.strip() for part in str(selected).split(",")]
    if not assets or not all(assets) or len(assets) != len(set(assets)):
        raise ValueError("compass requires distinct universe asset names")
    if driver not in ctx.inputs or btc not in ctx.inputs:
        raise ValueError("compass requires driver and BTC inputs")
    start, end = pd.Timestamp(ctx.range_from), pd.Timestamp(ctx.range_to)
    if pd.isna(start) or pd.isna(end) or start.tz is None or end.tz is None or start > end:
        raise ValueError("compass range must be ordered and timezone-aware")
    series = {
        name: aligned_frame({name: ctx.inputs[name]}, min_obs=0)[name].loc[start:end]
        for name in dict.fromkeys([driver, btc, *assets]) if name in ctx.inputs
    }
    return series, assets, driver, btc, end.tz_convert("UTC")


def run(ctx: ModelContext) -> StudyResult:
    series, assets, driver, btc, end = _prepare(ctx)
    windows = windows_param(ctx)
    if not windows:
        raise ValueError("compass requires a window")
    pairs = {}
    for asset in assets:
        if asset in series:
            pairs[asset] = [
                pd.concat([series[reference], series[asset]], axis=1, join="inner").sort_index()
                for reference in (driver, btc)
            ]
    rows, statistics = [], []
    for window in windows:
        vol = {asset: series[asset].rolling(window).std(ddof=1) for asset in pairs}
        for offset in OFFSETS:
            cutoff = end - pd.Timedelta(days=offset)
            betas, correlations, vols = [], [], []
            for asset in assets:
                if asset not in pairs:
                    betas.append(Estimate())
                    correlations.append(Estimate())
                    vols.append((None, None, 0, None))
                    continue
                beta, corr = pairs[asset]
                betas.append(_relationship(beta, cutoff, window, correlation=False, identity=asset == driver))
                correlations.append(_relationship(corr, cutoff, window, correlation=True, identity=asset == btc))
                vols.append(_volatility(vol[asset], cutoff))
            beta_q = adjust_fdr([1. if item.p is None else item.p for item in betas])
            corr_q = adjust_fdr([1. if item.p is None else item.p for item in correlations])
            for asset, beta, corr, volatility, bq, cq in zip(assets, betas, correlations, vols, beta_q, corr_q, strict=True):
                bq = float(bq) if beta.p is not None else None
                cq = float(cq) if corr.p is not None else None
                rows.append([asset, window, offset, cutoff.isoformat(), beta.date, beta.value,
                             beta.low, beta.high, beta.p, bq, corr.date, corr.value,
                             corr.low, corr.high, corr.p, cq, *volatility])
                if offset == 0 and beta.p is not None:
                    statistics.append(Stat(name=f"{asset} beta, {window} observations", value=beta.value,
                                           ci=(beta.low, beta.high), p=beta.p, q=bq))
    if all(row[5] is None and row[11] is None and row[16] is None for row in rows):
        raise ValueError(f"insufficient_data: compass requires at least {min(windows)} observations in a window")
    primary = min((row for row in rows if row[2] == 0 and row[9] is not None), key=lambda row: row[9], default=None)
    if primary is not None:
        asset, window = primary[:2]
        x, y = pairs[asset][0].loc[:end].iloc[-window:].to_numpy().T
        inspect_beta(x, y, primary[5], f"{asset} versus {driver}, strongest latest beta")
    return StudyResult(
        study_id="compass", params={"driver": driver, "btc": btc, "series": ",".join(assets),
                                    "window": ",".join(map(str, windows))},
        range=Range(from_=ctx.range_from, to=ctx.range_to), provenance=ctx.provenance,
        verdict=verdict_from_q(min(stat.q for stat in statistics)) if statistics else "conditional",
        stats=statistics,
        payload=LensPayload(lens="table", title="Market compass", data={
            "columns": ["asset", "window", "offsetDays", "asOf", "betaAsOf", "beta", "betaLo", "betaHi",
                        "betaP", "betaQ", "corrAsOf", "correlation", "corrLo", "corrHi", "corrP", "corrQ",
                        "volatility", "volatilityPercentile", "volatilityHistory", "volatilityAsOf"],
            "rows": rows,
        }),
        method=MethodInfo(model="compass", version=VERSION,
                          formula="beta = cov(asset, driver) / var(driver); rho = corr(asset, BTC)",
                          assumptions=[
                              Assumption(name="as-of windows", ok=True, detail="Calendar-day offsets from range end. "
                                         "Each relationship uses matched timestamps through its cutoff. "
                                         "Windows count observations and no prices are filled."),
                              Assumption(name="uncertainty and multiple testing", ok=False,
                                         detail="Normal 95% intervals use Bartlett Newey–West for the slope "
                                         "and the Pearson influence function. At each window and offset, BH covers "
                                         "all requested assets separately for beta and correlation, including p=1 "
                                         "slots for unavailable and identity tests. Calibration assumes weak dependence "
                                         "and suitable dependence across tests."),
                              Assumption(name="volatility percentile", ok=True,
                                         detail="Sample standard deviation of supplied returns, ranked by weak "
                                         "ECDF (0 to 100) against up to 252 earlier rolling windows of that asset. "
                                         "The current window is excluded from its comparison history."),
                          ]),
        python_snippet="from lattice_quant.registry import get\nprint(get('compass').run(ctx).payload.data['rows'])",
    )


register(Model(StudyDef(id="compass", name="Market compass", category="lens", placement="lens",
                        question="How do assets move with Bitcoin and the selected driver?",
                        method="OLS beta, Pearson correlation, Newey–West intervals, universe-wide BH and rolling volatility",
                        inputs=[StudyInput(name="driver", kind="instrument", default="us10y_real"),
                                StudyInput(name="btc", kind="instrument", default="btc"),
                                StudyInput(name="series", kind="choice", default="all"),
                                StudyInput(name="window", kind="window", default="30,60,120")]),
               VERSION, run, min_obs=3))
