"""Bind Solana pool observations to the depth and exit studies."""
from datetime import datetime
from typing import Any

import base58
import pandas as pd
from lattice_contracts.models import CleaningStep, Provenance
from lattice_data.coingecko_client import CoinGeckoAPIError
from lattice_quant.amm import finite, pool_from_mapping
from lattice_quant.registry import ModelContext

from app.provider import ApiError, DataProvider

POOL_STUDIES = {"pool_depth", "exit_liquidity"}


def _mint(address: object) -> str:
    if isinstance(address, str) and 32 <= len(address) <= 44:
        try:
            if len(base58.b58decode(address)) == 32:
                return address
        except ValueError:
            pass
    raise ApiError(400, "invalid_params", "Expected a Solana pool address")


def build_pool_context(provider: DataProvider, study_id: str, params: dict[str, Any],
                       start: datetime, end: datetime, range_from: str, range_to: str) -> ModelContext:
    provenance: list[Provenance] = []
    pools = {}

    def snapshot(address: object, supplied: object, stamp: object, *, needs_quote: bool):
        address = _mint(address)
        if address not in pools:
            endpoint = "/onchain/networks/solana/pools/{address}"
            try:
                response = provider.coingecko_adapter().client.get_with_meta(
                    f"/onchain/networks/solana/pools/{address}", endpoint_template=endpoint,
                )
            except CoinGeckoAPIError as exc:
                raise ApiError(404 if exc.status_code == 404 else 502, "upstream_error", str(exc)) from exc
            data = response.data.get("data") if isinstance(response.data, dict) else None
            if not isinstance(data, dict) or data.get("id") != f"solana_{address}":
                raise ApiError(502, "upstream_error", "CoinGecko did not return the requested Solana pool")
            observed = Provenance(source="coingecko", endpoint=endpoint, fetched_at=response.fetched_at,
                                  as_of=response.fetched_at, sample=provider.fixture_mode)
            pools[address] = (data, observed)
            provenance.append(observed)
        data, observed = pools[address]
        attrs, rel = data.get("attributes", {}), data.get("relationships", {})
        base = rel.get("base_token", {}).get("data", {}).get("id", "").removeprefix("solana_")
        dex = rel.get("dex", {}).get("data", {}).get("id")
        when = pd.Timestamp(stamp if supplied is not None else observed.as_of)
        if pd.isna(when) or when.tz is None or not pd.Timestamp(start) <= when <= pd.Timestamp(end):
            raise ApiError(422, "insufficient_data", "Pool snapshot timestamp is outside the requested range")
        mark_time = pd.Timestamp(observed.as_of)
        if needs_quote and (not pd.Timestamp(start) <= mark_time <= pd.Timestamp(end)
                            or abs(mark_time - when) > pd.Timedelta(minutes=5)):
            raise ApiError(422, "insufficient_data", "Pool state and quote-token mark must be within five minutes")
        state = supplied
        quote_usd = attrs.get("quote_token_price_usd")
        try:
            if needs_quote or state is None:
                quote_usd = finite(quote_usd, "quote_token_price_usd", positive=True)
            if state is None and dex == "raydium-cpmm":
                total = finite(attrs.get("reserve_in_usd"), "reserve_in_usd", positive=True)
                spot = finite(attrs.get("base_token_price_quote_token"), "spot", positive=True)
                base_usd = finite(attrs.get("base_token_price_usd"), "base_token_price_usd", positive=True)
                reserve = total / (base_usd + spot * quote_usd)
                state = {"kind": "constant_product", "base_reserve": reserve, "quote_reserve": reserve * spot,
                         "fee": finite(attrs.get("pool_fee_percentage"), "pool fee percentage") / 100}
            if state is not None:
                pool_from_mapping(state)
                if dex == "raydium-clmm" and state["kind"] != "concentrated":
                    raise ValueError("Raydium CLMM requires concentrated tick ranges")
        except ValueError as exc:
            if supplied is not None:
                raise ApiError(400, "invalid_params", str(exc)) from exc
            state = None
        if state is not None:
            detail = ("Normalized reserves or ticks supplied by the caller, in API base/quote order. "
                      "Exit quotes use a source mark observed within five minutes of the supplied state."
                      if supplied is not None else
                      "Raydium CPMM reserves estimated from reported pool USD value, token marks and spot ratio.")
            provenance.append(Provenance(
                source="derived" if supplied is not None else observed.source,
                endpoint="request:poolState" if supplied is not None else observed.endpoint,
                fetched_at=observed.fetched_at, as_of=when.isoformat(), sample=observed.sample,
                cleaning=[CleaningStep(kind="calendar_align", count=1, detail=detail)],
            ))
        return state, base, quote_usd, max(when, mark_time) if needs_quote else when

    if study_id == "pool_depth":
        state, _, _, when = snapshot(params.get("pool"), params.get("poolState"), params.get("as_of"), needs_quote=False)
        if state is None:
            raise ApiError(422, "insufficient_data", "Pool reserves, fee or active tick ranges are unavailable for depth")
        model_params = {"pool": state, "as_of": when.isoformat(), "impacts": params["impacts"]}
    else:
        holdings = params.get("holdings")
        if not isinstance(holdings, list) or not holdings or len(holdings) > 30:
            raise ApiError(400, "invalid_params", "Provide 1–30 holdings with asset, amount and Solana pool address")
        rows, times = [], []
        for row in holdings:
            if not isinstance(row, dict) or not isinstance(row.get("asset"), str):
                raise ApiError(400, "invalid_params", "Each holding requires an asset identifier")
            state, base, usd, when = snapshot(row.get("pool"), row.get("poolState"), row.get("as_of"), needs_quote=True)
            asset = row["asset"]
            if asset != base:
                instrument, _ = provider.resolve_instrument(asset)
                if instrument.ids.solana_mint != base:
                    raise ApiError(400, "invalid_params", f"{asset} does not match the pool's base token")
            rows.append({"asset": base, "amount": row.get("amount"), "pool": state, "quote_usd": usd})
            times.append(when)
        model_params = {"holdings": rows, "as_of": max(times).isoformat(), "maxImpactPct": params["maxImpactPct"]}
    return ModelContext({}, model_params, range_from, range_to, provenance)
