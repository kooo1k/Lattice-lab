"""US macroeconomic release calendar (MO-01) for event studies.

Covers:
- CPI (Consumer Price Index, BLS / FRED release_id=10) at 08:30 America/New_York.
- Nonfarm Payrolls (Employment Situation, BLS / FRED release_id=50) at 08:30 America/New_York.
- FOMC Rate Decisions (Federal Reserve FOMC statements) at 14:00 America/New_York.

All timestamps are converted to exact UTC using `zoneinfo.ZoneInfo("America/New_York")`
so US Eastern Standard Time (EST, UTC-5) and Eastern Daylight Time (EDT, UTC-4)
are handled accurately for every historical and scheduled upcoming release.
"""
from __future__ import annotations

from datetime import UTC, date, datetime, time
from typing import Any
from zoneinfo import ZoneInfo

from lattice_contracts.models import Provenance

from lattice_data.coingecko_client import format_iso_utc
from lattice_data.fred_client import FredAPIError, FredClient

ET_TZ = ZoneInfo("America/New_York")

FRED_CPI_RELEASE_ID = 10
FRED_PAYROLLS_RELEASE_ID = 50
DEFAULT_EVENT_START = "2024-01-01"

VALID_EVENT_TYPES: tuple[str, ...] = ("cpi", "fomc", "payrolls")

# Official Federal Reserve FOMC statement dates (2nd day of scheduled 2-day meetings, 14:00 ET).
# Source: https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm
FOMC_DECISION_DATES: tuple[str, ...] = (
    # 2024
    "2024-01-31", "2024-03-20", "2024-05-01", "2024-06-12",
    "2024-07-31", "2024-09-18", "2024-11-07", "2024-12-18",
    # 2025
    "2025-01-29", "2025-03-19", "2025-05-07", "2025-06-18",
    "2025-07-30", "2025-09-17", "2025-10-29", "2025-12-10",
    # 2026
    "2026-01-28", "2026-03-18", "2026-04-29", "2026-06-17",
    "2026-07-29", "2026-09-16", "2026-10-28", "2026-12-09",
    # 2027 (scheduled)
    "2027-01-27", "2027-03-17", "2027-04-28", "2027-06-09",
    "2027-07-28", "2027-09-15", "2027-11-17",
    # The October 2027 strategy meeting has no scheduled policy decision.
    # https://www.federalreserve.gov/newsevents/pressreleases/monetary20261112a.htm
)

# First publication dates from the BLS annual release calendars, 2024?2027.
# BLS did not issue standalone releases for October 2025 CPI or payrolls.
BLS_RELEASE_DATES: dict[str, tuple[str, ...]] = {
    "cpi": (
        "2024-01-11", "2024-02-13", "2024-03-12", "2024-04-10",
        "2024-05-15", "2024-06-12", "2024-07-11", "2024-08-14",
        "2024-09-11", "2024-10-10", "2024-11-13", "2024-12-11",
        "2025-01-15", "2025-02-12", "2025-03-12", "2025-04-10",
        "2025-05-13", "2025-06-11", "2025-07-15", "2025-08-12",
        "2025-09-11", "2025-10-24", "2025-12-18", "2026-01-13",
        "2026-02-13", "2026-03-11", "2026-04-10", "2026-05-12",
        "2026-06-10", "2026-07-14", "2026-08-12", "2026-09-11",
        "2026-10-14", "2026-11-10", "2026-12-10", "2027-01-13",
        "2027-02-11", "2027-03-10", "2027-04-13", "2027-05-12",
        "2027-06-10", "2027-07-14", "2027-08-11", "2027-09-14",
        "2027-10-14", "2027-11-10", "2027-12-10",
    ),
    "payrolls": (
        "2024-01-05", "2024-02-02", "2024-03-08", "2024-04-05",
        "2024-05-03", "2024-06-07", "2024-07-05", "2024-08-02",
        "2024-09-06", "2024-10-04", "2024-11-01", "2024-12-06",
        "2025-01-10", "2025-02-07", "2025-03-07", "2025-04-04",
        "2025-05-02", "2025-06-06", "2025-07-03", "2025-08-01",
        "2025-09-05", "2025-11-20", "2025-12-16", "2026-01-09",
        "2026-02-11", "2026-03-06", "2026-04-03", "2026-05-08",
        "2026-06-05", "2026-07-02", "2026-08-07", "2026-09-04",
        "2026-10-02", "2026-11-06", "2026-12-04", "2027-01-08",
        "2027-02-05", "2027-03-05", "2027-04-02", "2027-05-07",
        "2027-06-04", "2027-07-02", "2027-08-06", "2027-09-03",
        "2027-10-08", "2027-11-05", "2027-12-03",
    ),
}

_RELEASE_TIME_ET: dict[str, time] = {
    "cpi": time(8, 30),
    "payrolls": time(8, 30),
    "fomc": time(14, 0),
}

_EVENT_LABELS: dict[str, str] = {
    "cpi": "US Consumer Price Index (CPI)",
    "payrolls": "US Nonfarm Payrolls (Employment Situation)",
    "fomc": "FOMC Rate Decision",
}


def release_timestamp_utc(day_iso: str, event_type: str) -> tuple[datetime, str]:
    """Convert an ISO date (`YYYY-MM-DD`) and event type to exact UTC timestamp + ET label.

    Uses `America/New_York` so EST (UTC-5) and EDT (UTC-4) transitions are exact.
    """
    d = date.fromisoformat(day_iso)
    local_clock = _RELEASE_TIME_ET[event_type]
    local_dt = datetime.combine(d, local_clock, tzinfo=ET_TZ)
    utc_dt = local_dt.astimezone(UTC)
    tz_abbr = local_dt.tzname() or "ET"
    et_label = f"{local_clock.strftime('%H:%M')} {tz_abbr}"
    return utc_dt, et_label


def _fetch_fred_release_dates(
    fred_client: FredClient | None,
    release_id: int,
    *,
    realtime_start: str = DEFAULT_EVENT_START,
) -> tuple[list[str], str | None]:
    if fred_client is None:
        return [], None
    resp = fred_client.get_with_meta(
        "/release/dates",
        params={
            "release_id": str(release_id),
            "realtime_start": realtime_start,
            "include_release_dates_with_no_data": "true",
            "sort_order": "asc",
        },
        endpoint_template="/fred/release/dates",
    )
    rows = resp.data.get("release_dates") if isinstance(resp.data, dict) else []
    dates: list[str] = []
    for row in rows or []:
        if isinstance(row, dict) and isinstance(row.get("date"), str):
            raw = row["date"].strip()
            if len(raw) == 10:
                dates.append(raw)
    return sorted(set(dates)), resp.fetched_at


def build_event_calendar(
    *,
    fred_client: FredClient | None,
    as_of: datetime,
    sample: bool = False,
    types: set[str] | None = None,
    start: datetime | None = None,
    end: datetime | None = None,
) -> dict[str, Any]:
    """Build the US macro release calendar (CPI, FOMC, Nonfarm Payrolls) with provenance."""
    selected_types = types if types else set(VALID_EVENT_TYPES)
    as_of_utc = as_of.astimezone(UTC)
    as_of_iso = format_iso_utc(as_of_utc)

    events: list[dict[str, Any]] = []
    provenance_list: list[Provenance] = []

    calendars = {
        "cpi": (BLS_RELEASE_DATES["cpi"], FRED_CPI_RELEASE_ID, "Consumer Price Index", "cpi"),
        "payrolls": (BLS_RELEASE_DATES["payrolls"], FRED_PAYROLLS_RELEASE_ID, "Employment Situation", "empsit"),
        "fomc": (FOMC_DECISION_DATES, None, "FOMC statement", "fomc"),
    }
    for kind in VALID_EVENT_TYPES:
        if kind not in selected_types:
            continue
        official, release_id, title, series_code = calendars[kind]
        is_bls = release_id is not None
        institution = "BLS" if is_bls else "Federal Reserve"
        schedule_link = ("https://www.bls.gov/schedule/" if is_bls else
                         "https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm")
        slug = f"schedule:bls.gov/{series_code}" if is_bls else "schedule:federalreserve.gov/fomc"
        try:
            fred_dates, fetched_at = _fetch_fred_release_dates(fred_client, release_id) if is_bls else ([], None)
        except FredAPIError:
            fred_dates, fetched_at = [], None
        matched = set(fred_dates).intersection(official)
        if matched and fetched_at is not None:
            provenance_list.append(Provenance(source="fred", endpoint=f"/fred/release/dates?release_id={release_id}",
                                              fetched_at=fetched_at, as_of=max(matched), sample=sample))
        provenance_list.append(Provenance(source="derived", endpoint=schedule_link, fetched_at=as_of_iso,
                                          as_of=official[-1], sample=False))
        for day in official:
            utc_dt, et_label = release_timestamp_utc(day, kind)
            scheduled = utc_dt > as_of_utc
            fred_confirmed = day in matched and not scheduled
            source_id = f"fred:release/{release_id}" if fred_confirmed else slug
            events.append({
                "id": f"{kind}:{day}", "type": kind, "name": _EVENT_LABELS[kind], "date": day,
                "timestamp": format_iso_utc(utc_dt), "releaseTimeEt": et_label, "scheduled": scheduled,
                "source": f"{'FRED' if fred_confirmed else institution} \u00b7 {title}", "sourceId": source_id,
            })

    # Filter by optional UTC start/end bounds and sort chronologically
    filtered: list[dict[str, Any]] = []
    for ev in events:
        ts = datetime.fromisoformat(ev["timestamp"].replace("Z", "+00:00"))
        if start is not None and ts < start.astimezone(UTC):
            continue
        if end is not None and ts > end.astimezone(UTC):
            continue
        filtered.append(ev)

    filtered.sort(key=lambda e: (e["timestamp"], e["type"]))

    counts = {t: sum(1 for e in filtered if e["type"] == t) for t in VALID_EVENT_TYPES if t in selected_types}
    return {
        "asOf": as_of_iso,
        "types": sorted(selected_types),
        "counts": counts,
        "total": len(filtered),
        "dateRange": {
            "from": filtered[0]["timestamp"] if filtered else None,
            "to": filtered[-1]["timestamp"] if filtered else None,
        },
        "events": filtered,
        "provenance": [p.model_dump(by_alias=True, exclude_none=True) for p in provenance_list],
    }
