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
from lattice_data.fred_client import FredClient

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
    "2027-07-28", "2027-09-22", "2027-11-03", "2027-12-15",
)

# Official scheduled upcoming BLS CPI release dates (08:30 ET) beyond the latest FRED release date.
# Source: https://www.bls.gov/schedule/news_release/cpi.htm
SCHEDULED_UPCOMING_CPI_DATES: tuple[str, ...] = (
    "2027-01-13", "2027-02-10", "2027-03-10", "2027-04-14",
    "2027-05-12", "2027-06-10", "2027-07-14", "2027-08-11",
    "2027-09-15", "2027-10-13", "2027-11-10", "2027-12-10",
)

# Official scheduled upcoming BLS Employment Situation (Nonfarm Payrolls) dates (08:30 ET, first Friday).
# Source: https://www.bls.gov/schedule/news_release/empsit.htm
SCHEDULED_UPCOMING_PAYROLLS_DATES: tuple[str, ...] = (
    "2027-01-08", "2027-02-05", "2027-03-05", "2027-04-02",
    "2027-05-07", "2027-06-04", "2027-07-02", "2027-08-06",
    "2027-09-03", "2027-10-01", "2027-11-05", "2027-12-03",
)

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

    if "cpi" in selected_types:
        fred_dates, fetched_at = _fetch_fred_release_dates(fred_client, FRED_CPI_RELEASE_ID)
        fred_set = set(fred_dates)
        all_cpi = sorted(fred_set | set(SCHEDULED_UPCOMING_CPI_DATES))
        if fred_dates and fetched_at:
            provenance_list.append(
                Provenance(
                    source="fred",
                    endpoint="/fred/release/dates?release_id=10",
                    fetched_at=fetched_at,
                    as_of=fred_dates[-1],
                    sample=sample,
                )
            )
        provenance_list.append(
            Provenance(
                source="derived",
                endpoint="schedule:bls.gov/cpi",
                fetched_at=as_of_iso,
                as_of=SCHEDULED_UPCOMING_CPI_DATES[-1],
                sample=False,
            )
        )
        for day_iso in all_cpi:
            utc_dt, et_label = release_timestamp_utc(day_iso, "cpi")
            events.append(
                {
                    "id": f"cpi:{day_iso}",
                    "type": "cpi",
                    "name": _EVENT_LABELS["cpi"],
                    "date": day_iso,
                    "timestamp": format_iso_utc(utc_dt),
                    "releaseTimeEt": et_label,
                    "scheduled": utc_dt > as_of_utc,
                    "source": "fred:release/10" if day_iso in fred_set else "schedule:bls.gov/cpi",
                }
            )

    if "payrolls" in selected_types:
        fred_dates, fetched_at = _fetch_fred_release_dates(fred_client, FRED_PAYROLLS_RELEASE_ID)
        fred_set = set(fred_dates)
        all_nfp = sorted(fred_set | set(SCHEDULED_UPCOMING_PAYROLLS_DATES))
        if fred_dates and fetched_at:
            provenance_list.append(
                Provenance(
                    source="fred",
                    endpoint="/fred/release/dates?release_id=50",
                    fetched_at=fetched_at,
                    as_of=fred_dates[-1],
                    sample=sample,
                )
            )
        provenance_list.append(
            Provenance(
                source="derived",
                endpoint="schedule:bls.gov/empsit",
                fetched_at=as_of_iso,
                as_of=SCHEDULED_UPCOMING_PAYROLLS_DATES[-1],
                sample=False,
            )
        )
        for day_iso in all_nfp:
            utc_dt, et_label = release_timestamp_utc(day_iso, "payrolls")
            events.append(
                {
                    "id": f"payrolls:{day_iso}",
                    "type": "payrolls",
                    "name": _EVENT_LABELS["payrolls"],
                    "date": day_iso,
                    "timestamp": format_iso_utc(utc_dt),
                    "releaseTimeEt": et_label,
                    "scheduled": utc_dt > as_of_utc,
                    "source": "fred:release/50" if day_iso in fred_set else "schedule:bls.gov/empsit",
                }
            )

    if "fomc" in selected_types:
        provenance_list.append(
            Provenance(
                source="derived",
                endpoint="schedule:federalreserve.gov/fomc",
                fetched_at=as_of_iso,
                as_of=FOMC_DECISION_DATES[-1],
                sample=False,
            )
        )
        for day_iso in FOMC_DECISION_DATES:
            utc_dt, et_label = release_timestamp_utc(day_iso, "fomc")
            events.append(
                {
                    "id": f"fomc:{day_iso}",
                    "type": "fomc",
                    "name": _EVENT_LABELS["fomc"],
                    "date": day_iso,
                    "timestamp": format_iso_utc(utc_dt),
                    "releaseTimeEt": et_label,
                    "scheduled": utc_dt > as_of_utc,
                    "source": "schedule:federalreserve.gov/fomc",
                }
            )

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
