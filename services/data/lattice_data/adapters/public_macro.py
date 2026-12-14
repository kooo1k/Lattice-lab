"""Keyless New York Fed and Treasury series on their publication timestamps."""
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from functools import lru_cache
import json
from math import isfinite
from pathlib import Path
from threading import Lock
from time import monotonic
from typing import Any, Literal
from zoneinfo import ZoneInfo

import httpx
import pandas as pd
from pandas.tseries.holiday import GoodFriday, USFederalHolidayCalendar
from pandas.tseries.offsets import CustomBusinessDay
from lattice_contracts.models import CleaningStep, Instrument, Provenance, Series, SourceHealth

from lattice_data.adapters.base import Adapter
from lattice_data.coingecko_client import format_iso_utc

SOFR = "/api/rates/secured/sofr/search.json"
REPO = "/api/rp/results/search.json"
TGA = "/services/api/fiscal_service/v1/accounting/dts/operating_cash_balance"
TGA_ACCOUNT = "Treasury General Account (TGA) Closing Balance"
NY_TZ = ZoneInfo("America/New_York")
BASE_URL = {"nyfed": "https://markets.newyorkfed.org", "treasury": "https://api.fiscaldata.treasury.gov"}
FIXTURES = Path(__file__).resolve().parents[2] / "fixtures"

_INSTRUMENTS = {
    "sofr": Instrument(id="sofr", symbol="SOFR", name="Secured Overnight Financing Rate", asset_class="rate", calendar="release"),
    "reverse_repo": Instrument(id="reverse_repo", symbol="ON RRP", name="Overnight reverse repo usage (USD billions)",
                               asset_class="liquidity", calendar="release"),
    "standing_repo": Instrument(id="standing_repo", symbol="SRF", name="Standing repo usage (USD billions)",
                                asset_class="liquidity", calendar="release"),
    "treasury_cash": Instrument(id="treasury_cash", symbol="TGA", name="Treasury General Account (USD billions)",
                                 asset_class="liquidity", calendar="release"),
}
PUBLIC_MACRO_FIELDS = {"sofr": "yield", "reverse_repo": "level", "standing_repo": "level", "treasury_cash": "level"}
_TIMING = {
    "sofr": "Next published reference-rate day at 08:00 ET, or 14:30 ET for a flagged revision.",
    "reverse_repo": "Daily accepted overnight reverse repo, available at the last result update in New York time.",
    "standing_repo": "Daily accepted standing overnight repo across operations, available after the final result update.",
    "treasury_cash": "Closing balance, available by 16:00 ET the next business day. The API is not a vintage archive.",
}


class PublicMacroError(RuntimeError):
    def __init__(self, message: str, status_code: int | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code


@dataclass(frozen=True)
class Receipt:
    data: dict
    fetched_at: str
    from_cache: bool = False


class PublicMacroClient:
    def __init__(self, source: Literal["nyfed", "treasury"], *, transport: httpx.BaseTransport | None = None,
                 now_fn: Callable[[], datetime] | None = None) -> None:
        self.source = source
        self.now_fn = now_fn or (lambda: datetime.now(UTC))
        self.http = httpx.Client(base_url=BASE_URL[source], transport=transport, timeout=20., follow_redirects=True)
        self.last_success_at: str | None = None
        self._lock = Lock()
        self._cache: dict[tuple, tuple[float, Receipt]] = {}

    def get_with_meta(self, path: str, *, params: dict[str, Any], endpoint_template: str) -> Receipt:
        key = path, tuple(sorted(params.items()))
        with self._lock:
            cached = self._cache.get(key)
        if cached is not None and monotonic() - cached[0] < 300:
            return Receipt(cached[1].data, cached[1].fetched_at, True)
        try:
            response = self.http.get(path, params=params)
            response.raise_for_status()
            data = response.json()
        except httpx.HTTPStatusError as exc:
            raise PublicMacroError(f"{self.source} returned HTTP {exc.response.status_code}", exc.response.status_code) from exc
        except (httpx.RequestError, ValueError) as exc:
            raise PublicMacroError(f"{self.source} response unavailable") from exc
        if not isinstance(data, dict):
            raise PublicMacroError(f"{self.source} returned an invalid response")
        receipt = Receipt(data, response.headers.get("X-Lattice-Recorded-At") or format_iso_utc(self.now_fn()))
        with self._lock:
            if len(self._cache) >= 32:
                self._cache.pop(next(iter(self._cache)))
            self._cache[key] = monotonic(), receipt
            self.last_success_at = receipt.fetched_at
        return receipt


@lru_cache(maxsize=3)
def _recording(filename: str) -> dict:
    return json.loads((FIXTURES / filename).read_text(encoding="utf-8"))


def make_recorded_public_macro_transport() -> httpx.MockTransport:
    paths = {SOFR: "nyfed/sofr.json", REPO: "nyfed/repo.json", TGA: "treasury/tga.json"}

    def handle(request: httpx.Request) -> httpx.Response:
        path = paths.get(request.url.path)
        if path is None or not (FIXTURES / path).is_file():
            return httpx.Response(404, json={"error": "Public macro endpoint was not recorded"})
        recording = _recording(path)
        return httpx.Response(200, json=recording["response"], headers={"X-Lattice-Recorded-At": recording["recordedAt"]})

    return httpx.MockTransport(handle)


_FED_DAYS = CustomBusinessDay(calendar=USFederalHolidayCalendar())


class TreasuryMarketHolidays(USFederalHolidayCalendar):
    rules = [*USFederalHolidayCalendar.rules, GoodFriday]


_SOFR_DAYS = CustomBusinessDay(calendar=TreasuryMarketHolidays())


def _released(day: date, clock: time) -> datetime:
    return datetime.combine(day, clock, NY_TZ).astimezone(UTC)


def _number(value: object) -> float | None:
    try:
        result = float(value)
    except (ValueError, TypeError):
        return None
    return result if isfinite(result) else None


def reference_observations(raw: list[dict], source: str) -> list[tuple[datetime, float]]:
    """Use the next dated row when available, and the business calendar for the final row."""
    sofr = source == "sofr"
    date_key = "effectiveDate" if sofr else "record_date"
    dates = {date.fromisoformat(row[date_key]): row for row in raw
             if date_key in row and (sofr or row.get("account_type") == TGA_ACCOUNT)}
    ordered = sorted(dates)
    days = _SOFR_DAYS if sofr else _FED_DAYS
    points = []
    for offset, day in enumerate(ordered):
        row = dates[day]
        if sofr:
            value = _number(row.get("percentRate"))
            clock = time(14, 30) if row.get("revisionIndicator") else time(8)
        else:
            value = _number(row.get("close_today_bal"))
            if value is None:
                # Table I sometimes stores this closing row's value in open_today_bal.
                value = _number(row.get("open_today_bal"))
            clock = time(16)
        if value is None:
            continue
        scheduled = (pd.Timestamp(day) + days).date()
        next_day = ordered[offset + 1] if offset + 1 < len(ordered) else scheduled
        points.append((_released(next_day, clock), value if sofr else value / 1000))
    return points


def repo_observations(raw: list[dict], *, reverse: bool) -> list[tuple[datetime, float]]:
    """Sum accepted regular overnight operations; use the latest update for the daily total."""
    wanted = "Reverse Repo" if reverse else "Repo"
    daily: dict[date, tuple[datetime, float]] = {}
    seen: set[str] = set()
    for row in sorted(raw, key=lambda item: item.get("lastUpdated") or "", reverse=True):
        note = (row.get("note") or "").casefold().replace("-", " ")
        if (row.get("operationType") != wanted or row.get("term") != "Overnight"
                or row.get("auctionStatus") != "Results" or "small value" in note):
            continue
        identifier, value = row.get("operationId"), _number(row.get("totalAmtAccepted"))
        if identifier in seen or value is None or value < 0:
            continue
        day = date.fromisoformat(row["operationDate"])
        updated = datetime.fromisoformat(row["lastUpdated"])
        if updated.tzinfo is None:
            updated = updated.replace(tzinfo=NY_TZ)
        close = _released(day, time.fromisoformat(row["closeTime"]))
        ts = max(updated.astimezone(UTC), close)
        previous_ts, total = daily.get(day, (ts, 0.))
        daily[day] = max(ts, previous_ts), total + value / 1e9
        seen.add(identifier)
    return sorted(daily.values())


class PublicMacroAdapter(Adapter):
    def __init__(self, client: PublicMacroClient, *, sample: bool = False) -> None:
        self.client = client
        self.source = client.source
        self.sample = sample

    def instruments(self) -> list[Instrument]:
        keys = ("sofr", "reverse_repo", "standing_repo") if self.source == "nyfed" else ("treasury_cash",)
        return [_INSTRUMENTS[key] for key in keys]

    def fetch(self, instrument: Instrument, field: str, freq: str, start: datetime, end: datetime) -> Series:
        key = instrument.id
        canonical_field = PUBLIC_MACRO_FIELDS[key]
        if freq not in {"1d", "1w"} or field not in {canonical_field, "price", "return", "level"}:
            raise ValueError("This macro series supports daily or weekly levels and changes")
        end = min(end, self.client.now_fn())
        start_date = (start - timedelta(days=14)).date().isoformat()
        stop_date = end.date().isoformat()
        if self.source == "treasury":
            path = TGA
            params = {"filter": f"record_date:gte:{start_date},record_date:lte:{stop_date},account_type:eq:{TGA_ACCOUNT}",
                      "sort": "record_date", "page[size]": 10000}
        else:
            path = SOFR if key == "sofr" else REPO
            params = {"startDate": start_date, "endDate": stop_date}
        receipt = self.client.get_with_meta(path, params=params, endpoint_template=path)
        if path == SOFR:
            rows = reference_observations(receipt.data.get("refRates", []), "sofr")
        elif path == TGA:
            rows = reference_observations(receipt.data.get("data", []), "treasury_cash")
        else:
            rows = repo_observations(receipt.data.get("repo", {}).get("operations", []), reverse=key == "reverse_repo")
        if freq == "1w":
            weekly = {}
            for stamp, value in sorted(rows):
                if stamp <= end:
                    weekly[stamp.astimezone(NY_TZ).date().isocalendar()[:2]] = (stamp, value)
            rows = list(weekly.values())
        if field == "return":
            rows = [(stamp, (value - previous) * 100 if canonical_field == "yield" else 100 * (value / previous - 1))
                    for (_, previous), (stamp, value) in zip(rows[:-1], rows[1:], strict=True)
                    if canonical_field == "yield" or previous != 0]
        points = [(format_iso_utc(stamp), value) for stamp, value in rows if start <= stamp <= end]
        return Series(instrument_id=key, field=field, freq=freq, points=sorted(points),
                      provenance=Provenance(source=self.source, endpoint=path, fetched_at=receipt.fetched_at,
                                            as_of=points[-1][0] if points else receipt.fetched_at, sample=self.sample,
                                            cleaning=[CleaningStep(kind="calendar_align", count=len(points),
                                                                   detail=_TIMING[key])]))

    def health(self) -> SourceHealth:
        return SourceHealth(source=self.source, status="live" if self.client.last_success_at else "not_connected",
                            last_success=self.client.last_success_at, freshness_seconds=None, usage_pct=None,
                            feeds=[instrument.name for instrument in self.instruments()])
