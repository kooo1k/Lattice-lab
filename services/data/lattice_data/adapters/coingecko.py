"""CoinGecko market data adapter (DA-02, DA-25, DA-28)."""
from __future__ import annotations

import math
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any, get_args

from lattice_contracts.models import (
    FieldName,
    Freq,
    Instrument,
    InstrumentIds,
    Point,
    Provenance,
    Series,
    SourceHealth,
)

from lattice_data.adapters.base import Adapter
from lattice_data.coingecko_client import (
    CoinGeckoAPIError,
    CoinGeckoClient,
    format_iso_utc,
)

DEFAULT_DAILY_LOOKBACK_DAYS = 730
_HOURLY_RANGE_CHUNK_DAYS = 90

_MAJOR_COIN_SPECS: tuple[tuple[str, str, str, str], ...] = (
    ("btc", "BTC", "Bitcoin", "bitcoin"),
    ("eth", "ETH", "Ether", "ethereum"),
    ("sol", "SOL", "Solana", "solana"),
    ("bnb", "BNB", "BNB", "binancecoin"),
    ("xrp", "XRP", "XRP", "ripple"),
    ("doge", "DOGE", "Dogecoin", "dogecoin"),
    ("ada", "ADA", "Cardano", "cardano"),
    ("avax", "AVAX", "Avalanche", "avalanche-2"),
    ("link", "LINK", "Chainlink", "chainlink"),
    ("sui", "SUI", "Sui", "sui"),
)

MAJOR_COINS: tuple[Instrument, ...] = tuple(
    Instrument(
        id=inst_id,
        symbol=symbol,
        name=name,
        asset_class="crypto",
        calendar="24x7",
        ids=InstrumentIds(coingecko=cg_id),
    )
    for inst_id, symbol, name, cg_id in _MAJOR_COIN_SPECS
)

_COIN_ID_BY_INSTRUMENT: dict[str, str] = {
    inst.id: inst.ids.coingecko for inst in MAJOR_COINS if inst.ids.coingecko is not None
}

_VALID_FREQS: set[str] = set(get_args(Freq))
_SUPPORTED_FIELDS: set[str] = {"price", "volume", "return", "level"}


def _to_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def _parse_iso_utc(value: str) -> datetime:
    if value.endswith("Z"):
        value = value[:-1] + "+00:00"
    return datetime.fromisoformat(value).astimezone(UTC)


def _floor_day(dt: datetime) -> datetime:
    dt_utc = _to_utc(dt)
    return datetime(dt_utc.year, dt_utc.month, dt_utc.day, tzinfo=UTC)


def _ceil_day(dt: datetime) -> datetime:
    dt_utc = _to_utc(dt)
    floored = _floor_day(dt_utc)
    if dt_utc == floored:
        return floored
    return floored + timedelta(days=1)


def _floor_hour(dt: datetime) -> datetime:
    dt_utc = _to_utc(dt)
    return datetime(dt_utc.year, dt_utc.month, dt_utc.day, dt_utc.hour, tzinfo=UTC)


def _ceil_hour(dt: datetime) -> datetime:
    dt_utc = _to_utc(dt)
    floored = _floor_hour(dt_utc)
    if dt_utc == floored:
        return floored
    return floored + timedelta(hours=1)


class CoinGeckoAdapter(Adapter):
    """Adapter serving CoinGecko crypto and RWA series."""

    source = "coingecko"

    def __init__(
        self,
        client: CoinGeckoClient | None = None,
        *,
        now_fn: Callable[[], datetime] | None = None,
    ) -> None:
        self._client = client if client is not None else CoinGeckoClient()
        self._now_fn = now_fn or (lambda: datetime.now(UTC))

    @property
    def client(self) -> CoinGeckoClient:
        return self._client

    def instruments(self) -> list[Instrument]:
        """Return all instruments served by this adapter."""
        return [inst.model_copy(deep=True) for inst in MAJOR_COINS]

    def get_instrument(self, instrument_id: str) -> Instrument:
        """Look up a configured CoinGecko instrument by internal id."""
        for inst in self.instruments():
            if inst.id == instrument_id:
                return inst
        raise KeyError(f"Unknown CoinGecko instrument id: {instrument_id!r}")

    def fetch_coin_2y_daily(
        self,
        instrument: Instrument | str,
        *,
        field: FieldName = "price",
        end: datetime | None = None,
    ) -> Series:
        """Fetch 2 years (730 days) of daily data for a major coin (DA-02)."""
        inst = self.get_instrument(instrument) if isinstance(instrument, str) else instrument
        end_dt = _floor_day(end) if end is not None else _floor_day(self._now_fn())
        start_dt = end_dt - timedelta(days=DEFAULT_DAILY_LOOKBACK_DAYS)
        return self.fetch(inst, field=field, freq="1d", start=start_dt, end=end_dt)

    def fetch(
        self,
        instrument: Instrument,
        field: str,
        freq: str,
        start: datetime,
        end: datetime,
    ) -> Series:
        """Fetch one raw-but-mapped Series with full Provenance."""
        if freq not in _VALID_FREQS:
            raise ValueError(f"Unsupported frequency {freq!r}; expected one of {sorted(_VALID_FREQS)}")
        if field not in _SUPPORTED_FIELDS:
            raise ValueError(
                f"Unsupported CoinGecko field {field!r}; expected one of {sorted(_SUPPORTED_FIELDS)}"
            )

        start_utc = _to_utc(start)
        end_utc = _to_utc(end)
        if start_utc > end_utc:
            raise ValueError(f"start ({start_utc.isoformat()}) must be <= end ({end_utc.isoformat()})")

        if instrument.asset_class == "crypto":
            return self._fetch_coin_series(
                instrument,
                field=field,  # type: ignore[arg-type]
                freq=freq,  # type: ignore[arg-type]
                start=start_utc,
                end=end_utc,
            )

        raise ValueError(f"Unsupported asset_class for CoinGeckoAdapter: {instrument.asset_class!r}")

    def health(self) -> SourceHealth:
        """Report CoinGecko connectivity, freshness, and plan quota usage."""
        feeds = ["prices"]
        if not self._client.has_api_key and self._client.last_success_at is None:
            return SourceHealth(
                source="coingecko",
                status="not_connected",
                last_success=None,
                freshness_seconds=None,
                usage_pct=None,
                feeds=feeds,
            )

        usage_pct: float | None = None
        status = "live"
        try:
            usage = self._client.key_usage()
            credit = usage.get("monthly_call_credit")
            used = usage.get("current_total_monthly_calls")
            if isinstance(credit, (int, float)) and credit > 0 and isinstance(used, (int, float)):
                usage_pct = round(100.0 * float(used) / float(credit), 2)
        except CoinGeckoAPIError:
            status = "degraded" if self._client.last_success_at is not None else "down"

        last_success = self._client.last_success_at
        freshness: float | None = None
        if last_success is not None:
            now_utc = _to_utc(self._now_fn())
            freshness = round(max(0.0, (now_utc - _parse_iso_utc(last_success)).total_seconds()), 3)

        return SourceHealth(
            source="coingecko",
            status=status,  # type: ignore[arg-type]
            last_success=last_success,
            freshness_seconds=freshness,
            usage_pct=usage_pct,
            feeds=feeds,
        )

    def calls(self) -> list[dict[str, Any]]:
        """Endpoints called since start, for the API calls panel."""
        return self._client.calls()

    def _resolve_coin_id(self, instrument: Instrument) -> str:
        if instrument.ids.coingecko:
            return instrument.ids.coingecko
        mapped = _COIN_ID_BY_INSTRUMENT.get(instrument.id)
        if mapped:
            return mapped
        raise ValueError(f"Missing CoinGecko coin id for instrument {instrument.id!r}")

    def _fetch_coin_series(
        self,
        instrument: Instrument,
        *,
        field: FieldName,
        freq: Freq,
        start: datetime,
        end: datetime,
    ) -> Series:
        coin_id = self._resolve_coin_id(instrument)
        path = f"/coins/{coin_id}/market_chart/range"
        template = "/coins/{id}/market_chart/range"
        payload_key = "total_volumes" if field == "volume" else "prices"

        raw_pairs: list[list[float]] = []
        fetched_at = format_iso_utc(self._now_fn())

        if freq in ("1d", "1w"):
            pad = timedelta(days=7 if freq == "1w" else 1) if field == "return" else timedelta(0)
            q_start = _floor_day(start) - pad
            q_end = _ceil_day(end)
            if q_end <= q_start:
                q_end = q_start + timedelta(days=1)
            resp = self._client.get_with_meta(
                path,
                params={
                    "vs_currency": "usd",
                    "from": int(q_start.timestamp()),
                    "to": int(q_end.timestamp()),
                    "interval": "daily",
                },
                endpoint_template=template,
            )
            fetched_at = resp.fetched_at
            if isinstance(resp.data, dict):
                raw_pairs = resp.data.get(payload_key, []) or []
        else:
            pad = timedelta(hours=1) if field == "return" else timedelta(0)
            q_start = _floor_hour(start) - pad
            q_end = _ceil_hour(end)
            if q_end <= q_start:
                q_end = q_start + timedelta(hours=1)
            cursor = q_start
            chunk = timedelta(days=_HOURLY_RANGE_CHUNK_DAYS)
            while cursor < q_end:
                window_end = min(q_end, cursor + chunk)
                resp = self._client.get_with_meta(
                    path,
                    params={
                        "vs_currency": "usd",
                        "from": int(cursor.timestamp()),
                        "to": int(window_end.timestamp()),
                        "interval": "hourly",
                    },
                    endpoint_template=template,
                )
                fetched_at = resp.fetched_at
                if isinstance(resp.data, dict):
                    raw_pairs.extend(resp.data.get(payload_key, []) or [])
                cursor = window_end

        points = self._transform_raw_points(
            raw_pairs,
            field=field,
            freq=freq,
            start=start,
            end=end,
        )
        as_of = points[-1][0] if points else fetched_at
        return Series(
            instrument_id=instrument.id,
            field=field,
            freq=freq,
            points=points,
            provenance=Provenance(
                source="coingecko",
                endpoint=template,
                fetched_at=fetched_at,
                as_of=as_of,
                cleaning=[],
                sample=False,
            ),
        )

    @staticmethod
    def _transform_raw_points(
        raw_pairs: list[Any],
        *,
        field: FieldName,
        freq: Freq,
        start: datetime,
        end: datetime,
    ) -> list[Point]:
        by_ts: dict[datetime, float] = {}
        for item in raw_pairs:
            if not isinstance(item, (list, tuple)) or len(item) < 2:
                continue
            ts_ms, raw_val = item[0], item[1]
            if ts_ms is None or raw_val is None:
                continue
            try:
                dt = datetime.fromtimestamp(float(ts_ms) / 1000.0, tz=UTC)
                val = float(raw_val)
            except (TypeError, ValueError, OSError):
                continue
            if not math.isfinite(val):
                continue
            by_ts[dt] = val

        ordered = sorted(by_ts.items(), key=lambda pair: pair[0])

        if freq == "1w":
            weekly: dict[tuple[int, int], tuple[datetime, float]] = {}
            for dt, val in ordered:
                iso_cal = dt.isocalendar()
                weekly[(iso_cal.year, iso_cal.week)] = (dt, val)
            ordered = sorted(weekly.values(), key=lambda pair: pair[0])

        if field == "return":
            returns: list[tuple[datetime, float]] = []
            for idx in range(1, len(ordered)):
                prev_val = ordered[idx - 1][1]
                curr_dt, curr_val = ordered[idx]
                if prev_val > 0.0:
                    returns.append((curr_dt, (curr_val / prev_val) - 1.0))
            ordered = returns

        return [
            (format_iso_utc(dt), val)
            for dt, val in ordered
            if start <= dt <= end
        ]
