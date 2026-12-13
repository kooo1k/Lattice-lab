"""Point-in-time perpetual derivatives snapshot via CoinGecko `/derivatives`.

Aggregates funding rate (normalized to percent per 8 hours), open interest, and
basis for BTC, ETH, and SOL perpetual contracts using an open-interest-weighted
mean across a named list of major venues (Binance, OKX, Bybit, Deribit, CME
where present, Bitget, Hyperliquid). Non-major venues are returned in per-venue
rows marked `includedInAggregate: false`.

Explicitly labelled as a point-in-time snapshot (no history, no statistical
inference).
"""
from __future__ import annotations

import math
from typing import Any

from lattice_contracts.models import CleaningStep, Provenance

DERIVATIVES_ASSETS: tuple[tuple[str, str], ...] = (
    ("BTC", "btc"),
    ("ETH", "eth"),
    ("SOL", "sol"),
)

# Named major-venue allowlist for the open-interest-weighted aggregate.
# Each entry maps canonical display name -> lowercase substring matchers on CoinGecko's `market`.
MAJOR_VENUES: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("Binance", ("binance",)),
    ("OKX", ("okx",)),
    ("Bybit", ("bybit",)),
    ("Deribit", ("deribit",)),
    ("CME", ("cme",)),
    ("Bitget", ("bitget",)),
    ("Hyperliquid", ("hyperliquid",)),
)
MAJOR_VENUE_NAMES: tuple[str, ...] = tuple(name for name, _ in MAJOR_VENUES)

# Venue funding settlement intervals in hours for venues that differ from the standard 8h cadence.
# Verified empirically against native venue APIs and CoinGecko `/derivatives`:
# - Binance, OKX, Bybit, Deribit, Bitget: CoinGecko returns percent per 8h (8h interval).
# - Hyperliquid: CoinGecko returns percent per 1h (1h interval); multiply by 8 to normalize to % per 8h.
STANDARD_FUNDING_INTERVAL_HOURS = 8
_VENUE_FUNDING_INTERVAL_HOURS: dict[str, int] = {
    "hyperliquid": 1,
}

AGGREGATION_METHOD = "open_interest_weighted"
AGGREGATION_DETAIL = (
    "Open-interest-weighted average of fundingRate (percent per 8 hours) and basis (percent) "
    "across major venues (Binance, OKX, Bybit, Deribit, CME where present, Bitget, Hyperliquid); "
    "openInterestUsd is the sum across those included venues. Other venues are listed in per-venue "
    "rows and excluded from the aggregate."
)


def _finite_float(value: Any) -> float | None:
    if value is None or value == "":
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) else None


def _match_major_venue(market_name: str) -> str | None:
    lower = market_name.strip().lower()
    for canonical, needles in MAJOR_VENUES:
        if any(needle in lower for needle in needles):
            return canonical
    return None


def _funding_interval_hours(market_name: str) -> int:
    lower = market_name.strip().lower()
    for needle, hours in _VENUE_FUNDING_INTERVAL_HOURS.items():
        if needle in lower:
            return hours
    return STANDARD_FUNDING_INTERVAL_HOURS


def build_derivatives_snapshot(
    rows: list[dict[str, Any]],
    *,
    fetched_at: str,
    sample: bool = False,
    top_venues: int | None = None,
) -> dict[str, Any]:
    """Aggregate CoinGecko `/derivatives` perpetual tickers for BTC, ETH, and SOL.

    - Normalizes `fundingRate` to **percent per 8 hours** across all venues,
      recording `fundingIntervalHours` (and `rawFundingRate` + `fundingIntervalNote`
      whenever a venue's native interval differs from 8 hours, e.g. Hyperliquid 1h).
    - Computes an open-interest-weighted aggregate restricted to `MAJOR_VENUES`.
    - Returns all per-venue rows (with non-major venues marked `includedInAggregate: false`).
    """
    per_asset: list[dict[str, Any]] = []
    skipped_invalid = 0
    total_matched = 0

    for symbol, instrument_id in DERIVATIVES_ASSETS:
        by_venue: dict[str, list[dict[str, Any]]] = {}
        for row in rows:
            if not isinstance(row, dict):
                continue
            if str(row.get("contract_type") or "").lower() != "perpetual":
                continue
            if str(row.get("index_id") or "").upper() != symbol:
                continue
            venue = str(row.get("market") or "").strip()
            oi = _finite_float(row.get("open_interest"))
            if not venue or oi is None or oi <= 0.0:
                skipped_invalid += 1
                continue
            total_matched += 1
            by_venue.setdefault(venue, []).append(row)

        venue_summaries: list[dict[str, Any]] = []
        for venue, contracts in by_venue.items():
            contracts_sorted = sorted(
                contracts,
                key=lambda r: _finite_float(r.get("open_interest")) or 0.0,
                reverse=True,
            )
            venue_oi = sum(_finite_float(r.get("open_interest")) or 0.0 for r in contracts_sorted)
            venue_vol = sum(_finite_float(r.get("volume_24h")) or 0.0 for r in contracts_sorted)
            interval_h = _funding_interval_hours(venue)
            scale_to_8h = STANDARD_FUNDING_INTERVAL_HOURS / float(interval_h)

            raw_fr_num, raw_fr_den = 0.0, 0.0
            bs_num, bs_den = 0.0, 0.0
            for c in contracts_sorted:
                c_oi = _finite_float(c.get("open_interest")) or 0.0
                c_fr = _finite_float(c.get("funding_rate"))
                c_bs = _finite_float(c.get("basis"))
                if c_fr is not None:
                    raw_fr_num += c_fr * c_oi
                    raw_fr_den += c_oi
                if c_bs is not None:
                    bs_num += c_bs * c_oi
                    bs_den += c_oi

            raw_fr = (raw_fr_num / raw_fr_den) if raw_fr_den > 0 else None
            norm_fr = round(raw_fr * scale_to_8h, 6) if raw_fr is not None else None
            norm_bs = round(bs_num / bs_den, 6) if bs_den > 0 else None

            major_name = _match_major_venue(venue)
            included = major_name is not None
            primary = contracts_sorted[0]
            entry: dict[str, Any] = {
                "venue": venue,
                "majorVenue": major_name,
                "symbol": str(primary.get("symbol") or ""),
                "contractCount": len(contracts_sorted),
                "openInterestUsd": round(venue_oi, 2),
                "fundingRate": norm_fr,
                "fundingIntervalHours": interval_h,
                "basis": norm_bs,
                "volume24hUsd": round(venue_vol, 2),
                "price": _finite_float(primary.get("price")),
                "includedInAggregate": included,
            }
            if interval_h != STANDARD_FUNDING_INTERVAL_HOURS:
                entry["rawFundingRate"] = round(raw_fr, 6) if raw_fr is not None else None
                entry["fundingIntervalNote"] = (
                    f"Venue settles every {interval_h}h; scaled by {scale_to_8h:g}x "
                    f"from raw {interval_h}h rate to percent per 8h."
                )
            if not included:
                entry["exclusionReason"] = "Outside major-venue aggregate list"
            venue_summaries.append(entry)

        venue_summaries.sort(key=lambda item: float(item["openInterestUsd"]), reverse=True)
        included_rows = [v for v in venue_summaries if v["includedInAggregate"]]
        if top_venues is not None:
            # Optional cap only trims non-major display rows if requested; major venues always stay in aggregate.
            excluded_rows = [v for v in venue_summaries if not v["includedInAggregate"]][: max(0, top_venues)]
            displayed_rows = sorted(
                included_rows + excluded_rows,
                key=lambda item: float(item["openInterestUsd"]),
                reverse=True,
            )
        else:
            displayed_rows = venue_summaries

        total_oi = sum(float(v["openInterestUsd"]) for v in included_rows)
        agg_fr_num = sum(
            float(v["fundingRate"]) * float(v["openInterestUsd"])
            for v in included_rows
            if v["fundingRate"] is not None
        )
        agg_fr_den = sum(
            float(v["openInterestUsd"]) for v in included_rows if v["fundingRate"] is not None
        )
        agg_bs_num = sum(
            float(v["basis"]) * float(v["openInterestUsd"])
            for v in included_rows
            if v["basis"] is not None
        )
        agg_bs_den = sum(
            float(v["openInterestUsd"]) for v in included_rows if v["basis"] is not None
        )

        per_asset.append(
            {
                "asset": symbol,
                "instrumentId": instrument_id,
                "contractType": "perpetual",
                "aggregationMethod": AGGREGATION_METHOD,
                "openInterestUsd": round(total_oi, 2),
                "fundingRate": round(agg_fr_num / agg_fr_den, 6) if agg_fr_den > 0 else None,
                "basis": round(agg_bs_num / agg_bs_den, 6) if agg_bs_den > 0 else None,
                "units": {
                    "fundingRate": "percent_per_8h",
                    "basis": "percent",
                    "openInterestUsd": "usd",
                },
                "venuesUsed": [v["venue"] for v in included_rows],
                "excludedVenues": [v["venue"] for v in displayed_rows if not v["includedInAggregate"]],
                "venues": displayed_rows,
            }
        )

    cleaning = [
        CleaningStep(
            kind="thin_pool_filter",
            count=skipped_invalid,
            detail=(
                f"Aggregated {total_matched} unexpired BTC/ETH/SOL perpetual contracts; "
                f"open-interest-weighted aggregate restricted to major venues "
                f"({', '.join(MAJOR_VENUE_NAMES)}); funding rates normalized to percent per 8h "
                f"(Hyperliquid 1h rate scaled 8x); skipped {skipped_invalid} rows with missing "
                "venue or non-positive open interest."
            ),
        )
    ]
    provenance = Provenance(
        source="coingecko",
        endpoint="/derivatives?include_tickers=unexpired",
        fetched_at=fetched_at,
        as_of=fetched_at,
        sample=sample,
        cleaning=cleaning,
    )
    return {
        "snapshot": True,
        "snapshotKind": "point_in_time",
        "label": "Point-in-time perpetual derivatives snapshot (no history, no statistics)",
        "aggregationMethod": AGGREGATION_METHOD,
        "aggregationDetail": AGGREGATION_DETAIL,
        "majorVenues": list(MAJOR_VENUE_NAMES),
        "fundingRateUnit": "percent_per_8h",
        "fetchedAt": fetched_at,
        "assets": per_asset,
        "provenance": provenance.model_dump(by_alias=True, exclude_none=True),
    }
