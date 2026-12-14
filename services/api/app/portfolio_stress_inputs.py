"""Prepare observed daily returns and current public holdings for portfolio stress tests."""

from datetime import datetime, timedelta
from math import isfinite

import pandas as pd
from lattice_contracts.models import CleaningStep
from lattice_data.cleaning import causal_utc_day
from lattice_data.wallets import is_valid_solana_address

from lattice_quant.registry import ModelContext
from lattice_quant.series_units import series_change

from app.provider import ApiError, DataProvider

MAX_HOLDINGS = 20
MARKET_CLASSES = {"crypto", "solana_token", "tokenized_stock", "tokenized_commodity"}


def build_portfolio_stress_context(provider: DataProvider, params: dict, start: datetime, end: datetime,
                                   range_from: str, range_to: str) -> ModelContext:
    wallet, reference = params["wallet"], params["x"]
    if not isinstance(wallet, str) or not is_valid_solana_address(wallet):
        raise ApiError(400, "invalid_wallet", "Portfolio stress requires a valid Solana wallet address.")
    if not isinstance(reference, str):
        raise ApiError(400, "invalid_params", "The stress reference must be an instrument ID.")
    portfolio = provider.get_portfolio(wallet)
    prov = list(portfolio.provenance)
    histories = {}

    def daily_returns(asset: str) -> pd.Series:
        if asset not in histories:
            instrument, _ = provider.resolve_instrument(asset)
            if instrument.asset_class not in MARKET_CLASSES:
                raise ApiError(400, "invalid_params", f"{asset} has no eligible market price history")
            series = provider.load_or_fetch_series(asset, field="price", freq="1d", start=start - timedelta(days=2),
                                                    end=end, fill_gaps=False, observed_only=True)
            closing = pd.Series({causal_utc_day(stamp): value for stamp, value in series.points},
                                dtype=float).sort_index()
            if len(closing):
                closing.index = pd.DatetimeIndex(closing.index)
                returns = series_change(closing, "price").where(closing.index.to_series().diff() == pd.Timedelta(days=1))
                returns = returns.dropna().loc[start:end]
            else:
                returns = closing
            provenance = series.provenance.model_copy(deep=True)
            provenance.cleaning.append(CleaningStep(kind="calendar_align", count=len(returns),
                                                    detail="Daily log returns from consecutive observed closes."))
            prov.append(provenance)
            histories[asset] = returns
        return histories[asset]

    benchmark = daily_returns(reference)
    weights, excluded = {}, []
    for holding in sorted(portfolio.holdings, key=lambda h: -(h.value_usd or 0)):
        key, usd = holding.instrument_id, holding.value_usd
        if not holding.priced or usd is None or not isfinite(usd) or usd <= 0:
            reason = "No current USD price."
        elif len(weights) >= MAX_HOLDINGS:
            reason = f"Only the {MAX_HOLDINGS} largest eligible holdings are replayed."
        else:
            try:
                daily = daily_returns(key)
            except ApiError as exc:
                if exc.status_code not in (400, 404, 422, 502, 503):
                    raise
                reason = "Daily price history unavailable."
            else:
                if len(daily.index.intersection(benchmark.index)) >= 60:
                    weights[key] = usd
                    continue
                reason = "Fewer than 60 daily returns overlap the reference."
        excluded.append({"instrumentId": key, "symbol": holding.symbol, "valueUsd": usd, "reason": reason})
    return ModelContext({key: histories[key] for key in dict.fromkeys([reference, *weights])}, {
        **params, "holdingValues": weights, "portfolioValue": portfolio.total_usd, "excludedHoldings": excluded,
    }, range_from, range_to, prov,
        {key: {"unit": "%", "label": "Daily log return"} for key in dict.fromkeys([reference, *weights])})
