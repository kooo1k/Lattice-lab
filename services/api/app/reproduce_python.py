"""Generate self-contained Python reproduction scripts from archived ledger runs (QE-31).

Each script:
- Reads the user's own CoinGecko / FRED API keys from environment variables
  (never embeds keys or Lattice's own data).
- Fetches public data from CoinGecko and/or FRED, applies the same cleaning
  and alignment parameters, and runs the same statsmodels/numpy estimator.
- Includes the archived result's expected output values as comments so the user
  can verify exact reproduction.
"""
from __future__ import annotations

from contextlib import closing
import json
import re
from typing import Any

from lattice_data.adapters.coingecko import MAJOR_COINS
from lattice_data.categories import TOKENIZED_ASSET_REGISTRY

from app import ledger
from app.provider import ApiError

_KEY_RE = re.compile(r"^[0-9a-f]{64}$")

_COIN_ID_BY_ASSET: dict[str, str] = {
    **{inst.id: inst.ids.coingecko for inst in MAJOR_COINS if inst.ids.coingecko},
    **{entry.instrument_id: entry.coingecko_coin_id for entry in TOKENIZED_ASSET_REGISTRY},
}

_FRED_ID_BY_ASSET: dict[str, str] = {
    "us10y_real": "DFII10",
    "us10y": "DGS10",
    "us2y": "DGS2",
    "reserves": "WRESBAL",
    "sofr": "SOFR",
    "effr": "EFFR",
    "cpi": "CPIAUCSL",
    "payrolls": "PAYEMS",
    "pce": "PCEPI",
    "dxy": "DTWEXBGS",
}


def load_archived_study(reproducibility_key: str) -> dict[str, Any]:
    """Load an archived StudyResult JSON dict from the research ledger by key."""
    if not _KEY_RE.fullmatch(reproducibility_key):
        raise ApiError(400, "invalid_reproducibility_key", "Reproducibility key must be a 64-character hex digest")
    preview = ledger.preview_body(reproducibility_key)
    if preview is not None:
        return json.loads(preview)
    with closing(ledger._connect()) as conn:
        row = conn.execute(
            "SELECT body FROM reproducible_results WHERE key = ?",
            (reproducibility_key,),
        ).fetchone()
    if row is None:
        raise ApiError(404, "unknown_reproducibility_key", "No saved run matches that reproducibility key")
    return json.loads(row["body"])


def _expected_comments(result: dict[str, Any], key: str) -> list[str]:
    lines = [
        f"# Lattice reproduction script for study: {result.get('studyId')}",
        f"# Reproducibility key: {key}",
        f"# Range: {result.get('range', {}).get('from')} to {result.get('range', {}).get('to')}",
        f"# Expected verdict: {result.get('verdict')}",
    ]
    for stat in result.get("stats") or []:
        name = stat.get("name")
        val = stat.get("value")
        ci = stat.get("ci")
        p_val = stat.get("p")
        parts = [f"{name} = {val!r}"]
        if ci is not None:
            parts.append(f"95% CI = [{ci[0]!r}, {ci[1]!r}]")
        if p_val is not None:
            parts.append(f"p = {p_val!r}")
        lines.append("# Expected " + ", ".join(parts))
    return lines


def _weekend_gap_script(result: dict[str, Any], key: str) -> str:
    params = result.get("params") or {}
    asset = str(params.get("asset") or "nvdax").strip().lower()
    coin_id = _COIN_ID_BY_ASSET.get(asset, asset)
    train_size = int(params.get("train_size", 8))
    rng = result.get("range") or {}
    range_from = str(rng.get("from") or "")
    range_to = str(rng.get("to") or "")
    expected_block = "\n".join(_expected_comments(result, key))

    return f'''#!/usr/bin/env python3
"""Self-contained reproduction of Lattice `weekend_gap` ({asset}).

Requirements:
    pip install httpx numpy pandas scipy statsmodels

Usage:
    export COINGECKO_API_KEY="your-key"
    python reproduce_weekend_gap_{asset}.py

Data by CoinGecko API.
"""
{expected_block}
from __future__ import annotations

import bisect
import json
import math
import os
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import httpx
import numpy as np
import statsmodels.api as sm
from scipy.stats import norm

ASSET = {asset!r}
COINGECKO_COIN_ID = {coin_id!r}
RANGE_FROM = {range_from!r}
RANGE_TO = {range_to!r}
TRAIN_SIZE = {train_size}

NY_TZ = ZoneInfo("America/New_York")
CLOSE_LOOKBACK = timedelta(minutes=60)
PRE_OPEN_LOOKBACK = timedelta(minutes=90)
OPEN_PROXY_MAX_DELAY = timedelta(minutes=30)


def _parse_iso(ts: str) -> datetime:
    if ts.endswith("Z"):
        ts = ts[:-1] + "+00:00"
    return datetime.fromisoformat(ts).astimezone(UTC)


def _easter_sunday(year: int) -> date:
    a = year % 19
    b, c = divmod(year, 100)
    d, e = divmod(b, 4)
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = divmod(c, 4)
    ell = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * ell) // 451
    month, day = divmod(h + ell - 7 * m + 114, 31)
    return date(year, month, day + 1)


def _nth_weekday(year: int, month: int, weekday: int, n: int) -> date:
    first = date(year, month, 1)
    offset = (weekday - first.weekday()) % 7
    return first + timedelta(days=offset + 7 * (n - 1))


def _last_weekday(year: int, month: int, weekday: int) -> date:
    nxt = date(year + 1, 1, 1) if month == 12 else date(year, month + 1, 1)
    last = nxt - timedelta(days=1)
    offset = (last.weekday() - weekday) % 7
    return last - timedelta(days=offset)


def _observed_fixed(year: int, month: int, day: int, *, sat_friday: bool = True) -> date:
    d = date(year, month, day)
    if d.weekday() == 5 and sat_friday:
        return d - timedelta(days=1)
    if d.weekday() == 6:
        return d + timedelta(days=1)
    return d


def nyse_holidays(year: int) -> set[date]:
    holidays = {{
        _observed_fixed(year, 1, 1, sat_friday=False),
        _nth_weekday(year, 1, 0, 3),
        _nth_weekday(year, 2, 0, 3),
        _easter_sunday(year) - timedelta(days=2),
        _last_weekday(year, 5, 0),
        _observed_fixed(year, 7, 4),
        _nth_weekday(year, 9, 0, 1),
        _nth_weekday(year, 11, 3, 4),
        _observed_fixed(year, 12, 25),
    }}
    if year >= 2022:
        holidays.add(_observed_fixed(year, 6, 19))
    return {{d for d in holidays if d.weekday() < 5}}


def is_nyse_trading_day(d: date) -> bool:
    return d.weekday() < 5 and d not in nyse_holidays(d.year)


def fetch_hourly_prices(coin_id: str, start: datetime, end: datetime) -> list[tuple[datetime, float]]:
    api_key = os.getenv("COINGECKO_API_KEY", "").strip()
    if not api_key:
        raise SystemExit("Set COINGECKO_API_KEY in your environment before running this script.")
    base_url = os.getenv("COINGECKO_BASE_URL", "https://pro-api.coingecko.com/api/v3").rstrip("/")
    headers = {{"x-cg-pro-api-key": api_key}}

    q_start = start.replace(minute=0, second=0, microsecond=0)
    q_end = end.replace(minute=0, second=0, microsecond=0) + timedelta(hours=1)
    by_ts: dict[datetime, float] = {{}}
    with httpx.Client(timeout=30.0, headers=headers) as client:
        cursor = q_start
        while cursor < q_end:
            wend = min(q_end, cursor + timedelta(days=90))
            resp = client.get(
                f"{{base_url}}/coins/{{coin_id}}/market_chart/range",
                params={{
                    "vs_currency": "usd",
                    "from": int(cursor.timestamp()),
                    "to": int(wend.timestamp()),
                    "interval": "hourly",
                }},
            )
            resp.raise_for_status()
            body = resp.json()
            for pair in body.get("prices") or []:
                if not isinstance(pair, list) or len(pair) < 2 or pair[0] is None or pair[1] is None:
                    continue
                dt = datetime.fromtimestamp(float(pair[0]) / 1000.0, tz=UTC)
                val = float(pair[1])
                if math.isfinite(val) and val > 0.0 and start <= dt <= end:
                    by_ts[dt] = val
            cursor = wend
    return sorted(by_ts.items(), key=lambda item: item[0])


def extract_windows(points: list[tuple[datetime, float]]) -> list[tuple[float, float]]:
    times = [p[0] for p in points]
    values = [p[1] for p in points]
    first_ny = times[0].astimezone(NY_TZ).date()
    last_ny = times[-1].astimezone(NY_TZ).date()
    sat = first_ny + timedelta(days=(5 - first_ny.weekday()) % 7)
    seen: set[tuple[date, date]] = set()
    windows: list[tuple[float, float]] = []

    while sat <= last_ny:
        close_d = sat - timedelta(days=1)
        open_d = sat + timedelta(days=2)
        while not is_nyse_trading_day(close_d):
            close_d -= timedelta(days=1)
        while not is_nyse_trading_day(open_d):
            open_d += timedelta(days=1)
        sat += timedelta(days=7)
        if (close_d, open_d) in seen:
            continue
        seen.add((close_d, open_d))

        close_t = datetime.combine(close_d, time(16, 0), tzinfo=NY_TZ).astimezone(UTC)
        open_t = datetime.combine(open_d, time(9, 30), tzinfo=NY_TZ).astimezone(UTC)
        proxy_t = datetime.combine(open_d, time(9, 35), tzinfo=NY_TZ).astimezone(UTC)

        i_fri = bisect.bisect_right(times, close_t) - 1
        fri = values[i_fri] if i_fri >= 0 and times[i_fri] >= close_t - CLOSE_LOOKBACK else None

        i_wk = bisect.bisect_left(times, open_t) - 1
        wk = values[i_wk] if i_wk >= 0 and times[i_wk] >= open_t - PRE_OPEN_LOOKBACK else None

        i_mon = bisect.bisect_left(times, proxy_t)
        mon = values[i_mon] if i_mon < len(times) and times[i_mon] <= proxy_t + OPEN_PROXY_MAX_DELAY else None

        if fri is None or wk is None or mon is None:
            continue
        windows.append((100.0 * math.log(wk / fri), 100.0 * math.log(mon / fri)))
    return windows


def ols_hac(x: np.ndarray, y: np.ndarray) -> tuple[float, tuple[float, float], float]:
    design = sm.add_constant(x, has_constant="add")
    lags = int(np.floor(4 * (len(x) / 100.0) ** (2.0 / 9.0)))
    fit = sm.OLS(y, design).fit(
        cov_type="HAC",
        cov_kwds={{"maxlags": lags, "kernel": "bartlett", "use_correction": True}},
        use_t=False,
    )
    lo, hi = fit.conf_int(alpha=0.05)[1]
    return float(fit.params[1]), (float(lo), float(hi)), float(fit.pvalues[1])


def main() -> None:
    start, end = _parse_iso(RANGE_FROM), _parse_iso(RANGE_TO)
    points = fetch_hourly_prices(COINGECKO_COIN_ID, start, end)
    windows = extract_windows(points)
    arr = np.asarray(windows, dtype=float)
    x, y = arr[:, 0], arr[:, 1]

    beta, beta_ci, _ = ols_hac(x, y)
    _, _, slope_p = ols_hac(x, y - x)

    forecasts = []
    for i in range(TRAIN_SIZE, len(x)):
        design = np.column_stack([np.ones(i), x[:i]])
        coef, _, _, _ = np.linalg.lstsq(design, y[:i], rcond=None)
        forecasts.append(float(np.array([1.0, x[i]]) @ coef))
    forecasts_arr = np.asarray(forecasts)
    actual, baseline = y[TRAIN_SIZE:], x[TRAIN_SIZE:]
    gains = (actual - baseline) ** 2 - (actual - forecasts_arr) ** 2
    g_lags = min(len(gains) - 1, int(np.floor(4 * (len(gains) / 100.0) ** (2.0 / 9.0))))
    g_fit = sm.OLS(gains, np.ones((len(gains), 1))).fit(
        cov_type="HAC",
        cov_kwds={{"maxlags": g_lags, "use_correction": True}},
        use_t=False,
    )
    forecast_p = float(norm.sf(g_fit.tvalues[0])) if g_fit.bse[0] > 0 else 1.0

    output = {{
        "asset": ASSET,
        "complete_weekends": len(windows),
        "held_out_weekends": len(forecasts_arr),
        "beta": beta,
        "beta_ci": [beta_ci[0], beta_ci[1]],
        "slope_p": slope_p,
        "forecast_p": forecast_p,
    }}
    print(json.dumps(output, indent=2))


if __name__ == "__main__":
    main()
'''


def _generic_study_script(result: dict[str, Any], key: str) -> str:
    study_id = str(result.get("studyId") or "study")
    params = result.get("params") or {}
    rng = result.get("range") or {}
    expected_block = "\n".join(_expected_comments(result, key))
    public_params = {
        k: v
        for k, v in params.items()
        if k not in ("reproducibilityKey", "dataHash", "codeVersion", "parameterHash", "seriesMetadata", "evidenceNote")
    }
    x_id = str(public_params.get("x") or "us10y_real")
    y_id = str(public_params.get("y") or "btc")
    fred_x = _FRED_ID_BY_ASSET.get(x_id)
    cg_y = _COIN_ID_BY_ASSET.get(y_id, y_id)

    return f'''#!/usr/bin/env python3
"""Self-contained reproduction template for Lattice `{study_id}`.

Requirements:
    pip install httpx numpy pandas statsmodels

Usage:
    export COINGECKO_API_KEY="your-coingecko-key"
    export FRED_API_KEY="your-fred-key"
    python reproduce_{study_id}.py

Data by CoinGecko API and FRED.
"""
{expected_block}
from __future__ import annotations

import json
import os
from datetime import UTC, datetime

import httpx
import numpy as np
import pandas as pd
import statsmodels.api as sm

STUDY_ID = {study_id!r}
PARAMS = {json.dumps(public_params, sort_keys=True)}
RANGE_FROM = {str(rng.get("from") or "")!r}
RANGE_TO = {str(rng.get("to") or "")!r}
COINGECKO_ID = {cg_y!r}
FRED_SERIES_ID = {fred_x!r}


def fetch_coingecko_daily(coin_id: str, start: datetime, end: datetime) -> pd.Series:
    api_key = os.getenv("COINGECKO_API_KEY", "").strip()
    if not api_key:
        raise SystemExit("Set COINGECKO_API_KEY in your environment.")
    base_url = os.getenv("COINGECKO_BASE_URL", "https://pro-api.coingecko.com/api/v3").rstrip("/")
    with httpx.Client(timeout=30.0, headers={{"x-cg-pro-api-key": api_key}}) as client:
        resp = client.get(
            f"{{base_url}}/coins/{{coin_id}}/market_chart/range",
            params={{"vs_currency": "usd", "from": int(start.timestamp()), "to": int(end.timestamp()), "interval": "daily"}},
        )
        resp.raise_for_status()
        rows = resp.json().get("prices") or []
    idx = pd.to_datetime([r[0] for r in rows], unit="ms", utc=True).normalize()
    return pd.Series([float(r[1]) for r in rows], index=idx).groupby(level=0).last()


def fetch_fred_series(series_id: str, start_date: str) -> pd.Series:
    api_key = os.getenv("FRED_API_KEY", "").strip()
    if not api_key:
        raise SystemExit("Set FRED_API_KEY in your environment.")
    base_url = os.getenv("FRED_BASE_URL", "https://api.stlouisfed.org/fred").rstrip("/")
    with httpx.Client(timeout=30.0) as client:
        resp = client.get(
            f"{{base_url}}/series/observations",
            params={{"series_id": series_id, "api_key": api_key, "file_type": "json", "observation_start": start_date}},
        )
        resp.raise_for_status()
        obs = resp.json().get("observations") or []
    pts = [(o["date"], float(o["value"])) for o in obs if o.get("value") not in (None, "", ".")]
    idx = pd.to_datetime([p[0] for p in pts], utc=True)
    return pd.Series([p[1] for p in pts], index=idx)


def main() -> None:
    start = datetime.fromisoformat(RANGE_FROM.replace("Z", "+00:00")).astimezone(UTC)
    end = datetime.fromisoformat(RANGE_TO.replace("Z", "+00:00")).astimezone(UTC)
    y_lvl = fetch_coingecko_daily(COINGECKO_ID, start, end)
    y_chg = 100.0 * np.log(y_lvl / y_lvl.shift(1)).dropna()
    if FRED_SERIES_ID:
        x_lvl = fetch_fred_series(FRED_SERIES_ID, start.strftime("%Y-%m-%d"))
        x_chg = (x_lvl.diff() * 100.0).dropna()
    else:
        x_chg = y_chg.shift(1).dropna()
    df = pd.concat([x_chg.rename("x"), y_chg.rename("y")], axis=1).dropna()
    lags = int(np.floor(4 * (len(df) / 100.0) ** (2.0 / 9.0)))
    fit = sm.OLS(df["y"], sm.add_constant(df["x"])).fit(
        cov_type="HAC", cov_kwds={{"maxlags": lags, "kernel": "bartlett", "use_correction": True}}, use_t=False
    )
    lo, hi = fit.conf_int(alpha=0.05).iloc[1]
    print(json.dumps({{"studyId": STUDY_ID, "n": len(df), "beta": float(fit.params.iloc[1]), "ci": [float(lo), float(hi)], "p": float(fit.pvalues.iloc[1])}}, indent=2))


if __name__ == "__main__":
    main()
'''


def generate_reproduction_script(reproducibility_key: str) -> dict[str, Any]:
    """Return `{reproducibilityKey, studyId, filename, language, code}` for an archived run."""
    result = load_archived_study(reproducibility_key)
    study_id = str(result.get("studyId") or "study")
    if study_id == "weekend_gap":
        asset = str((result.get("params") or {}).get("asset") or "nvdax").strip().lower()
        code = _weekend_gap_script(result, reproducibility_key)
        filename = f"reproduce_weekend_gap_{asset}.py"
    else:
        code = _generic_study_script(result, reproducibility_key)
        filename = f"reproduce_{study_id}.py"
    return {
        "reproducibilityKey": reproducibility_key,
        "studyId": study_id,
        "filename": filename,
        "language": "python",
        "code": code,
    }
