"""Data provider wiring for the FastAPI server (fixture mode vs live adapters)."""
from __future__ import annotations

import os
import threading
import time
from collections import OrderedDict
from concurrent.futures import Future, ThreadPoolExecutor
from contextvars import copy_context
from datetime import UTC, datetime, timedelta
from functools import lru_cache
from pathlib import Path
from typing import get_args

from lattice_contracts.models import FieldName, Freq, Instrument, Portfolio, Series, StudyResult
from lattice_data.adapters.base import Adapter
from lattice_data.adapters.coingecko import XSTOCKS_LAUNCH_START, CoinGeckoAdapter
from lattice_data.adapters.fred import FredAdapter
from lattice_data.cleaning import CleaningConfig, clean_series
from lattice_data.coingecko_client import CoinGeckoAPIError, format_iso_utc, load_dotenv
from lattice_data.event_calendar import VALID_EVENT_TYPES, build_event_calendar
from lattice_data.adapters.public_macro import PublicMacroAdapter, PublicMacroClient, PublicMacroError, make_recorded_public_macro_transport
from lattice_data.fred_client import FredAPIError
from lattice_data.monday_open import extract_monday_open_windows
from lattice_data.onchain import build_onchain_screen_study
from lattice_data.recorded_fixtures import (
    RECORDED_AS_OF,
    make_recorded_coingecko_adapter,
    make_recorded_fred_adapter,
    make_recorded_solana_transport,
)
from lattice_data.solana_fees import DEFAULT_XSTOCK_POOLS, PoolFeeQuote, SolanaRpcClient, fetch_pool_fee
from lattice_data.storage import SeriesStore
from lattice_data.wallets import is_valid_solana_address
from app.security import validate_date_range_bounds
from app.source_calls import SourceCalls

_VALID_FIELDS: set[str] = set(get_args(FieldName))
_VALID_FREQS: set[str] = set(get_args(Freq))
PROJECT_ROOT = Path(__file__).resolve().parents[3]


class ApiError(Exception):
    """Contract-compliant API error ({ error: { code, message } })."""

    def __init__(self, status_code: int, code: str, message: str) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message


def is_fixture_mode() -> bool:
    """Return True when LATTICE_FIXTURES=1 (default)."""
    return not is_snapshot_mode() and os.getenv("LATTICE_FIXTURES", "1") == "1"


def is_snapshot_mode() -> bool:
    return os.getenv("LATTICE_SNAPSHOT") == "1"


def parse_query_timestamp(raw: str | None, *, is_end: bool) -> datetime | None:
    """Parse an optional ISO-8601 or YYYY-MM-DD query timestamp into UTC."""
    if raw is None or not raw.strip():
        return None
    text = raw.strip()
    if len(text) == 10 and text[4] == "-" and text[7] == "-":
        try:
            d = datetime.strptime(text, "%Y-%m-%d").replace(tzinfo=UTC)
        except ValueError as exc:
            raise ApiError(400, "invalid_range", f"Invalid date {raw!r}") from exc
        if is_end:
            return d.replace(hour=23, minute=59, second=59)
        return d

    iso_text = text[:-1] + "+00:00" if text.endswith("Z") else text
    try:
        parsed = datetime.fromisoformat(iso_text)
    except ValueError as exc:
        raise ApiError(400, "invalid_range", f"Invalid ISO timestamp {raw!r}") from exc
    if parsed.tzinfo is None:
        return parsed.replace(tzinfo=UTC)
    return parsed.astimezone(UTC)


class DataProvider:
    """Resolves instruments, reads/writes DuckDB+Parquet storage, and fetches via adapters."""

    def __init__(
        self,
        adapters: list[Adapter],
        *,
        fixture_mode: bool,
        store: SeriesStore | None = None,
        snapshot_at: datetime | None = None,
        solana_rpc: SolanaRpcClient | None = None,
        snapshot_endpoint_counts: dict[tuple[str, str], int] | None = None,
        snapshot_count_basis: str | None = None,
    ) -> None:
        self._adapters = list(adapters)
        self._fixture_mode = fixture_mode
        self._store = store
        self.snapshot_at = snapshot_at
        self.snapshot_endpoint_counts = snapshot_endpoint_counts or {}
        self.snapshot_count_basis = snapshot_count_basis
        self._solana_rpc = solana_rpc
        self.source_calls = SourceCalls(snapshot_at=snapshot_at)
        if solana_rpc is not None:
            self.source_calls.bind_solana(solana_rpc)
        self._series_cache_lock = threading.Lock()
        self._series_cache_ttl_seconds = 300.0
        self._wallet_lock = threading.Lock()
        self._live_wallet_provider: DataProvider | None = None
        self._wallet_cache: OrderedDict[str, tuple[float, Portfolio]] = OrderedDict()
        self._wallet_pending: dict[str, Future[Portfolio]] = {}
        self._series_cache: dict[
            tuple[str, str, str, bool],
            tuple[float, datetime, datetime, Series],
        ] = {}
        self._pool_fee_cache: dict[str, tuple[float, PoolFeeQuote]] = {}
        self._derivatives_cache: dict[int | None, tuple[float, dict[str, object]]] = {}
        self._weekend_assets_cache: tuple[float, dict[str, object]] | None = None
        self._instrument_map: dict[str, tuple[Instrument, Adapter]] = {}
        for adapter in self._adapters:
            if isinstance(adapter, (CoinGeckoAdapter, FredAdapter)):
                source = "coingecko" if isinstance(adapter, CoinGeckoAdapter) else "fred"
                self.source_calls.bind(adapter.client, source)
            elif isinstance(adapter, PublicMacroAdapter):
                self.source_calls.bind(adapter.client, adapter.source)
            for inst in adapter.instruments():
                if inst.id not in self._instrument_map:
                    self._instrument_map[inst.id] = (inst, adapter)

    @property
    def fixture_mode(self) -> bool:
        return self._fixture_mode

    def as_of(self) -> datetime:
        return self.snapshot_at or (RECORDED_AS_OF if self.fixture_mode else datetime.now(UTC))

    def snapshot_tags(self) -> dict[str, str]:
        if self.snapshot_at is None:
            return {}
        return {"dataMode": "snapshot", "snapshotAt": self.snapshot_at.isoformat()}

    def snapshot_range(self, start: datetime, end: datetime) -> tuple[datetime, datetime]:
        if self.snapshot_at is None or end <= self.snapshot_at or start > end:
            return start, end
        if start >= self.snapshot_at:
            start = self.snapshot_at - (end - start)
        return start, self.snapshot_at

    @property
    def adapters(self) -> list[Adapter]:
        return list(self._adapters)

    @property
    def store(self) -> SeriesStore | None:
        return self._store

    def instruments(self) -> list[Instrument]:
        return [pair[0].model_copy(deep=True) for pair in self._instrument_map.values()]

    def resolve_instrument(self, instrument_id: str) -> tuple[Instrument, Adapter]:
        found = self._instrument_map.get(instrument_id)
        if found is None:
            raise ApiError(
                404,
                "unknown_instrument",
                f"Unknown instrument id: {instrument_id}",
            )
        return found

    def _get_cached_series(
        self,
        instrument_id: str,
        field: FieldName,
        freq: Freq,
        start: datetime,
        end: datetime,
        fill_gaps: bool,
    ) -> Series | None:
        key = (instrument_id, field, freq, fill_gaps)
        now_mono = time.monotonic()
        with self._series_cache_lock:
            entry = self._series_cache.get(key)
        if entry is None:
            return None
        stored_at, cov_start, cov_end, cached = entry
        if (now_mono - stored_at) > self._series_cache_ttl_seconds:
            return None
        covers_end = cov_end >= end or (freq == "1d" and cov_end.date() >= end.date())
        if not (cov_start <= start and covers_end):
            return None
        sliced_points = [
            pt
            for pt in cached.points
            if start <= datetime.fromisoformat(pt[0].replace("Z", "+00:00")).astimezone(UTC) <= end
        ]
        if not sliced_points:
            return None
        copied = cached.model_copy(deep=True)
        copied.points = sliced_points
        return copied

    def _put_cached_series(
        self,
        series: Series,
        *,
        start: datetime,
        end: datetime,
        fill_gaps: bool,
        force_replace: bool = False,
    ) -> None:
        if not series.points:
            return
        key = (series.instrument_id, series.field, series.freq, fill_gaps)
        now_mono = time.monotonic()
        with self._series_cache_lock:
            if not force_replace:
                existing = self._series_cache.get(key)
                if existing is not None and (now_mono - existing[0]) <= self._series_cache_ttl_seconds:
                    _, prev_start, prev_end, prev_series = existing
                    if prev_start <= start and prev_end >= end and len(prev_series.points) >= len(series.points):
                        return
            self._series_cache[key] = (now_mono, start, end, series.model_copy(deep=True))

    def load_or_fetch_series(
        self,
        instrument_id: str,
        *,
        field: FieldName,
        freq: Freq,
        start: datetime,
        end: datetime,
        fill_gaps: bool = True,
        observed_only: bool = False,
        force_refresh: bool = False,
    ) -> Series:
        """Load cleaned storage or fetch exact adapter observations for a point-in-time study."""
        inst, adapter = self.resolve_instrument(instrument_id)
        published = isinstance(adapter, PublicMacroAdapter)
        if not observed_only and not force_refresh:
            mem_hit = self._get_cached_series(inst.id, field, freq, start, end, fill_gaps)
            if mem_hit is not None:
                return mem_hit

        gap_only_cfg = CleaningConfig(
            fill_gaps=True,
            cap_outliers=False,
            drop_stale_prices=False,
        )

        if (not observed_only and not published and not force_refresh and self._store is not None
                and self._store.covers_range(inst.id, field, freq, start, end)):
            stored = self._store.load_series(inst.id, field, freq, start, end)
            if stored is not None:
                result = clean_series(stored, instrument=inst, config=gap_only_cfg) if fill_gaps else stored
                self._put_cached_series(result, start=start, end=end, fill_gaps=fill_gaps)
                return result

        try:
            raw_series = adapter.fetch(
                inst,
                field=field,
                freq=freq,
                start=start,
                end=end,
            )
        except ValueError as exc:
            raise ApiError(400, "invalid_params", str(exc)) from exc
        except (CoinGeckoAPIError, FredAPIError, PublicMacroError) as exc:
            status = 404 if exc.status_code == 404 else 502
            raise ApiError(status, "upstream_error", str(exc)) from exc

        if observed_only:
            # Stored/cleaned series may round timestamps down to the start of an hour or day.
            if self._fixture_mode:
                raw_series = raw_series.model_copy(deep=True)
                raw_series.provenance.sample = True
            return raw_series

        if published:
            # Jumps in official rates and published zero repo usage are observations.
            self._put_cached_series(raw_series, start=start, end=end, fill_gaps=fill_gaps,
                                    force_replace=force_refresh)
            return raw_series

        cleaned = clean_series(
            raw_series,
            instrument=inst,
            config=CleaningConfig(fill_gaps=False),
        )
        if self._fixture_mode:
            cleaned = cleaned.model_copy(deep=True)
            cleaned.provenance.sample = True

        if self._store is not None and cleaned.points:
            self._store.put_series(cleaned, requested_start=start, requested_end=end)

        result = clean_series(cleaned, instrument=inst, config=gap_only_cfg) if fill_gaps else cleaned
        self._put_cached_series(
            result,
            start=start,
            end=end,
            fill_gaps=fill_gaps,
            force_replace=force_refresh,
        )
        return result

    def get_series(
        self,
        *,
        ids_raw: str,
        field_raw: str,
        freq_raw: str,
        from_raw: str | None,
        to_raw: str | None,
    ) -> list[Series]:
        ids = [part.strip() for part in ids_raw.split(",") if part.strip()]
        if not ids:
            raise ApiError(
                400,
                "invalid_params",
                "Query parameter 'ids' must list at least one instrument id",
            )
        if len(ids) > 50:
            raise ApiError(
                400,
                "invalid_params",
                "Query parameter 'ids' cannot request more than 50 instruments at once",
            )
        if field_raw not in _VALID_FIELDS:
            raise ApiError(
                400,
                "invalid_params",
                f"Invalid field {field_raw!r}; expected one of {sorted(_VALID_FIELDS)}",
            )
        if freq_raw not in _VALID_FREQS:
            raise ApiError(
                400,
                "invalid_params",
                f"Invalid freq {freq_raw!r}; expected one of {sorted(_VALID_FREQS)}",
            )

        default_end = self.as_of()
        end_dt = parse_query_timestamp(to_raw, is_end=True) or default_end
        default_lookback = timedelta(days=100 if freq_raw == "1h" else 730)
        start_dt = parse_query_timestamp(from_raw, is_end=False) or (end_dt - default_lookback)
        start_dt, end_dt = self.snapshot_range(start_dt, end_dt)

        bounds_err = validate_date_range_bounds(start_dt, end_dt, reference_now=self.as_of())
        if bounds_err is not None:
            raise ApiError(400, bounds_err[0], bounds_err[1])

        if len(ids) == 1:
            return [
                self.load_or_fetch_series(
                    ids[0],
                    field=field_raw,  # type: ignore[arg-type]
                    freq=freq_raw,  # type: ignore[arg-type]
                    start=start_dt,
                    end=end_dt,
                )
            ]

        def _fetch_one(inst_id: str) -> Series:
            return self.load_or_fetch_series(
                inst_id,
                field=field_raw,  # type: ignore[arg-type]
                freq=freq_raw,  # type: ignore[arg-type]
                start=start_dt,
                end=end_dt,
            )

        with ThreadPoolExecutor(max_workers=min(len(ids), 8)) as pool:
            futures = [pool.submit(copy_context().run, _fetch_one, inst_id) for inst_id in ids]
            return [fut.result() for fut in futures]

    def coingecko_adapter(self) -> CoinGeckoAdapter:
        for adapter in self._adapters:
            if isinstance(adapter, CoinGeckoAdapter):
                return adapter
        raise ApiError(503, "source_unavailable", "CoinGecko adapter is not configured")

    def screen_onchain(
        self,
        *,
        min_liquidity_usd: float | None,
        min_age_hours: float | None,
        max_top10_pct: float | None,
        exclude_honeypots: bool,
        quote_token_preset: str | None = None,
    ) -> StudyResult:
        cg = self.coingecko_adapter()
        try:
            pools, prov = cg.screen_pools(
                networks="solana",
                min_liquidity_usd=min_liquidity_usd,
                min_age_hours=min_age_hours,
                max_top10_pct=max_top10_pct,
                exclude_honeypots=exclude_honeypots,
                quote_token_preset=quote_token_preset,
            )
        except CoinGeckoAPIError as exc:
            status = 404 if exc.status_code == 404 else 502
            raise ApiError(status, "upstream_error", str(exc)) from exc

        if self._fixture_mode:
            prov = prov.model_copy(deep=True)
            prov.sample = True

        return build_onchain_screen_study(
            pools,
            prov,
            min_liquidity_usd=min_liquidity_usd,
            min_age_hours=min_age_hours,
            max_top10_pct=max_top10_pct,
            exclude_honeypots=exclude_honeypots,
            quote_token_preset=quote_token_preset,
        )

    def wallet_provider(self) -> DataProvider:
        """Wallet requests use a separate CoinGecko client even during snapshot replay."""
        if self.snapshot_at is None:
            return self
        with self._wallet_lock:
            if self._live_wallet_provider is None:
                load_dotenv()
                if not os.getenv("COINGECKO_API_KEY", "").strip():
                    raise ApiError(503, "wallet_live_unavailable",
                                   "Live wallet holdings and prices require a CoinGecko API key on this server.")
                adapter = CoinGeckoAdapter()
                self._live_wallet_provider = DataProvider([adapter], fixture_mode=False)
            return self._live_wallet_provider

    def get_portfolio(self, wallet: str) -> Portfolio:
        """Price a wallet's public holdings, refreshing at most once per five minutes."""
        if not is_valid_solana_address(wallet):
            raise ApiError(400, "invalid_wallet", "Invalid Solana wallet address")
        provider = self.wallet_provider()
        if provider is not self:
            return provider.get_portfolio(wallet)
        with self._wallet_lock:
            cached = self._wallet_cache.get(wallet)
            if cached and time.monotonic() < cached[0]:
                self._wallet_cache.move_to_end(wallet)
                return cached[1].model_copy(deep=True)
            pending = self._wallet_pending.get(wallet)
            owner = pending is None
            if owner:
                pending = self._wallet_pending[wallet] = Future()
        if not owner:
            return pending.result().model_copy(deep=True)
        try:
            portfolio = self._fetch_portfolio(wallet)
        except BaseException as exc:
            pending.set_exception(exc)
            raise
        else:
            with self._wallet_lock:
                self._wallet_cache[wallet] = (time.monotonic() + 300, portfolio)
                self._wallet_cache.move_to_end(wallet)
                if len(self._wallet_cache) > 256:
                    self._wallet_cache.popitem(last=False)
            pending.set_result(portfolio)
            return portfolio.model_copy(deep=True)
        finally:
            with self._wallet_lock:
                del self._wallet_pending[wallet]

    def _fetch_portfolio(self, wallet: str) -> Portfolio:
        cg = self.coingecko_adapter()
        try:
            portfolio = cg.fetch_portfolio(wallet, networks="solana")
        except ValueError as exc:
            raise ApiError(400, "invalid_wallet", str(exc)) from exc
        except CoinGeckoAPIError as exc:
            status = 404 if exc.status_code == 404 else 502
            raise ApiError(status, "upstream_error", str(exc)) from exc

        if self._fixture_mode:
            portfolio = portfolio.model_copy(deep=True)
            for prov in portfolio.provenance:
                prov.sample = True
        return portfolio

    def resolve_pool_fee(
        self,
        pool_address: str,
        *,
        pool_metadata: dict[str, object] | None = None,
    ) -> PoolFeeQuote:
        """Resolve a Solana pool's swap fee rate (bps) from metadata or on-chain RPC."""
        addr = pool_address.strip()
        if not addr:
            return PoolFeeQuote(
                pool_address=addr,
                fee_bps=None,
                fee_known=False,
                reason="Missing Solana pool address.",
            )
        now_mono = time.monotonic()
        with self._series_cache_lock:
            cached = self._pool_fee_cache.get(addr)
            if cached is not None and (
                self._fixture_mode
                or self.snapshot_at is not None
                or (now_mono - cached[0]) <= self._series_cache_ttl_seconds
            ):
                return cached[1]

        quote = fetch_pool_fee(
            addr,
            rpc_client=self._solana_rpc,
            pool_metadata=pool_metadata,
            sample=self._fixture_mode,
            now_fn=self.as_of,
        )
        with self._series_cache_lock:
            self._pool_fee_cache[addr] = (now_mono, quote)
        return quote

    def get_derivatives_snapshot(self, *, top_venues: int | None = None) -> dict[str, object]:
        """Return cached point-in-time perpetual derivatives snapshot (BTC, ETH, SOL)."""
        venues_n = None if top_venues is None else max(0, min(int(top_venues), 50))
        now_mono = time.monotonic()
        with self._series_cache_lock:
            cached = self._derivatives_cache.get(venues_n)
            if cached is not None and (
                self._fixture_mode
                or self.snapshot_at is not None
                or (now_mono - cached[0]) <= self._series_cache_ttl_seconds
            ):
                return dict(cached[1])

        cg = self.coingecko_adapter()
        try:
            payload = cg.fetch_derivatives_snapshot(
                top_venues=venues_n,
                sample=self._fixture_mode,
            )
        except CoinGeckoAPIError as exc:
            status = 404 if exc.status_code == 404 else 502
            raise ApiError(status, "upstream_error", str(exc)) from exc

        with self._series_cache_lock:
            self._derivatives_cache[venues_n] = (now_mono, payload)
        return dict(payload)

    def get_weekend_assets(
        self,
        *,
        min_weekends: int = 12,
        strong_verdict_min_weekends: int = 30,
        min_active_ratio: float = 0.5,
    ) -> dict[str, object]:
        """List tokenized stocks with weekend counts, liquidity checks, and eligibility."""
        import math
        import statistics

        now_mono = time.monotonic()
        with self._series_cache_lock:
            cached = self._weekend_assets_cache
            if cached is not None and (
                self._fixture_mode
                or self.snapshot_at is not None
                or (now_mono - cached[0]) <= self._series_cache_ttl_seconds
            ):
                return dict(cached[1])

        as_of = self.as_of().astimezone(UTC)
        rows: list[dict[str, object]] = []
        for inst in self.instruments():
            if inst.asset_class != "tokenized_stock":
                continue
            underlying = inst.ids.underlying or inst.symbol.rstrip("xX")
            pool_meta = DEFAULT_XSTOCK_POOLS.get(inst.id)
            if pool_meta is not None:
                fee_q = self.resolve_pool_fee(pool_meta["address"])
                pool_fields: dict[str, object] = {
                    "poolAddress": pool_meta["address"],
                    "poolLabel": pool_meta["label"],
                    "feeBps": fee_q.fee_bps,
                    "feeKnown": fee_q.fee_known,
                    "poolUnavailableReason": None,
                }
            else:
                pool_fields = {
                    "poolAddress": None,
                    "poolLabel": None,
                    "feeBps": None,
                    "feeKnown": False,
                    "poolUnavailableReason": "no on-chain pool",
                }
            entry: dict[str, object] = {
                "asset": inst.id,
                "symbol": inst.symbol,
                "name": inst.name,
                "underlying": underlying,
                **pool_fields,
            }
            try:
                series = self.load_or_fetch_series(
                    inst.id,
                    field="price",
                    freq="1h",
                    start=XSTOCKS_LAUNCH_START,
                    end=as_of,
                    fill_gaps=False,
                    observed_only=True,
                )
            except ApiError as exc:
                entry.update(
                    {
                        "weekendCount": 0,
                        "activeWeekendCount": 0,
                        "activeWeekendRatio": 0.0,
                        "medianAbsWeekendMovePct": None,
                        "liquidityCheck": {
                            "passed": False,
                            "activeWeekends": 0,
                            "totalWeekends": 0,
                            "minActiveRatio": min_active_ratio,
                            "medianAbsWeekendMovePct": None,
                        },
                        "eligible": False,
                        "strongVerdictReady": False,
                        "ineligibleReason": f"Hourly history unavailable ({exc.code})",
                        "provenance": None,
                    }
                )
                rows.append(entry)
                continue

            windows = extract_monday_open_windows(series)
            total_w = len(windows)
            active_w = sum(1 for w in windows if abs(w.weekend_return) > 1e-6)
            active_ratio = round(active_w / total_w, 4) if total_w > 0 else 0.0
            abs_moves = [
                abs(100.0 * math.log1p(w.weekend_return))
                for w in windows
                if (1.0 + w.weekend_return) > 0.0
            ]
            median_move = round(statistics.median(abs_moves), 4) if abs_moves else None
            liq_passed = active_w >= min_weekends and active_ratio >= min_active_ratio

            reason: str | None = None
            if total_w < min_weekends:
                reason = f"Too few complete weekends (got {total_w}, need at least {min_weekends})"
            elif not liq_passed:
                reason = (
                    f"Too little weekend trading (only {active_w} of {total_w} weekends moved; "
                    f"need at least {min_weekends} active weekends and {int(min_active_ratio * 100)}% active)"
                )

            eligible = reason is None
            entry.update(
                {
                    "weekendCount": total_w,
                    "activeWeekendCount": active_w,
                    "activeWeekendRatio": active_ratio,
                    "medianAbsWeekendMovePct": median_move,
                    "liquidityCheck": {
                        "passed": liq_passed,
                        "activeWeekends": active_w,
                        "totalWeekends": total_w,
                        "minActiveRatio": min_active_ratio,
                        "medianAbsWeekendMovePct": median_move,
                    },
                    "eligible": eligible,
                    "strongVerdictReady": eligible and total_w >= strong_verdict_min_weekends,
                    "ineligibleReason": reason,
                    "provenance": series.provenance.model_dump(by_alias=True, exclude_none=True),
                }
            )
            rows.append(entry)

        rows.sort(key=lambda r: (not bool(r["eligible"]), -int(r["weekendCount"]), str(r["asset"])))
        payload: dict[str, object] = {
            "minWeekends": min_weekends,
            "strongVerdictMinWeekends": strong_verdict_min_weekends,
            "minActiveWeekendRatio": min_active_ratio,
            "asOf": format_iso_utc(as_of),
            "eligibleCount": sum(1 for r in rows if r["eligible"]),
            "assets": rows,
        }
        with self._series_cache_lock:
            self._weekend_assets_cache = (now_mono, payload)
        return dict(payload)

    def get_events(
        self,
        *,
        types_raw: str | None = None,
        from_raw: str | None = None,
        to_raw: str | None = None,
    ) -> dict[str, object]:
        """Return US macro release events (CPI, FOMC, nonfarm payrolls) with UTC timestamps."""
        selected: set[str] | None = None
        if types_raw is not None and types_raw.strip():
            parts = {p.strip().lower() for p in types_raw.split(",") if p.strip()}
            invalid = sorted(parts - set(VALID_EVENT_TYPES))
            if invalid:
                raise ApiError(
                    400,
                    "invalid_params",
                    f"Unknown event type(s): {', '.join(invalid)}; expected one of {', '.join(VALID_EVENT_TYPES)}",
                )
            selected = parts

        start_dt = parse_query_timestamp(from_raw, is_end=False)
        end_dt = parse_query_timestamp(to_raw, is_end=True)
        if start_dt is not None and end_dt is not None and start_dt > end_dt:
            raise ApiError(400, "invalid_range", "Range 'from' must be <= 'to'")

        fred_client = None
        for adapter in self._adapters:
            if isinstance(adapter, FredAdapter):
                fred_client = adapter.client
                break
        try:
            return build_event_calendar(
                fred_client=fred_client,
                as_of=self.as_of(),
                sample=self._fixture_mode,
                types=selected,
                start=start_dt,
                end=end_dt,
            )
        except FredAPIError as exc:
            status = 404 if exc.status_code == 404 else 502
            raise ApiError(status, "upstream_error", str(exc)) from exc


_PROVIDERS: dict[bool, DataProvider] = {}


def build_default_provider(*, fixture_mode: bool) -> DataProvider:
    if fixture_mode:
        def clock() -> datetime:
            return RECORDED_AS_OF

        return DataProvider(
            [make_recorded_coingecko_adapter(), make_recorded_fred_adapter(), *[
                PublicMacroAdapter(PublicMacroClient(source, transport=make_recorded_public_macro_transport(),
                                                      now_fn=clock), sample=True) for source in ("nyfed", "treasury")
            ]],
            fixture_mode=True,
            store=SeriesStore(prefix="fixture__"),
            solana_rpc=SolanaRpcClient(
                rpc_url="https://recorded-fixture.invalid",
                transport=make_recorded_solana_transport(),
                now_fn=lambda: RECORDED_AS_OF,
            ),
        )
    load_dotenv()
    return DataProvider(
        [CoinGeckoAdapter(), FredAdapter(), PublicMacroAdapter(PublicMacroClient("nyfed")),
         PublicMacroAdapter(PublicMacroClient("treasury"))],
        fixture_mode=False,
        store=SeriesStore(),
        solana_rpc=SolanaRpcClient(),
    )


_SNAPSHOT_LOAD_LOCK = threading.Lock()


def get_provider() -> DataProvider:
    if is_snapshot_mode():
        from app.snapshot import snapshot_path

        with _SNAPSHOT_LOAD_LOCK:
            path = snapshot_path()
            try:
                mtime_ns = path.stat().st_mtime_ns
            except OSError:
                mtime_ns = None
            return _snapshot_provider(path, mtime_ns)
    mode = is_fixture_mode()
    provider = _PROVIDERS.get(mode)
    if provider is None:
        provider = build_default_provider(fixture_mode=mode)
        _PROVIDERS[mode] = provider
    return provider


@lru_cache(maxsize=1)
def _snapshot_provider(path: Path, mtime_ns: int | None) -> DataProvider:
    from app.snapshot import open_snapshot

    return open_snapshot(path)


def set_provider_for_tests(provider: DataProvider | None, *, fixture_mode: bool) -> None:
    if provider is None:
        _PROVIDERS.pop(fixture_mode, None)
    else:
        _PROVIDERS[fixture_mode] = provider
