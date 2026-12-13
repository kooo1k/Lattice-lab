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
    Portfolio,
    Provenance,
    Series,
    SourceHealth,
)

from lattice_data.adapters.base import Adapter
from lattice_data.categories import (
    RWA_CATEGORY_IDS,
    TOKENIZED_ASSET_REGISTRY,
    TOKENIZED_GOLD_CATEGORY,
    TOKENIZED_STOCK_CATEGORY,
    WSOL_MINT,
    XSTOCKS_CATEGORY,
    classify_coin_category,
    infer_underlying_ticker,
    resolve_tokenized_asset,
)
from lattice_data.coingecko_client import (
    CoinGeckoAPIError,
    CoinGeckoClient,
    format_iso_utc,
)
from lattice_data.monday_open import (
    MondayOpenWindow,
    ProxyMetric,
    extract_monday_open_windows,
    monday_open_proxy_series,
)
from lattice_data.onchain import (
    RWA_STOCK_QUOTE_PRESET,
    PoolCandle,
    SolanaTokenInfo,
    fetch_solana_new_pools,
    fetch_solana_pool,
    fetch_solana_pool_ohlcv,
    fetch_solana_pool_series,
    fetch_solana_pools,
    fetch_solana_token_info,
    fetch_solana_token_pools,
    megafilter_pools,
)
from lattice_data.wallets import (
    WalletHoldingsSnapshot,
    WalletPnLSnapshot,
    WalletTrade,
    WalletTransfer,
    build_wallet_portfolio,
    fetch_onchain_token_prices,
    fetch_wallet_holdings,
    fetch_wallet_pnl,
    fetch_wallet_trades,
    fetch_wallet_transfers,
)

DEFAULT_DAILY_LOOKBACK_DAYS = 730
RWA_MAX_HOURLY_DAYS = 100
_HOURLY_RANGE_CHUNK_DAYS = 90
XSTOCKS_LAUNCH_START = datetime(2025, 6, 1, 0, 0, tzinfo=UTC)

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
        ids=InstrumentIds(
            coingecko=cg_id,
            solana_mint=WSOL_MINT if inst_id == "sol" else None,
        ),
    )
    for inst_id, symbol, name, cg_id in _MAJOR_COIN_SPECS
)

RWA_INSTRUMENTS: tuple[Instrument, ...] = tuple(
    entry.to_instrument() for entry in TOKENIZED_ASSET_REGISTRY
)

_COIN_ID_BY_INSTRUMENT: dict[str, str] = {
    inst.id: inst.ids.coingecko for inst in MAJOR_COINS if inst.ids.coingecko is not None
}
_RWA_ID_BY_INSTRUMENT: dict[str, str] = {
    inst.id: inst.ids.coingecko for inst in RWA_INSTRUMENTS if inst.ids.coingecko is not None
}
_RWA_ID_BY_UNDERLYING: dict[str, str] = {
    inst.ids.underlying.upper(): inst.ids.coingecko
    for inst in RWA_INSTRUMENTS
    if inst.ids.underlying is not None and inst.ids.coingecko is not None
}

_VALID_FREQS: set[str] = set(get_args(Freq))
_SUPPORTED_FIELDS: set[str] = {"price", "volume", "return", "level"}
_RWA_ASSET_CLASSES: set[str] = {"tokenized_stock", "tokenized_commodity"}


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
        """Return all crypto and RWA instruments served by this adapter."""
        return [inst.model_copy(deep=True) for inst in (*MAJOR_COINS, *RWA_INSTRUMENTS)]

    def xstock_instruments(self) -> list[Instrument]:
        """Return all xStock tokenized stock, ETF, and commodity instruments."""
        xstock_ids = {
            entry.instrument_id
            for entry in TOKENIZED_ASSET_REGISTRY
            if entry.coingecko_coin_id.endswith("-xstock")
        }
        return [
            inst.model_copy(deep=True)
            for inst in RWA_INSTRUMENTS
            if inst.id in xstock_ids
        ]

    def get_instrument(self, instrument_id: str) -> Instrument:
        """Look up a configured CoinGecko instrument by internal id."""
        for inst in self.instruments():
            if inst.id == instrument_id:
                return inst
        raise KeyError(f"Unknown CoinGecko instrument id: {instrument_id!r}")

    def list_rwas(self, *, asset_type: str | None = None) -> list[dict[str, Any]]:
        """List supported CoinGecko Real-World Assets via GET /rwas/list (DA-25)."""
        data = self._client.get("/rwas/list", endpoint_template="/rwas/list")
        items = [row for row in data if isinstance(row, dict)] if isinstance(data, list) else []
        if asset_type is not None:
            wanted = asset_type.lower()
            items = [row for row in items if str(row.get("asset_type", "")).lower() == wanted]
        return items

    def fetch_rwa_markets(
        self,
        *,
        asset_type: str | None = None,
        per_page: int | None = None,
        page: int | None = None,
    ) -> list[dict[str, Any]]:
        """Query live market snapshots for tokenized RWAs via GET /rwas/markets (DA-25)."""
        params: dict[str, Any] = {}
        if asset_type is not None:
            params["asset_type"] = asset_type
        if per_page is not None:
            params["per_page"] = per_page
        if page is not None:
            params["page"] = page
        data = self._client.get("/rwas/markets", params=params, endpoint_template="/rwas/markets")
        return [row for row in data if isinstance(row, dict)] if isinstance(data, list) else []

    def list_categories(self, *, rwa_only: bool = False) -> list[dict[str, Any]]:
        """List CoinGecko coin categories via GET /coins/categories/list (DA-04)."""
        data = self._client.get(
            "/coins/categories/list",
            endpoint_template="/coins/categories/list",
        )
        rows = [row for row in data if isinstance(row, dict)] if isinstance(data, list) else []
        if not rwa_only:
            return rows
        return [
            row
            for row in rows
            if str(row.get("category_id", "")) in RWA_CATEGORY_IDS
            or classify_coin_category([str(row.get("category_id", ""))]) is not None
        ]

    def fetch_category_coins(
        self,
        category_id: str,
        *,
        per_page: int = 50,
        page: int = 1,
    ) -> list[dict[str, Any]]:
        """Fetch market coins belonging to a CoinGecko category via GET /coins/markets (DA-04)."""
        data = self._client.get(
            "/coins/markets",
            params={
                "vs_currency": "usd",
                "category": category_id,
                "per_page": per_page,
                "page": page,
            },
            endpoint_template="/coins/markets",
        )
        return [row for row in data if isinstance(row, dict)] if isinstance(data, list) else []

    def map_tokenized_universe(self) -> list[dict[str, Any]]:
        """Discover and map tokenized stocks and tokenized gold across categories and RWAs (DA-04)."""
        rwa_by_symbol: dict[str, str] = {}
        for row in self.list_rwas():
            sym = str(row.get("symbol", "")).strip().upper()
            rid = str(row.get("id", "")).strip()
            if sym and rid:
                rwa_by_symbol.setdefault(sym, rid)

        mapped: dict[str, dict[str, Any]] = {}
        for cat_id in (TOKENIZED_STOCK_CATEGORY, XSTOCKS_CATEGORY, TOKENIZED_GOLD_CATEGORY):
            asset_cls = classify_coin_category([cat_id]) or "tokenized_stock"
            for coin in self.fetch_category_coins(cat_id):
                coin_id = str(coin.get("id", "")).strip()
                if not coin_id or coin_id in mapped:
                    continue
                symbol = str(coin.get("symbol", "")).strip()
                known = resolve_tokenized_asset(
                    coingecko_coin_id=coin_id,
                    symbol=symbol,
                )
                underlying = (
                    known.underlying
                    if known is not None
                    else infer_underlying_ticker(symbol, category_id=cat_id)
                )
                rwa_id = (
                    known.rwa_id
                    if known is not None
                    else ("gold" if underlying == "XAU" else rwa_by_symbol.get(underlying))
                )
                mapped[coin_id] = {
                    "coingeckoCoinId": coin_id,
                    "symbol": known.symbol if known is not None else symbol.upper(),
                    "name": str(coin.get("name", "")),
                    "categoryId": cat_id,
                    "assetClass": known.asset_class if known is not None else asset_cls,
                    "underlying": underlying,
                    "rwaId": rwa_id,
                    "instrumentId": known.instrument_id if known is not None else None,
                    "solanaMint": known.solana_mint if known is not None else None,
                    "priceUsd": coin.get("current_price"),
                    "marketCapUsd": coin.get("market_cap"),
                    "volume24hUsd": coin.get("total_volume"),
                }
        return list(mapped.values())

    def screen_pools(
        self,
        *,
        networks: str = "solana",
        min_liquidity_usd: float | None = 10_000.0,
        min_age_hours: float | None = None,
        max_age_hours: float | None = None,
        max_top10_pct: float | None = None,
        exclude_honeypots: bool = True,
        quote_token_preset: str | None = None,
    ) -> tuple[list[dict[str, Any]], Provenance]:
        """Screen DEX liquidity pools via CoinGecko megafilter with honeypot checks (DA-27)."""
        return megafilter_pools(
            self._client,
            networks=networks,
            min_liquidity_usd=min_liquidity_usd,
            min_age_hours=min_age_hours,
            max_age_hours=max_age_hours,
            max_top10_pct=max_top10_pct,
            exclude_honeypots=exclude_honeypots,
            quote_token_preset=quote_token_preset,
            now_utc=_to_utc(self._now_fn()),
        )

    def fetch_rwa_stock_quote_pools(
        self,
        *,
        networks: str = "solana",
        min_liquidity_usd: float | None = 0.0,
        exclude_honeypots: bool = True,
    ) -> tuple[list[dict[str, Any]], Provenance]:
        """Fetch DEX pools quoted against tokenized RWA stocks (`quote_token_preset=rwa_stock`) (DA-27)."""
        return self.screen_pools(
            networks=networks,
            min_liquidity_usd=min_liquidity_usd,
            exclude_honeypots=exclude_honeypots,
            quote_token_preset=RWA_STOCK_QUOTE_PRESET,
        )

    def fetch_solana_pools(
        self,
        *,
        page: int = 1,
        min_liquidity_usd: float = 0.0,
        exclude_honeypots: bool = False,
    ) -> tuple[list[dict[str, Any]], Provenance]:
        """Fetch top Solana DEX pools (DA-03)."""
        return fetch_solana_pools(
            self._client,
            page=page,
            min_liquidity_usd=min_liquidity_usd,
            exclude_honeypots=exclude_honeypots,
            now_utc=_to_utc(self._now_fn()),
        )

    def fetch_solana_new_pools(
        self,
        *,
        page: int = 1,
        min_liquidity_usd: float = 0.0,
        exclude_honeypots: bool = True,
    ) -> tuple[list[dict[str, Any]], Provenance]:
        """Fetch newly created Solana DEX pools (DA-03)."""
        return fetch_solana_new_pools(
            self._client,
            page=page,
            min_liquidity_usd=min_liquidity_usd,
            exclude_honeypots=exclude_honeypots,
            now_utc=_to_utc(self._now_fn()),
        )

    def fetch_solana_pool(self, pool_address: str) -> tuple[dict[str, Any], Provenance]:
        """Fetch metadata for a single Solana DEX pool by address (DA-03)."""
        return fetch_solana_pool(
            self._client,
            pool_address,
            now_utc=_to_utc(self._now_fn()),
        )

    def fetch_solana_token_pools(
        self,
        token_address: str,
        *,
        page: int = 1,
        min_liquidity_usd: float = 0.0,
    ) -> tuple[list[dict[str, Any]], Provenance]:
        """Fetch Solana DEX pools trading a given SPL token mint (DA-03)."""
        return fetch_solana_token_pools(
            self._client,
            token_address,
            page=page,
            min_liquidity_usd=min_liquidity_usd,
            now_utc=_to_utc(self._now_fn()),
        )

    def fetch_solana_token_info(self, token_address: str) -> SolanaTokenInfo:
        """Fetch market, reserve, security, and holder metadata for a Solana SPL token (DA-03)."""
        return fetch_solana_token_info(self._client, token_address)

    def fetch_solana_pool_ohlcv(
        self,
        pool_address: str,
        *,
        timeframe: str = "hour",
        aggregate: int = 1,
        limit: int = 240,
    ) -> tuple[list[PoolCandle], dict[str, Any], Provenance]:
        """Fetch historical OHLCV candles for a Solana DEX pool (DA-03)."""
        return fetch_solana_pool_ohlcv(
            self._client,
            pool_address,
            timeframe=timeframe,  # type: ignore[arg-type]
            aggregate=aggregate,
            limit=limit,
        )

    def fetch_solana_pool_series(
        self,
        pool_address: str,
        *,
        instrument_id: str | None = None,
        field: FieldName = "price",
        freq: Freq = "1h",
        start: datetime | None = None,
        end: datetime | None = None,
        clean: bool = True,
    ) -> Series:
        """Fetch a contract-valid Series from Solana DEX pool OHLCV history (DA-03)."""
        return fetch_solana_pool_series(
            self._client,
            pool_address,
            instrument_id=instrument_id,
            field=field,
            freq=freq,
            start=start,
            end=end,
            clean=clean,
        )

    def fetch_wallet_holdings(
        self,
        wallet: str,
        *,
        networks: str = "solana",
    ) -> WalletHoldingsSnapshot:
        """Fetch on-chain token balances for a wallet via CoinGecko (DA-26)."""
        return fetch_wallet_holdings(self._client, wallet, networks=networks)

    def fetch_wallet_pnl(
        self,
        wallet: str,
        *,
        networks: str = "solana",
    ) -> WalletPnLSnapshot:
        """Fetch realized and unrealized PnL for a wallet via CoinGecko (DA-26)."""
        return fetch_wallet_pnl(self._client, wallet, networks=networks)

    def fetch_wallet_trades(
        self,
        wallet: str,
        *,
        network: str = "solana",
        page: int = 1,
    ) -> tuple[list[WalletTrade], Provenance]:
        """Fetch recent on-chain DEX trades for a wallet via CoinGecko (DA-26)."""
        return fetch_wallet_trades(self._client, wallet, network=network, page=page)

    def fetch_wallet_transfers(
        self,
        wallet: str,
        *,
        network: str = "solana",
        page: int = 1,
    ) -> tuple[list[WalletTransfer], Provenance]:
        """Fetch recent on-chain token transfers for a wallet via CoinGecko (DA-26)."""
        return fetch_wallet_transfers(self._client, wallet, network=network, page=page)

    def fetch_onchain_token_prices(
        self,
        addresses: list[str] | tuple[str, ...],
        *,
        network: str = "solana",
    ) -> tuple[dict[str, float], list[Provenance]]:
        """Fetch USD prices for SPL token mints via CoinGecko Onchain (PF-02)."""
        return fetch_onchain_token_prices(self._client, addresses, network=network)

    def fetch_portfolio(
        self,
        wallet: str,
        *,
        networks: str = "solana",
    ) -> Portfolio:
        """Load wallet holdings as a Portfolio priced via CoinGecko onchain (PF-02)."""
        return build_wallet_portfolio(self._client, wallet, networks=networks)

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

    def fetch_monday_open_windows(
        self,
        instrument: Instrument | str,
        start: datetime,
        end: datetime,
        *,
        respect_nyse_holidays: bool = True,
        include_recent_5m: bool = False,
    ) -> list[MondayOpenWindow]:
        """Fetch hourly (and optional recent 5m) tokenized-stock prices and extract weekend windows."""
        inst = self.get_instrument(instrument) if isinstance(instrument, str) else instrument
        series = self._fetch_intraday_rwa_for_proxy(
            inst,
            start=_to_utc(start),
            end=_to_utc(end),
            include_recent_5m=include_recent_5m,
        )
        return extract_monday_open_windows(series, respect_nyse_holidays=respect_nyse_holidays,
                                           include_recent_5m=include_recent_5m)

    def fetch_monday_open_proxy(
        self,
        instrument: Instrument | str,
        start: datetime,
        end: datetime,
        *,
        metric: ProxyMetric = "monday_open_price",
        respect_nyse_holidays: bool = True,
        include_recent_5m: bool = False,
    ) -> Series:
        """Fetch weekly Monday-open proxy / weekend-gap aligned Series for a tokenized stock (DA-28)."""
        inst = self.get_instrument(instrument) if isinstance(instrument, str) else instrument
        series = self._fetch_intraday_rwa_for_proxy(
            inst,
            start=_to_utc(start),
            end=_to_utc(end),
            include_recent_5m=include_recent_5m,
        )
        return monday_open_proxy_series(
            series,
            metric=metric,
            respect_nyse_holidays=respect_nyse_holidays,
            include_recent_5m=include_recent_5m,
        )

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

        if instrument.asset_class in _RWA_ASSET_CLASSES:
            return self._fetch_rwa_series(
                instrument,
                field=field,  # type: ignore[arg-type]
                freq=freq,  # type: ignore[arg-type]
                start=start_utc,
                end=end_utc,
            )

        if instrument.asset_class == "solana_token":
            if instrument.ids.coingecko:
                return self._fetch_coin_series(
                    instrument,
                    field=field,  # type: ignore[arg-type]
                    freq=freq,  # type: ignore[arg-type]
                    start=start_utc,
                    end=end_utc,
                )
            if not instrument.ids.solana_mint:
                raise ValueError(
                    f"Solana token instrument {instrument.id!r} requires ids.solana_mint or ids.coingecko"
                )
            pools, _ = self.fetch_solana_token_pools(instrument.ids.solana_mint)
            if not pools:
                raise ValueError(
                    f"No Solana DEX pools found for mint {instrument.ids.solana_mint!r}"
                )
            best_pool = max(pools, key=lambda p: float(p.get("reserve_in_usd") or 0.0))
            token_side = (
                "quote"
                if best_pool.get("quote_token_address") == instrument.ids.solana_mint
                else "base"
            )
            return fetch_solana_pool_series(
                self._client,
                str(best_pool["address"]),
                instrument_id=instrument.id,
                field=field,  # type: ignore[arg-type]
                freq=freq,  # type: ignore[arg-type]
                start=start_utc,
                end=end_utc,
                token=token_side,
                clean=False,
            )

        raise ValueError(f"Unsupported asset_class for CoinGeckoAdapter: {instrument.asset_class!r}")

    def health(self) -> SourceHealth:
        """Report CoinGecko connectivity, freshness, and plan quota usage."""
        feeds = ["prices", "onchain pools", "RWA", "wallets"]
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

    def _resolve_rwa_id(self, instrument: Instrument) -> str:
        known = resolve_tokenized_asset(
            instrument_id=instrument.id,
            solana_mint=instrument.ids.solana_mint,
            coingecko_coin_id=instrument.ids.coingecko,
            underlying=instrument.ids.underlying,
            symbol=instrument.symbol,
        )
        if known is not None:
            return known.rwa_id
        if instrument.ids.coingecko:
            return instrument.ids.coingecko
        by_inst = _RWA_ID_BY_INSTRUMENT.get(instrument.id)
        if by_inst:
            return by_inst
        if instrument.ids.underlying:
            by_und = _RWA_ID_BY_UNDERLYING.get(instrument.ids.underlying.upper())
            if by_und:
                return by_und

        target_symbol = (instrument.ids.underlying or instrument.symbol).rstrip("xX").upper()
        for row in self.list_rwas():
            row_id = str(row.get("id", ""))
            row_sym = str(row.get("symbol", "")).upper()
            if row_id == instrument.id or (target_symbol and row_sym == target_symbol):
                return row_id

        raise ValueError(f"Unable to resolve CoinGecko RWA id for instrument {instrument.id!r}")

    def _resolve_tokenized_coin_id(self, instrument: Instrument) -> str | None:
        known = resolve_tokenized_asset(
            instrument_id=instrument.id,
            solana_mint=instrument.ids.solana_mint,
            coingecko_coin_id=instrument.ids.coingecko,
            underlying=instrument.ids.underlying,
            symbol=instrument.symbol,
        )
        if known is not None and known.coingecko_coin_id:
            return known.coingecko_coin_id
        return None

    def _fetch_rwa_hourly_chunked(
        self,
        instrument: Instrument,
        *,
        coin_id: str,
        field: FieldName,
        start: datetime,
        end: datetime,
    ) -> Series:
        """Fetch multi-month hourly tokenized asset history in 90-day chunks."""
        path = f"/coins/{coin_id}/market_chart/range"
        template = "/coins/{id}/market_chart/range"
        payload_key = "total_volumes" if field == "volume" else "prices"

        pad = timedelta(hours=1) if field == "return" else timedelta(0)
        q_start = max(XSTOCKS_LAUNCH_START, _floor_hour(start) - pad)
        q_end = _ceil_hour(end)
        if q_end <= q_start:
            q_end = q_start + timedelta(hours=1)

        raw_pairs: list[list[float]] = []
        fetched_at = format_iso_utc(self._now_fn())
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
            freq="1h",
            start=start,
            end=end,
        )
        as_of = points[-1][0] if points else fetched_at
        return Series(
            instrument_id=instrument.id,
            field=field,
            freq="1h",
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

    def _fetch_rwa_series(
        self,
        instrument: Instrument,
        *,
        field: FieldName,
        freq: Freq,
        start: datetime,
        end: datetime,
    ) -> Series:
        if freq == "1h":
            pad = timedelta(hours=1) if field == "return" else timedelta(0)
            q_start = _floor_hour(start) - pad
            ref_now = max(_ceil_hour(end), _floor_hour(self._now_fn()))
            coin_id = self._resolve_tokenized_coin_id(instrument)
            if coin_id is not None and (ref_now - q_start) > timedelta(days=RWA_MAX_HOURLY_DAYS + 1):
                try:
                    chunked = self._fetch_rwa_hourly_chunked(
                        instrument,
                        coin_id=coin_id,
                        field=field,
                        start=start,
                        end=end,
                    )
                    if chunked.points:
                        return chunked
                except CoinGeckoAPIError as exc:
                    if exc.status_code != 404:
                        raise

        rwa_id = self._resolve_rwa_id(instrument)
        path = f"/rwas/{rwa_id}/market_chart"
        template = "/rwas/{id}/market_chart"

        if freq == "1h":
            params = {"days": str(RWA_MAX_HOURLY_DAYS), "interval": "hourly"}
        else:
            pad = timedelta(days=7 if freq == "1w" else 1) if field == "return" else timedelta(0)
            q_start = _floor_day(start) - pad
            ref_now = max(_ceil_day(end), _floor_day(self._now_fn()))
            span_days = math.ceil((ref_now - q_start).total_seconds() / 86400.0)
            days_param = (
                str(DEFAULT_DAILY_LOOKBACK_DAYS) if span_days <= DEFAULT_DAILY_LOOKBACK_DAYS else "max"
            )
            params = {"days": days_param, "interval": "daily"}

        resp = self._client.get_with_meta(
            path,
            params=params,
            endpoint_template=template,
        )

        raw_pairs = self._extract_rwa_pairs(resp.data, field=field)
        points = self._transform_raw_points(
            raw_pairs,
            field=field,
            freq=freq,
            start=start,
            end=end,
        )
        as_of = points[-1][0] if points else resp.fetched_at
        return Series(
            instrument_id=instrument.id,
            field=field,
            freq=freq,
            points=points,
            provenance=Provenance(
                source="coingecko",
                endpoint=template,
                fetched_at=resp.fetched_at,
                as_of=as_of,
                cleaning=[],
                sample=False,
            ),
        )

    def _fetch_intraday_rwa_for_proxy(
        self,
        instrument: Instrument,
        *,
        start: datetime,
        end: datetime,
        include_recent_5m: bool,
    ) -> Series:
        hourly = self.fetch(instrument, field="price", freq="1h", start=start, end=end)
        if not include_recent_5m:
            return hourly

        rwa_id = self._resolve_rwa_id(instrument)
        resp_5m = self._client.get_with_meta(
            f"/rwas/{rwa_id}/market_chart",
            params={"days": "1"},
            endpoint_template="/rwas/{id}/market_chart",
        )
        pts_5m = self._transform_raw_points(
            self._extract_rwa_pairs(resp_5m.data, field="price"),
            field="price",
            freq="1h",
            start=start,
            end=end,
        )
        merged = dict(hourly.points)
        merged.update(dict(pts_5m))
        ordered_pts = sorted(merged.items(), key=lambda pair: pair[0])
        prov = hourly.provenance.model_copy(deep=True)
        prov.fetched_at = resp_5m.fetched_at
        if ordered_pts:
            prov.as_of = ordered_pts[-1][0]
        return Series(
            instrument_id=instrument.id,
            field="price",
            freq="1h",
            points=ordered_pts,
            provenance=prov,
        )

    @staticmethod
    def _extract_rwa_pairs(data: Any, *, field: FieldName) -> list[Any]:
        if not isinstance(data, dict):
            return []
        if field == "volume":
            return data.get("tokenized_total_volumes") or data.get("total_volumes") or []
        return data.get("tokenized_prices") or data.get("prices") or []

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

    def fetch_derivatives_snapshot(
        self,
        *,
        top_venues: int | None = None,
        sample: bool = False,
    ) -> dict[str, Any]:
        """Fetch a point-in-time perpetual derivatives snapshot (BTC, ETH, SOL) from `/derivatives`."""
        from lattice_data.derivatives import build_derivatives_snapshot

        resp = self._client.get_with_meta(
            "/derivatives",
            params={"include_tickers": "unexpired"},
            endpoint_template="/derivatives",
        )
        rows = resp.data if isinstance(resp.data, list) else []
        return build_derivatives_snapshot(
            rows,
            fetched_at=resp.fetched_at,
            sample=sample,
            top_venues=top_venues,
        )
