"""Monday-open proxy and NYSE weekend alignment for tokenized stocks (DA-28).

Per docs/ARCHITECTURE.md:
CoinGecko's tokenized-stock data reflects the on-chain market, not the exchange.
On hourly data, the Monday open proxy uses the 10:00 ET hourly bar, 30 minutes
after the NYSE open (09:30 ET); the Friday close uses the 16:00 ET hourly bar.
"""
from __future__ import annotations

import bisect
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Literal
from zoneinfo import ZoneInfo

from lattice_contracts.models import Assumption, CleaningStep, FieldName, Point, Series

from lattice_data.coingecko_client import format_iso_utc

NY_TZ = ZoneInfo("America/New_York")

MONDAY_OPEN_ASSUMPTION = Assumption(
    name="Monday open proxy",
    ok=True,
    detail="tokenized price at the 10:00 ET hourly bar (30 minutes after the NYSE open); Friday close at 16:00 ET",
)

ProxyMetric = Literal[
    "monday_open_price",
    "friday_close_price",
    "weekend_return",
    "monday_gap",
]

_CLOSE_LOOKBACK = timedelta(minutes=60)
_PRE_OPEN_LOOKBACK = timedelta(minutes=90)
_OPEN_PROXY_MAX_DELAY = timedelta(minutes=30)


@dataclass(frozen=True)
class MondayOpenWindow:
    """Aligned observations across one NYSE weekend / holiday closure."""

    friday_close_at: str
    friday_close: float
    weekend_close_at: str
    weekend_close: float
    monday_open_at: str
    monday_open: float
    weekend_return: float
    monday_gap: float
    exact_0935: bool


def _easter_sunday(year: int) -> date:
    """Anonymous Gregorian algorithm for Easter Sunday."""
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


def _observed_fixed_holiday(year: int, month: int, day: int, *, sat_friday: bool = True) -> date:
    d = date(year, month, day)
    if d.weekday() == 5 and sat_friday:
        return d - timedelta(days=1)
    if d.weekday() == 6:
        return d + timedelta(days=1)
    return d


def nyse_holidays(year: int) -> set[date]:
    """Return standard scheduled NYSE full-day holidays for a given calendar year."""
    holidays: set[date] = {
        _observed_fixed_holiday(year, 1, 1, sat_friday=False),  # New Year's Day (NYSE Rule 7.2)
        _nth_weekday(year, 1, 0, 3),  # Martin Luther King, Jr. Day
        _nth_weekday(year, 2, 0, 3),  # Washington's Birthday
        _easter_sunday(year) - timedelta(days=2),  # Good Friday
        _last_weekday(year, 5, 0),  # Memorial Day
        _observed_fixed_holiday(year, 7, 4),  # Independence Day
        _nth_weekday(year, 9, 0, 1),  # Labor Day
        _nth_weekday(year, 11, 3, 4),  # Thanksgiving Day
        _observed_fixed_holiday(year, 12, 25),  # Christmas Day
    }
    if year >= 2022:
        holidays.add(_observed_fixed_holiday(year, 6, 19))  # Juneteenth
    return {d for d in holidays if d.weekday() < 5}


def is_nyse_trading_day(d: date) -> bool:
    """Return True if date `d` is a regular NYSE weekday trading session."""
    if d.weekday() >= 5:
        return False
    return d not in nyse_holidays(d.year)


def _parse_iso_utc(ts: str) -> datetime:
    if ts.endswith("Z"):
        ts = ts[:-1] + "+00:00"
    return datetime.fromisoformat(ts).astimezone(UTC)


def _ny_datetime_to_utc(d: date, t: time) -> datetime:
    return datetime.combine(d, t, tzinfo=NY_TZ).astimezone(UTC)


def _latest_at_or_before(
    times: list[datetime],
    values: list[float],
    *,
    upper_inclusive: datetime,
    lower_inclusive: datetime,
) -> tuple[datetime, float] | None:
    idx = bisect.bisect_right(times, upper_inclusive) - 1
    if idx < 0:
        return None
    candidate_t = times[idx]
    if candidate_t < lower_inclusive:
        return None
    return candidate_t, values[idx]


def _latest_strictly_before(
    times: list[datetime],
    values: list[float],
    *,
    upper_exclusive: datetime,
    lower_inclusive: datetime,
) -> tuple[datetime, float] | None:
    idx = bisect.bisect_left(times, upper_exclusive) - 1
    if idx < 0:
        return None
    candidate_t = times[idx]
    if candidate_t < lower_inclusive:
        return None
    return candidate_t, values[idx]


def _earliest_at_or_after(
    times: list[datetime],
    values: list[float],
    *,
    lower_inclusive: datetime,
    upper_inclusive: datetime,
) -> tuple[datetime, float] | None:
    idx = bisect.bisect_left(times, lower_inclusive)
    if idx >= len(times):
        return None
    candidate_t = times[idx]
    if candidate_t > upper_inclusive:
        return None
    return candidate_t, values[idx]


def extract_monday_open_windows(
    series: Series,
    *,
    respect_nyse_holidays: bool = True,
    include_recent_5m: bool = False,
) -> list[MondayOpenWindow]:
    """Extract Friday 16:00 ET close, pre-open weekend close, and Monday 10:00 ET hourly open proxy (30m after open)."""
    if not series.points:
        return []

    parsed: dict[datetime, float] = {}
    for iso_ts, val in series.points:
        if val > 0.0:
            parsed[_parse_iso_utc(iso_ts)] = float(val)
    if not parsed:
        return []

    ordered = sorted(parsed.items(), key=lambda pair: pair[0])
    times = [pair[0] for pair in ordered]
    values = [pair[1] for pair in ordered]

    first_ny_date = times[0].astimezone(NY_TZ).date()
    last_ny_date = times[-1].astimezone(NY_TZ).date()

    # Enumerate every Saturday between first_ny_date and last_ny_date
    days_until_sat = (5 - first_ny_date.weekday()) % 7
    sat = first_ny_date + timedelta(days=days_until_sat)

    seen_pairs: set[tuple[date, date]] = set()
    windows: list[MondayOpenWindow] = []

    while sat <= last_ny_date:
        close_date = sat - timedelta(days=1)
        open_date = sat + timedelta(days=2)

        if respect_nyse_holidays:
            while not is_nyse_trading_day(close_date):
                close_date -= timedelta(days=1)
            while not is_nyse_trading_day(open_date):
                open_date += timedelta(days=1)

        pair_key = (close_date, open_date)
        sat += timedelta(days=7)
        if pair_key in seen_pairs:
            continue
        seen_pairs.add(pair_key)

        close_target = _ny_datetime_to_utc(close_date, time(16, 0))
        nyse_open = _ny_datetime_to_utc(open_date, time(9, 30))
        hourly = not include_recent_5m
        open_proxy_target = _ny_datetime_to_utc(open_date, time(10) if hourly else time(9, 35))

        fri_obs = _latest_at_or_before(
            times,
            values,
            upper_inclusive=close_target,
            lower_inclusive=close_target - _CLOSE_LOOKBACK,
        )
        wk_obs = _latest_strictly_before(
            times,
            values,
            upper_exclusive=nyse_open,
            lower_inclusive=nyse_open - _PRE_OPEN_LOOKBACK,
        )
        mon_obs = _earliest_at_or_after(
            times,
            values,
            lower_inclusive=open_proxy_target,
            upper_inclusive=open_proxy_target if hourly else open_proxy_target + _OPEN_PROXY_MAX_DELAY,
        )

        if fri_obs is None or wk_obs is None or mon_obs is None:
            continue

        fri_dt, fri_px = fri_obs
        wk_dt, wk_px = wk_obs
        mon_dt, mon_px = mon_obs

        windows.append(
            MondayOpenWindow(
                friday_close_at=format_iso_utc(fri_dt),
                friday_close=fri_px,
                weekend_close_at=format_iso_utc(wk_dt),
                weekend_close=wk_px,
                monday_open_at=format_iso_utc(mon_dt),
                monday_open=mon_px,
                weekend_return=(wk_px / fri_px) - 1.0,
                monday_gap=(mon_px / fri_px) - 1.0,
                exact_0935=(not hourly and mon_dt == open_proxy_target),
            )
        )

    return windows


def monday_open_proxy_series(
    series: Series,
    *,
    metric: ProxyMetric = "monday_open_price",
    respect_nyse_holidays: bool = True,
    include_recent_5m: bool = False,
) -> Series:
    """Build a weekly aligned Series for the weekend-gap / Monday-open proxy study."""
    windows = extract_monday_open_windows(series, respect_nyse_holidays=respect_nyse_holidays,
                                          include_recent_5m=include_recent_5m)

    points: list[Point]
    out_field: FieldName
    if metric == "monday_open_price":
        out_field = "price"
        points = [(w.monday_open_at, w.monday_open) for w in windows]
    elif metric == "friday_close_price":
        out_field = "price"
        points = [(w.friday_close_at, w.friday_close) for w in windows]
    elif metric == "weekend_return":
        out_field = "return"
        points = [(w.monday_open_at, w.weekend_return) for w in windows]
    elif metric == "monday_gap":
        out_field = "return"
        points = [(w.monday_open_at, w.monday_gap) for w in windows]
    else:
        raise ValueError(f"Unsupported Monday-open proxy metric: {metric!r}")

    prov = series.provenance.model_copy(deep=True)
    prov.cleaning.append(
        CleaningStep(
            kind="calendar_align",
            count=len(points),
            detail=(
                "Aligned 24/7 tokenized prices to Friday 16:00 ET close and the intraday opening-price proxy."
                if include_recent_5m else
                "Aligned 24/7 tokenized prices to Friday 16:00 ET close and the "
                "10:00 ET hourly bar (30 minutes after the NYSE open)."
            ),
        )
    )
    if points:
        prov.as_of = points[-1][0]

    return Series(
        instrument_id=series.instrument_id,
        field=out_field,
        freq="1w",
        points=points,
        provenance=prov,
    )
