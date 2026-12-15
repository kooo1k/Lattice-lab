"""FRED macro, rates, FX, and Fed H.4.1 bank reserves adapter (DA-05, DA-06).

Fetches vintage-aware observations from FRED (/fred/series/observations with
realtime_start .. 9999-12-31). For each observation date, it keeps the earliest
valid vintage returned and combines its date with the configured release time.
"""
from __future__ import annotations

import math
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from typing import Any, Literal
from zoneinfo import ZoneInfo

from lattice_contracts.models import (
    AssetClass,
    Instrument,
    InstrumentIds,
    Point,
    Provenance,
    Series,
    SourceHealth,
)

from lattice_data.adapters.base import Adapter
from lattice_data.coingecko_client import format_iso_utc
from lattice_data.fred_client import FredAPIError, FredClient

NY_TZ = ZoneInfo("America/New_York")
_DEFAULT_VINTAGE_FLOOR = date(2024, 10, 1)


@dataclass(frozen=True)
class _FredSeriesMeta:
    instrument: Instrument
    fred_id: str
    release_clock_et: time
    timestamp_axis: Literal["observation", "release"]
    differenced_returns: bool


@dataclass(frozen=True)
class FredObservation:
    """Single FRED point-in-time observation paired with its release timestamp."""

    fred_id: str
    observation_date: str
    release_date: str
    observation_at: str
    release_at: str
    value: float


_FRED_SPECS: tuple[
    tuple[str, str, str, AssetClass, str, time, Literal["observation", "release"], bool],
    ...,
] = (
    # Daily Treasury real & nominal yields (H.15; traded on observation_date, published 16:15 ET)
    ("us10y_real", "US10Y_real", "10-year TIPS yield", "rate", "DFII10", time(16, 15), "observation", True),
    ("us10y", "US10Y", "10-year Treasury yield", "rate", "DGS10", time(16, 15), "observation", True),
    ("us2y", "US2Y", "2-year Treasury yield", "rate", "DGS2", time(16, 15), "observation", True),
    # Broad trade-weighted US dollar index (H.10; daily FX observation, published 16:15 ET)
    ("usd_broad", "USD_broad", "Nominal Broad U.S. Dollar Index", "fx", "DTWEXBGS", time(16, 15), "observation", False),
    # Monthly macro releases (BEA / BLS; known to market only at 08:30 ET on release_date)
    ("pce", "PCE", "PCE Price Index", "rate", "PCEPI", time(8, 30), "release", False),
    ("payrolls", "Payrolls", "Total Nonfarm Payrolls", "liquidity", "PAYEMS", time(8, 30), "release", False),
    # Weekly Fed H.4.1 bank reserves (DA-06; known to market at 16:30 ET Thursday release_date)
    ("reserves", "Reserves", "Bank reserves at the Fed", "liquidity", "WRESBAL", time(16, 30), "release", False),
)

_META_BY_ID: dict[str, _FredSeriesMeta] = {
    inst_id: _FredSeriesMeta(
        instrument=Instrument(
            id=inst_id,
            symbol=symbol,
            name=name,
            asset_class=asset_class,
            calendar="release",
            ids=InstrumentIds(fred=fred_id),
        ),
        fred_id=fred_id,
        release_clock_et=rel_time,
        timestamp_axis=axis,
        differenced_returns=diff_ret,
    )
    for inst_id, symbol, name, asset_class, fred_id, rel_time, axis, diff_ret in _FRED_SPECS
}

_META_BY_FRED_ID: dict[str, _FredSeriesMeta] = {
    meta.fred_id: meta for meta in _META_BY_ID.values()
}

FRED_INSTRUMENTS: tuple[Instrument, ...] = tuple(
    meta.instrument for meta in _META_BY_ID.values()
)

_SUPPORTED_FIELDS: set[str] = {"yield", "level", "price", "return"}
_SUPPORTED_FREQS: set[str] = {"1d", "1w"}


def _to_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def _parse_iso_utc(ts: str) -> datetime:
    if ts.endswith("Z"):
        ts = ts[:-1] + "+00:00"
    return datetime.fromisoformat(ts).astimezone(UTC)


class FredAdapter(Adapter):
    """Adapter serving FRED rates, dollar index, macro releases, and Fed reserves."""

    source = "fred"

    def __init__(
        self,
        client: FredClient | None = None,
        *,
        now_fn: Callable[[], datetime] | None = None,
    ) -> None:
        self._client = client if client is not None else FredClient()
        self._now_fn = now_fn or (lambda: datetime.now(UTC))

    @property
    def client(self) -> FredClient:
        return self._client

    def instruments(self) -> list[Instrument]:
        return [inst.model_copy(deep=True) for inst in FRED_INSTRUMENTS]

    def get_instrument(self, instrument_id: str) -> Instrument:
        meta = _META_BY_ID.get(instrument_id)
        if meta is None:
            raise KeyError(f"Unknown FRED instrument id: {instrument_id!r}")
        return meta.instrument.model_copy(deep=True)

    def fetch_observations(
        self,
        instrument: Instrument | str,
        start: datetime,
        end: datetime,
    ) -> list[FredObservation]:
        """Return point-in-time initial-release observations with release timestamps."""
        inst = self.get_instrument(instrument) if isinstance(instrument, str) else instrument
        meta = self._resolve_meta(inst)
        start_utc = _to_utc(start)
        end_utc = _to_utc(end)
        if start_utc > end_utc:
            raise ValueError(f"start ({start_utc.isoformat()}) must be <= end ({end_utc.isoformat()})")

        obs_list, _ = self._load_all_observations(meta, start_utc)
        out: list[FredObservation] = []
        for obs in obs_list:
            axis_ts = _parse_iso_utc(
                obs.release_at if meta.timestamp_axis == "release" else obs.observation_at
            )
            if start_utc <= axis_ts <= end_utc:
                out.append(obs)
        return out

    def fetch(
        self,
        instrument: Instrument,
        field: str,
        freq: str,
        start: datetime,
        end: datetime,
    ) -> Series:
        """Fetch one FRED Series with release-aware timestamps and Provenance."""
        if freq not in _SUPPORTED_FREQS:
            raise ValueError(f"Unsupported FRED frequency {freq!r}; expected one of {sorted(_SUPPORTED_FREQS)}")
        if field not in _SUPPORTED_FIELDS:
            raise ValueError(
                f"Unsupported FRED field {field!r}; expected one of {sorted(_SUPPORTED_FIELDS)}"
            )

        start_utc = _to_utc(start)
        end_utc = _to_utc(end)
        if start_utc > end_utc:
            raise ValueError(f"start ({start_utc.isoformat()}) must be <= end ({end_utc.isoformat()})")

        meta = self._resolve_meta(instrument)
        all_obs, fetched_at = self._load_all_observations(meta, start_utc)

        paired: list[tuple[datetime, float, str]] = []
        for obs in all_obs:
            axis_iso = obs.release_at if meta.timestamp_axis == "release" else obs.observation_at
            paired.append((_parse_iso_utc(axis_iso), obs.value, obs.release_at))

        # Deduplicate timestamps (keeping latest observation date) and sort ascending
        by_dt: dict[datetime, tuple[float, str]] = {}
        for dt, val, rel_at in paired:
            by_dt[dt] = (val, rel_at)
        ordered = [(dt, val, rel_at) for dt, (val, rel_at) in sorted(by_dt.items(), key=lambda x: x[0])]

        if freq == "1w":
            weekly: dict[tuple[int, int], tuple[datetime, float, str]] = {}
            for dt, val, rel_at in ordered:
                iso_cal = dt.isocalendar()
                weekly[(iso_cal.year, iso_cal.week)] = (dt, val, rel_at)
            ordered = sorted(weekly.values(), key=lambda item: item[0])

        if field == "return":
            transformed: list[tuple[datetime, float, str]] = []
            for idx in range(1, len(ordered)):
                prev_val = ordered[idx - 1][1]
                curr_dt, curr_val, curr_rel = ordered[idx]
                if meta.differenced_returns:
                    transformed.append((curr_dt, curr_val - prev_val, curr_rel))
                elif prev_val > 0.0:
                    transformed.append((curr_dt, (curr_val / prev_val) - 1.0, curr_rel))
            ordered = transformed

        sliced = [
            (format_iso_utc(dt), val, rel_at)
            for dt, val, rel_at in ordered
            if start_utc <= dt <= end_utc
        ]
        points: list[Point] = [(ts, val) for ts, val, _ in sliced]
        as_of = max((rel_at for _, _, rel_at in sliced), default=fetched_at)

        return Series(
            instrument_id=instrument.id,
            field=field,  # type: ignore[arg-type]
            freq=freq,  # type: ignore[arg-type]
            points=points,
            provenance=Provenance(
                source="fred",
                endpoint="/fred/series/observations",
                fetched_at=fetched_at,
                as_of=as_of,
                cleaning=[],
                sample=False,
            ),
        )

    def health(self) -> SourceHealth:
        feeds = [meta.fred_id for meta in _META_BY_ID.values()]
        if not self._client.has_api_key and self._client.last_success_at is None:
            return SourceHealth(
                source="fred",
                status="not_connected",
                last_success=None,
                freshness_seconds=None,
                usage_pct=None,
                feeds=feeds,
            )

        status: Literal["live", "degraded", "down"] = "live"
        if self._client.last_success_at is None:
            try:
                self._client.get_with_meta(
                    "/series/observations",
                    params={"series_id": "DFII10", "limit": 1, "sort_order": "desc"},
                    endpoint_template="/fred/series/observations",
                )
            except FredAPIError:
                status = "down"

        last_success = self._client.last_success_at
        freshness: float | None = None
        if last_success is not None:
            now_utc = _to_utc(self._now_fn())
            freshness = round(max(0.0, (now_utc - _parse_iso_utc(last_success)).total_seconds()), 3)

        return SourceHealth(
            source="fred",
            status=status,
            last_success=last_success,
            freshness_seconds=freshness,
            usage_pct=None,
            feeds=feeds,
        )

    def calls(self) -> list[dict[str, Any]]:
        return self._client.calls()

    def _resolve_meta(self, instrument: Instrument) -> _FredSeriesMeta:
        if instrument.id in _META_BY_ID:
            return _META_BY_ID[instrument.id]
        if instrument.ids.fred and instrument.ids.fred in _META_BY_FRED_ID:
            return _META_BY_FRED_ID[instrument.ids.fred]
        if instrument.ids.fred:
            axis: Literal["observation", "release"] = (
                "observation" if instrument.asset_class in ("rate", "fx") else "release"
            )
            return _FredSeriesMeta(
                instrument=instrument,
                fred_id=instrument.ids.fred,
                release_clock_et=time(16, 15) if axis == "observation" else time(16, 30),
                timestamp_axis=axis,
                differenced_returns=(instrument.asset_class == "rate"),
            )
        raise ValueError(f"Missing FRED series id for instrument {instrument.id!r}")

    def _load_all_observations(
        self,
        meta: _FredSeriesMeta,
        start_utc: datetime,
    ) -> tuple[list[FredObservation], str]:
        padded_date = (start_utc - timedelta(days=75)).date()
        query_floor = min(_DEFAULT_VINTAGE_FLOOR, padded_date).isoformat()

        resp = self._client.get_with_meta(
            "/series/observations",
            params={
                "series_id": meta.fred_id,
                "observation_start": query_floor,
                "realtime_start": query_floor,
                "realtime_end": "9999-12-31",
            },
            endpoint_template="/fred/series/observations",
        )

        raw_obs = resp.data.get("observations", []) if isinstance(resp.data, dict) else []
        # For each observation date, retain the earliest realtime_start (initial public release)
        earliest_by_date: dict[str, tuple[str, float]] = {}
        for row in raw_obs:
            if not isinstance(row, dict):
                continue
            obs_date_str = str(row.get("date", "")).strip()
            rel_date_str = str(row.get("realtime_start", "")).strip()
            raw_val = str(row.get("value", "")).strip()
            if not obs_date_str or not rel_date_str or not raw_val or raw_val == ".":
                continue
            try:
                val = float(raw_val)
            except ValueError:
                continue
            if not math.isfinite(val):
                continue
            prev = earliest_by_date.get(obs_date_str)
            if prev is None or rel_date_str < prev[0]:
                earliest_by_date[obs_date_str] = (rel_date_str, val)

        out: list[FredObservation] = []
        for obs_date_str in sorted(earliest_by_date):
            rel_date_str, val = earliest_by_date[obs_date_str]
            obs_d = date.fromisoformat(obs_date_str)
            rel_d = date.fromisoformat(rel_date_str)
            obs_at = format_iso_utc(datetime(obs_d.year, obs_d.month, obs_d.day, tzinfo=UTC))
            rel_at = format_iso_utc(
                datetime.combine(rel_d, meta.release_clock_et, tzinfo=NY_TZ).astimezone(UTC)
            )
            out.append(
                FredObservation(
                    fred_id=meta.fred_id,
                    observation_date=obs_date_str,
                    release_date=rel_date_str,
                    observation_at=obs_at,
                    release_at=rel_at,
                    value=val,
                )
            )
        return out, resp.fetched_at
