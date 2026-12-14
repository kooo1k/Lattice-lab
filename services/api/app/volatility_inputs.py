"""Load observed closes or named Solana pool candles without filling gaps."""
from datetime import datetime, timedelta
from typing import Any

import pandas as pd
from lattice_data.coingecko_client import CoinGeckoAPIError
from lattice_data.solana_fees import DEFAULT_XSTOCK_POOLS
from lattice_quant.registry import ModelContext

from app.pool_inputs import _mint
from app.provider import ApiError, DataProvider


def build_volatility_context(provider: DataProvider, params: dict[str, Any], start: datetime, end: datetime,
                             range_from: str, range_to: str, *, prefer_pool: bool = False) -> ModelContext:
    pool = params.get("pool")
    default_pool = DEFAULT_XSTOCK_POOLS.get(str(params["asset"]), {}).get("address")
    implicit_pool = prefer_pool and not pool and bool(default_pool)
    if implicit_pool:
        pool = default_pool
    if pool:
        try:
            candles, metadata, provenance = provider.coingecko_adapter().fetch_solana_pool_ohlcv(
                _mint(pool), timeframe="day", limit=1000)
        except CoinGeckoAPIError as exc:
            if not implicit_pool or exc.status_code != 404:
                raise ApiError(404 if exc.status_code == 404 else 502, "upstream_error", str(exc)) from exc
            pool = None
    if pool:
        provenance.sample = provider.fixture_mode
        timestamps = pd.to_datetime([candle.ts for candle in candles], utc=True) + pd.Timedelta(days=1)
        # The candle timestamp marks its start. Do not use a close that was still forming at the cutoff.
        inputs = {name: pd.Series([getattr(candle, name) for candle in candles], index=timestamps, dtype=float)
                  for name in ("open", "high", "low", "close")}
        asset = f"{metadata.get('base', {}).get('symbol') or pool} (pool candles)"
    else:
        instrument, _ = provider.resolve_instrument(str(params["asset"]))
        if instrument.asset_class not in {"crypto", "solana_token", "tokenized_stock", "tokenized_commodity"}:
            raise ApiError(400, "invalid_params", "Volatility requires a market priced instrument or a pool")
        source = provider.load_or_fetch_series(
            instrument.id, field="price", freq="1d", start=start - timedelta(days=2), end=end,
            fill_gaps=False, observed_only=True)
        stamps = pd.to_datetime([stamp for stamp, _ in source.points], utc=True)
        inputs = {"close": pd.Series([value for _, value in source.points], index=stamps, dtype=float)}
        asset, provenance = instrument.id, source.provenance
    return ModelContext({name: series.loc[:end] for name, series in inputs.items()},
                        {**params, "asset": asset, "pool": pool},
                        range_from, range_to, [provenance], {"close": {"unit": "%", "label": "Daily volatility"}})
