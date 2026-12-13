"""Point-in-time perpetual derivatives snapshot via CoinGecko `/derivatives`.

Aggregates funding rate, open interest, and basis for BTC, ETH, and SOL
perpetual contracts across the largest venues by open interest. Explicitly
labelled as a point-in-time snapshot (no history, no statistical inference).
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
DEFAULT_TOP_VENUES = 5


def _finite_float(value: Any) -> float | None:
    if value is None or value == "":
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    return num if math.isfinite(num) else None


def build_derivatives_snapshot(
    rows: list[dict[str, Any]],
    *,
    fetched_at: str,
    sample: bool = False,
    top_venues: int = DEFAULT_TOP_VENUES,
) -> dict[str, Any]:
    """Aggregate CoinGecko `/derivatives` perpetual tickers for BTC, ETH, and SOL."""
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
            # Sort contracts within a venue by open interest so the primary symbol is listed first.
            contracts_sorted = sorted(
                contracts,
                key=lambda r: _finite_float(r.get("open_interest")) or 0.0,
                reverse=True,
            )
            venue_oi = sum(_finite_float(r.get("open_interest")) or 0.0 for r in contracts_sorted)
            venue_vol = sum(_finite_float(r.get("volume_24h")) or 0.0 for r in contracts_sorted)
            fr_num, fr_den = 0.0, 0.0
            bs_num, bs_den = 0.0, 0.0
            for c in contracts_sorted:
                c_oi = _finite_float(c.get("open_interest")) or 0.0
                c_fr = _finite_float(c.get("funding_rate"))
                c_bs = _finite_float(c.get("basis"))
                if c_fr is not None:
                    fr_num += c_fr * c_oi
                    fr_den += c_oi
                if c_bs is not None:
                    bs_num += c_bs * c_oi
                    bs_den += c_oi
            primary = contracts_sorted[0]
            venue_summaries.append(
                {
                    "venue": venue,
                    "symbol": str(primary.get("symbol") or ""),
                    "contractCount": len(contracts_sorted),
                    "openInterestUsd": round(venue_oi, 2),
                    "fundingRate": round(fr_num / fr_den, 6) if fr_den > 0 else None,
                    "basis": round(bs_num / bs_den, 6) if bs_den > 0 else None,
                    "volume24hUsd": round(venue_vol, 2),
                    "price": _finite_float(primary.get("price")),
                }
            )

        venue_summaries.sort(key=lambda item: float(item["openInterestUsd"]), reverse=True)
        selected = venue_summaries[: max(1, top_venues)]

        total_oi = sum(float(v["openInterestUsd"]) for v in selected)
        agg_fr_num = sum(
            float(v["fundingRate"]) * float(v["openInterestUsd"])
            for v in selected
            if v["fundingRate"] is not None
        )
        agg_fr_den = sum(
            float(v["openInterestUsd"]) for v in selected if v["fundingRate"] is not None
        )
        agg_bs_num = sum(
            float(v["basis"]) * float(v["openInterestUsd"])
            for v in selected
            if v["basis"] is not None
        )
        agg_bs_den = sum(
            float(v["openInterestUsd"]) for v in selected if v["basis"] is not None
        )

        per_asset.append(
            {
                "asset": symbol,
                "instrumentId": instrument_id,
                "contractType": "perpetual",
                "openInterestUsd": round(total_oi, 2),
                "fundingRate": round(agg_fr_num / agg_fr_den, 6) if agg_fr_den > 0 else None,
                "basis": round(agg_bs_num / agg_bs_den, 6) if agg_bs_den > 0 else None,
                "units": {
                    "fundingRate": "percent_per_interval",
                    "basis": "percent",
                    "openInterestUsd": "usd",
                },
                "venuesUsed": [v["venue"] for v in selected],
                "venues": selected,
            }
        )

    cleaning = [
        CleaningStep(
            kind="thin_pool_filter",
            count=skipped_invalid,
            detail=(
                f"Aggregated {total_matched} unexpired BTC/ETH/SOL perpetual contracts across the "
                f"top {top_venues} venues by open interest; skipped {skipped_invalid} rows with "
                "missing venue or non-positive open interest."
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
        "fetchedAt": fetched_at,
        "assets": per_asset,
        "provenance": provenance.model_dump(by_alias=True, exclude_none=True),
    }
