"""CoinGecko Onchain Solana & Megafilter screening utilities (DA-27, DA-03)."""
from __future__ import annotations

import math
import statistics
from collections.abc import Sequence
from datetime import UTC, datetime
from typing import Any

from lattice_contracts.models import (
    Assumption,
    CleaningStep,
    LensPayload,
    MethodInfo,
    Provenance,
    Range,
    Stat,
    StudyResult,
)

from lattice_data.categories import resolve_tokenized_asset
from lattice_data.cleaning import clean_onchain_pools
from lattice_data.coingecko_client import CoinGeckoAPIError, CoinGeckoClient, format_iso_utc

RWA_STOCK_QUOTE_PRESET = "rwa_stock"


def _parse_float(raw: Any) -> float | None:
    if raw is None or raw == "":
        return None
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return None
    return val if math.isfinite(val) else None


def _parse_iso_utc(raw: Any) -> datetime | None:
    if not isinstance(raw, str) or not raw.strip():
        return None
    text = raw.strip()
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(text)
    except ValueError:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def _strip_network_prefix(raw_id: Any) -> str:
    text = str(raw_id or "").strip()
    if "_" in text:
        return text.split("_", 1)[1]
    return text


def parse_jsonapi_pools(
    payload: Any,
    *,
    now_utc: datetime,
    default_network: str = "solana",
) -> list[dict[str, Any]]:
    """Normalize a CoinGecko Onchain JSON:API pool list payload (`data` + `included`)."""
    if not isinstance(payload, dict):
        return []
    raw_data = payload.get("data")
    if isinstance(raw_data, dict):
        items = [raw_data]
    elif isinstance(raw_data, list):
        items = [row for row in raw_data if isinstance(row, dict)]
    else:
        return []

    tokens_by_id: dict[str, dict[str, Any]] = {}
    dexes_by_id: dict[str, dict[str, Any]] = {}
    for inc in payload.get("included", []) or []:
        if not isinstance(inc, dict):
            continue
        inc_type = str(inc.get("type", ""))
        inc_id = str(inc.get("id", ""))
        attrs = inc.get("attributes") if isinstance(inc.get("attributes"), dict) else {}
        if inc_type == "token" and inc_id:
            tokens_by_id[inc_id] = attrs
        elif inc_type == "dex" and inc_id:
            dexes_by_id[inc_id] = attrs

    pools: list[dict[str, Any]] = []
    for item in items:
        attrs = item.get("attributes") if isinstance(item.get("attributes"), dict) else {}
        rels = item.get("relationships") if isinstance(item.get("relationships"), dict) else {}

        base_rel_id = str(((rels.get("base_token") or {}).get("data") or {}).get("id") or "")
        quote_rel_id = str(((rels.get("quote_token") or {}).get("data") or {}).get("id") or "")
        dex_rel_id = str(((rels.get("dex") or {}).get("data") or {}).get("id") or "")
        net_rel_id = str(
            ((rels.get("network") or {}).get("data") or {}).get("id") or default_network
        )

        base_meta = tokens_by_id.get(base_rel_id, {})
        quote_meta = tokens_by_id.get(quote_rel_id, {})
        dex_meta = dexes_by_id.get(dex_rel_id, {})

        base_addr = str(base_meta.get("address") or _strip_network_prefix(base_rel_id))
        quote_addr = str(quote_meta.get("address") or _strip_network_prefix(quote_rel_id))

        name = str(attrs.get("name") or "")
        name_parts = [p.strip() for p in name.split("/", 1)] if "/" in name else [name, ""]
        base_symbol = str(base_meta.get("symbol") or name_parts[0] or "")
        quote_symbol = str(
            quote_meta.get("symbol") or (name_parts[1] if len(name_parts) > 1 else "")
        )

        base_rwa = resolve_tokenized_asset(
            solana_mint=base_addr,
            coingecko_coin_id=base_meta.get("coingecko_coin_id"),
            symbol=base_symbol,
        )
        quote_rwa = resolve_tokenized_asset(
            solana_mint=quote_addr,
            coingecko_coin_id=quote_meta.get("coingecko_coin_id"),
            symbol=quote_symbol,
        )

        vol_obj = attrs.get("volume_usd") if isinstance(attrs.get("volume_usd"), dict) else {}
        tx_obj = attrs.get("transactions") if isinstance(attrs.get("transactions"), dict) else {}
        tx_h24 = tx_obj.get("h24") if isinstance(tx_obj.get("h24"), dict) else {}
        buys_24h = int(tx_h24.get("buys") or 0)
        sells_24h = int(tx_h24.get("sells") or 0)

        created_raw = attrs.get("pool_created_at")
        created_dt = _parse_iso_utc(created_raw)
        age_hours: float | None = None
        if created_dt is not None:
            age_hours = round(max(0.0, (now_utc - created_dt).total_seconds() / 3600.0), 2)

        # Trap heuristic: active buying with zero sells in 24h indicates an unsellable honeypot
        tx_trap = buys_24h >= 25 and sells_24h == 0

        pools.append(
            {
                "address": str(attrs.get("address") or _strip_network_prefix(item.get("id"))),
                "name": name,
                "network": net_rel_id,
                "dex_id": dex_rel_id,
                "dex_name": str(dex_meta.get("name") or dex_rel_id),
                "base_token_address": base_addr,
                "base_symbol": base_symbol,
                "base_name": str(base_meta.get("name") or base_symbol),
                "base_coingecko_id": base_meta.get("coingecko_coin_id"),
                "base_rwa_instrument_id": base_rwa.instrument_id if base_rwa else None,
                "quote_token_address": quote_addr,
                "quote_symbol": quote_symbol,
                "quote_name": str(quote_meta.get("name") or quote_symbol),
                "quote_coingecko_id": quote_meta.get("coingecko_coin_id"),
                "quote_rwa_instrument_id": quote_rwa.instrument_id if quote_rwa else None,
                "quote_underlying": quote_rwa.underlying if quote_rwa else None,
                "base_token_price_usd": _parse_float(
                    attrs.get("base_token_price_usd") or attrs.get("coin_price_usd")
                ),
                "quote_token_price_usd": _parse_float(attrs.get("quote_token_price_usd")),
                "reserve_in_usd": _parse_float(attrs.get("reserve_in_usd")) or 0.0,
                "volume_24h_usd": _parse_float(vol_obj.get("h24")) or 0.0,
                "fdv_usd": _parse_float(attrs.get("fdv_usd")),
                "market_cap_usd": _parse_float(attrs.get("market_cap_usd")),
                "pool_created_at": format_iso_utc(created_dt) if created_dt else None,
                "age_hours": age_hours,
                "buys_24h": buys_24h,
                "sells_24h": sells_24h,
                "is_honeypot": tx_trap,
                "honeypot_status": "honeypot" if tx_trap else "unknown",
                "gt_score": _parse_float(attrs.get("gt_score")),
                "top_10_holder_pct": None,
                "freeze_authority": None,
                "mint_authority": None,
            }
        )

    return pools


def _enrich_solana_token_security(
    client: CoinGeckoClient,
    pools: list[dict[str, Any]],
    *,
    max_tokens: int,
) -> None:
    if max_tokens <= 0:
        return
    seen_addrs: dict[str, dict[str, Any]] = {}
    for pool in pools:
        if pool.get("network") != "solana":
            continue
        addr = str(pool.get("base_token_address") or "").strip()
        if not addr:
            continue
        if addr not in seen_addrs:
            if len(seen_addrs) >= max_tokens:
                continue
            try:
                info = client.get(
                    f"/onchain/networks/solana/tokens/{addr}/info",
                    endpoint_template="/onchain/networks/solana/tokens/{address}/info",
                )
            except CoinGeckoAPIError:
                seen_addrs[addr] = {}
            else:
                data_obj = info.get("data") if isinstance(info, dict) else {}
                attrs = (
                    data_obj.get("attributes")
                    if isinstance(data_obj, dict) and isinstance(data_obj.get("attributes"), dict)
                    else {}
                )
                seen_addrs[addr] = attrs

        sec = seen_addrs.get(addr) or {}
        if not sec:
            continue
        raw_hp = sec.get("is_honeypot")
        if raw_hp is True or str(raw_hp).strip().lower() in ("yes", "true", "honeypot"):
            pool["is_honeypot"] = True
            pool["honeypot_status"] = "honeypot"
        elif raw_hp is False or str(raw_hp).strip().lower() in ("no", "false"):
            if not pool["is_honeypot"]:
                pool["honeypot_status"] = "clear"

        gt_val = _parse_float(sec.get("gt_score"))
        if gt_val is not None:
            pool["gt_score"] = round(gt_val, 2)

        holders = sec.get("holders") if isinstance(sec.get("holders"), dict) else {}
        dist = (
            holders.get("distribution_percentage")
            if isinstance(holders.get("distribution_percentage"), dict)
            else {}
        )
        top10 = _parse_float(dist.get("top_10"))
        if top10 is not None:
            pool["top_10_holder_pct"] = round(top10, 2)

        pool["freeze_authority"] = sec.get("freeze_authority")
        pool["mint_authority"] = sec.get("mint_authority")


def megafilter_pools(
    client: CoinGeckoClient,
    *,
    networks: str = "solana",
    min_liquidity_usd: float | None = 10_000.0,
    min_age_hours: float | None = None,
    max_age_hours: float | None = None,
    max_top10_pct: float | None = None,
    exclude_honeypots: bool = True,
    quote_token_preset: str | None = None,
    checks: Sequence[str] | None = None,
    sort: str = "h24_volume_usd_desc",
    page: int = 1,
    enrich_token_limit: int = 5,
    now_utc: datetime | None = None,
) -> tuple[list[dict[str, Any]], Provenance]:
    """Query CoinGecko /onchain/pools/megafilter with honeypot & RWA-quote screening (DA-27)."""
    ref_now = (now_utc or datetime.now(UTC)).astimezone(UTC)

    check_list: list[str] = [c.strip() for c in (checks or ()) if c.strip()]
    if exclude_honeypots and "no_honeypot" not in check_list:
        check_list.insert(0, "no_honeypot")

    params: dict[str, Any] = {
        "networks": networks,
        "include": "base_token,quote_token,dex",
        "sort": sort,
    }
    if page > 1:
        params["page"] = page
    if check_list:
        params["checks"] = ",".join(check_list)
        if "no_honeypot" in check_list and "solana" in {
            n.strip().lower() for n in networks.split(",")
        }:
            # GoPlus EVM bytecode honeypot flags mark Solana SPL tokens as unknown;
            # include unknown at the query layer and verify SPL token security locally.
            params["include_unknown_honeypot_tokens"] = "true"

    if quote_token_preset:
        params["quote_token_preset"] = quote_token_preset
    if min_liquidity_usd is not None and min_liquidity_usd > 0 and not quote_token_preset:
        params["reserve_in_usd_min"] = int(min_liquidity_usd) if float(min_liquidity_usd).is_integer() else min_liquidity_usd
    if min_age_hours is not None and min_age_hours > 0:
        params["pool_created_hour_min"] = min_age_hours
    if max_age_hours is not None and max_age_hours > 0:
        params["pool_created_hour_max"] = max_age_hours

    resp = client.get_with_meta(
        "/onchain/pools/megafilter",
        params=params,
        endpoint_template="/onchain/pools/megafilter",
    )

    pools = parse_jsonapi_pools(resp.data, now_utc=ref_now, default_network=networks.split(",")[0])
    if enrich_token_limit > 0 and (exclude_honeypots or max_top10_pct is not None):
        _enrich_solana_token_security(client, pools, max_tokens=enrich_token_limit)

    effective_min_liq = float(min_liquidity_usd) if min_liquidity_usd is not None else 0.0
    cleaned, steps = clean_onchain_pools(
        pools,
        min_liquidity_usd=effective_min_liq,
        exclude_honeypots=exclude_honeypots,
    )

    if min_age_hours is not None and min_age_hours > 0:
        age_kept: list[dict[str, Any]] = []
        young_dropped = 0
        for p in cleaned:
            age = p.get("age_hours")
            if age is not None and float(age) < min_age_hours:
                young_dropped += 1
            else:
                age_kept.append(p)
        cleaned = age_kept
        if young_dropped > 0:
            steps.append(
                CleaningStep(
                    kind="thin_pool_filter",
                    count=young_dropped,
                    detail=f"Excluded {young_dropped} pool(s) younger than {min_age_hours:.1f} hours.",
                )
            )

    if max_top10_pct is not None and max_top10_pct > 0:
        holder_kept: list[dict[str, Any]] = []
        conc_dropped = 0
        for p in cleaned:
            t10 = p.get("top_10_holder_pct")
            if t10 is not None and float(t10) > max_top10_pct:
                conc_dropped += 1
            else:
                holder_kept.append(p)
        cleaned = holder_kept
        if conc_dropped > 0:
            steps.append(
                CleaningStep(
                    kind="thin_pool_filter",
                    count=conc_dropped,
                    detail=(
                        f"Excluded {conc_dropped} pool(s) with top-10 holder share "
                        f"above {max_top10_pct:.1f}%."
                    ),
                )
            )

    prov = Provenance(
        source="coingecko",
        endpoint="/onchain/pools/megafilter",
        fetched_at=resp.fetched_at,
        as_of=resp.fetched_at,
        cleaning=steps,
        sample=False,
    )
    return cleaned, prov


def build_onchain_screen_study(
    pools: Sequence[dict[str, Any]],
    provenance: Provenance,
    *,
    min_liquidity_usd: float | None = None,
    min_age_hours: float | None = None,
    max_top10_pct: float | None = None,
    exclude_honeypots: bool = True,
    quote_token_preset: str | None = None,
) -> StudyResult:
    """Format screened megafilter pools into a contract-valid table lens StudyResult."""
    columns = [
        "Pool",
        "DEX",
        "Liquidity (USD)",
        "24h Volume (USD)",
        "Age (h)",
        "Top 10 (%)",
        "GT Score",
        "Quote RWA",
    ]
    rows: list[list[str | float | None]] = [
        [
            str(p.get("name") or p.get("address") or ""),
            str(p.get("dex_name") or p.get("dex_id") or ""),
            round(float(p.get("reserve_in_usd") or 0.0), 2),
            round(float(p.get("volume_24h_usd") or 0.0), 2),
            p.get("age_hours"),
            p.get("top_10_holder_pct"),
            p.get("gt_score"),
            p.get("quote_underlying") or p.get("quote_rwa_instrument_id"),
        ]
        for p in pools
    ]

    liqs = [float(p.get("reserve_in_usd") or 0.0) for p in pools]
    median_liq = round(float(statistics.median(liqs)), 2) if liqs else 0.0

    params: dict[str, str | float] = {"excludeHoneypots": "true" if exclude_honeypots else "false"}
    if min_liquidity_usd is not None:
        params["minLiquidityUsd"] = float(min_liquidity_usd)
    if min_age_hours is not None:
        params["minAgeHours"] = float(min_age_hours)
    if max_top10_pct is not None:
        params["maxTop10Pct"] = float(max_top10_pct)
    if quote_token_preset:
        params["quoteTokenPreset"] = quote_token_preset

    title = (
        "Solana RWA-stock quote pools (megafilter)"
        if quote_token_preset == RWA_STOCK_QUOTE_PRESET
        else "Solana DEX pool screen (megafilter)"
    )

    return StudyResult(
        study_id="onchain_screen",
        params=params,
        range=Range(from_=provenance.fetched_at, to=provenance.fetched_at),
        verdict="passes" if pools else "not_significant",
        stats=[
            Stat(name="Pools passing screen", value=float(len(pools))),
            Stat(name="Median liquidity (USD)", value=median_liq),
        ],
        payload=LensPayload(
            kind="lens",
            lens="table",
            title=title,
            data={"columns": columns, "rows": rows},
        ),
        method=MethodInfo(
            model="onchain_screen",
            version="0.1.0",
            assumptions=[
                Assumption(
                    name="honeypot exclusion",
                    ok=exclude_honeypots,
                    detail=(
                        "CoinGecko megafilter no_honeypot check combined with SPL token info "
                        "and 24h sell-flow verification."
                        if exclude_honeypots
                        else "Honeypot exclusion disabled by caller."
                    ),
                )
            ],
        ),
        provenance=[provenance],
    )
