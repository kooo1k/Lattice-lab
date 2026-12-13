"""Bind Solana pool observations to the depth and exit studies."""
from datetime import datetime
from typing import Any

import base58
import pandas as pd
from lattice_contracts.models import CleaningStep, Provenance
from lattice_data.coingecko_client import CoinGeckoAPIError
from lattice_quant.amm import ConstantProduct, finite, pool_from_mapping
from lattice_quant.helpers import ObservationShortfall
from lattice_quant.registry import ModelContext

from app.provider import ApiError, DataProvider

POOL_STUDIES = {"pool_depth", "exit_liquidity", "execution_cost"}
POOL_ENDPOINT = "/onchain/networks/solana/pools/{address}"
TRADES_ENDPOINT = POOL_ENDPOINT + "/trades"


class MissingActiveTicks(ObservationShortfall):
    def __init__(self, provenance: Provenance) -> None:
        super().__init__("The pool snapshot lacks active tick ranges needed to estimate depth.", 0, 1)
        self.provenance = provenance


def _mint(address: object) -> str:
    if isinstance(address, str) and 32 <= len(address) <= 44:
        try:
            if len(base58.b58decode(address)) == 32:
                return address
        except ValueError:
            pass
    raise ApiError(400, "invalid_params", "Expected a Solana pool address")


def _pool_response(provider: DataProvider, address: str, endpoint: str):
    try:
        return provider.coingecko_adapter().client.get_with_meta(endpoint.format(address=address),
                                                                 endpoint_template=endpoint)
    except CoinGeckoAPIError as exc:
        raise ApiError(404 if exc.status_code == 404 else 502, "upstream_error", str(exc)) from exc


def _market_pool(provider: DataProvider, address: str) -> tuple[dict, Provenance]:
    response = _pool_response(provider, address, POOL_ENDPOINT)
    data = response.data.get("data") if isinstance(response.data, dict) else None
    if not isinstance(data, dict) or data.get("id") != f"solana_{address}":
        raise ApiError(502, "upstream_error", "CoinGecko did not return the requested Solana pool")
    return data, Provenance(source="coingecko", endpoint=POOL_ENDPOINT, fetched_at=response.fetched_at,
                            as_of=response.fetched_at, sample=provider.fixture_mode)


def _trades(provider: DataProvider, address: str, base: str, start: pd.Timestamp, cutoff: pd.Timestamp):
    response = _pool_response(provider, address, TRADES_ENDPOINT)
    rows, seen, tied = {}, set(), set()
    data = response.data.get("data", []) if isinstance(response.data, dict) else []
    for row in data:
        if not isinstance(row, dict) or row.get("id") in seen:
            continue
        attrs = row.get("attributes", {})
        if not isinstance(attrs, dict) or attrs.get("is_anomalous") is True:
            continue
        try:
            date = pd.Timestamp(attrs["block_timestamp"])
            if pd.isna(date) or date.tz is None or not start <= date <= cutoff:
                continue
            if attrs.get("from_token_address") == base:
                side, field = -1, "price_from_in_usd"
            elif attrs.get("to_token_address") == base:
                side, field = 1, "price_to_in_usd"
            else:
                continue
            point = [finite(attrs["volume_in_usd"], "trade size", positive=True),
                     finite(attrs[field], "base token price", positive=True), side]
        except (KeyError, TypeError, ValueError):
            continue
        seen.add(row.get("id"))
        if date in rows:
            tied.add(date)
        rows[date] = point
    ordered = sorted(rows.keys() - tied)
    source = Provenance(source="coingecko", endpoint=TRADES_ENDPOINT, fetched_at=response.fetched_at,
                        as_of=(ordered[-1] if ordered else cutoff).isoformat(), sample=provider.fixture_mode,
                        cleaning=[CleaningStep(kind="calendar_align", count=len(ordered),
                                               detail="Ordered base-token trades by observed time. Excluded invalid, "
                                                      "anomalous, duplicate, ambiguous and out-of-range trades.")])
    return [rows[date] for date in ordered], source


def execution_inputs(provider: DataProvider, params: dict[str, Any], start: datetime,
                     end: datetime) -> tuple[dict[str, Any], list[Provenance]]:
    y = str(params.get("y", ""))
    address = _mint(params.get("pool"))
    fee_source = []
    if params.get("poolState") is None and "feeBps" not in params:
        quote = provider.resolve_pool_fee(address)
        params = {**params, "feeKnown": quote.fee_known, "feeBps": quote.fee_bps,
                  "feeReason": quote.reason, "feeAsOf": quote.provenance.as_of if quote.provenance else None}
        if quote.provenance is not None:
            fee_source.append(quote.provenance)
    try:
        # A later observation can price an explicitly labelled weekend scenario.
        # Its timestamp still prevents it from serving as a historical calibration.
        weekly = y.endswith("_monday_gap")
        cost, sources = _observed_execution_inputs(provider, params, start, end, weekend_scenario=weekly)
        return cost, sources + fee_source
    except ApiError as exc:
        if not y.endswith("_monday_gap") or exc.status_code not in (404, 422, 502):
            raise
        # A weekend backtest can run an explicitly labelled fixed-cost scenario without pool data.
        inst, _ = provider.resolve_instrument(y.removesuffix("_monday_gap"))
        try:
            state = pool_from_mapping(params["poolState"]) if params.get("poolState") is not None else None
            fee = _execution_fee(params, state.fee if state is not None else None)
        except ValueError as exc:
            raise ApiError(422, "insufficient_data", str(exc)) from exc
        return {"pool": address, "base": inst.ids.solana_mint, **fee}, fee_source


def _execution_fee(params: dict, supplied_fee: float | None) -> dict:
    fee = supplied_fee
    if fee is None and params.get("feeKnown") is not False and params.get("feeBps") is not None:
        fee = finite(params["feeBps"], "feeBps") / 10_000
    return {"fee": fee, "feeBps": None if fee is None else fee * 10_000, "feeKnown": fee is not None,
            "feeReason": params.get("feeReason") if fee is None else None,
            "feeAsOf": params.get("feeAsOf") if supplied_fee is None else None}


def _observed_execution_inputs(provider: DataProvider, params: dict[str, Any], start: datetime,
                               end: datetime, *, weekend_scenario: bool = False
                               ) -> tuple[dict[str, Any], list[Provenance]]:
    address = _mint(params.get("pool"))
    data, market = _market_pool(provider, address)
    cutoff = pd.Timestamp(market.as_of)
    if cutoff < pd.Timestamp(start) or (not weekend_scenario and cutoff > pd.Timestamp(end)):
        raise ApiError(422, "insufficient_data", "The observed pool reserves are outside the requested range")
    attrs, rel = data.get("attributes", {}), data.get("relationships", {})
    base = rel.get("base_token", {}).get("data", {}).get("id", "").removeprefix("solana_")
    dex = rel.get("dex", {}).get("data", {}).get("id", "")
    supplied = params.get("poolState")
    try:
        state = pool_from_mapping(supplied) if supplied is not None else None
        if isinstance(state, ConstantProduct) and "clmm" in dex:
            raise ValueError("A concentrated pool requires a trade-based estimate")
        fee = _execution_fee(params, state.fee if state is not None else None)
        if isinstance(state, ConstantProduct):
            stamp = pd.Timestamp(params.get("as_of"))
            if pd.isna(stamp) or stamp.tz is None or abs(cutoff - stamp) > pd.Timedelta(minutes=5):
                raise ValueError("Supplied reserves and the source quote mark must be observed within five minutes")
            mark = finite(attrs.get("quote_token_price_usd"), "quote-token USD price", positive=True)
            reserve, reserve_source, kind = state.quote_reserve * mark, "supplied", "constant_product"
            cutoff = max(stamp, cutoff)
        elif dex == "raydium-cpmm":
            total = finite(attrs.get("reserve_in_usd"), "pool USD liquidity", positive=True)
            spot = finite(attrs.get("base_token_price_quote_token"), "pool spot", positive=True)
            base_usd = finite(attrs.get("base_token_price_usd"), "base price", positive=True)
            quote_usd = finite(attrs.get("quote_token_price_usd"), "quote price", positive=True)
            reserve = total * spot * quote_usd / (base_usd + spot * quote_usd)
            reserve_source, kind = "inferred from reported pool liquidity and marks", "constant_product"
        elif state is not None or "clmm" in dex or "orca" in dex or params.get("poolKind") == "concentrated":
            reserve = finite(attrs.get("reserve_in_usd"), "pool USD liquidity", positive=True) / 2
            reserve_source, kind = "half of reported liquidity for a full-range scenario", "concentrated"
        else:
            raise ValueError("Pool type is unavailable; specify the pool's normalized reserves or concentrated type")
    except ValueError as exc:
        raise ApiError(422, "insufficient_data", str(exc)) from exc
    if not weekend_scenario and cutoff > pd.Timestamp(end):
        raise ApiError(422, "insufficient_data", "The supplied reserves are after the requested end")
    fee_as_of = pd.Timestamp(fee["feeAsOf"])
    as_of = max(cutoff, fee_as_of) if not pd.isna(fee_as_of) else cutoff
    result = {"kind": kind, "pool": address, "reserveUsd": reserve, **fee,
              "reserveSource": reserve_source, "asOf": as_of.isoformat(),
              "impactAsOf": cutoff.isoformat(), "base": base}
    provenance = [market]
    if kind == "concentrated":
        try:
            result["trades"], source = _trades(provider, address, base, pd.Timestamp(start), cutoff)
        except ApiError as exc:
            if not weekend_scenario or exc.status_code not in (404, 422, 502):
                raise
        else:
            provenance.append(source)
    return result, provenance


def build_pool_context(provider: DataProvider, study_id: str, params: dict[str, Any],
                       start: datetime, end: datetime, range_from: str, range_to: str) -> ModelContext:
    if study_id == "execution_cost":
        data, provenance = _observed_execution_inputs(provider, params, start, end)
        return ModelContext({}, {"executionCost": data, "notionalUsd": params["notionalUsd"]},
                            range_from, range_to, provenance)
    provenance: list[Provenance] = []
    pools = {}

    def snapshot(address: object, supplied: object, stamp: object, *, needs_quote: bool):
        address = _mint(address)
        if address not in pools:
            data, observed = _market_pool(provider, address)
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
        if state is None and study_id == "pool_depth" and dex and ("clmm" in dex or "orca" in dex):
            raise MissingActiveTicks(observed)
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
