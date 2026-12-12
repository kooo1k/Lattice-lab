"""CoinGecko Onchain Solana & Megafilter screening utilities (DA-27, DA-03)."""
from __future__ import annotations

import math
import statistics
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal

from lattice_contracts.models import (
    Assumption,
    CleaningStep,
    FieldName,
    Freq,
    Instrument,
    LensPayload,
    MethodInfo,
    Point,
    Provenance,
    Range,
    Series,
    Stat,
    StudyResult,
)

from lattice_data.categories import (
    USDC_SOLANA_MINT,
    WSOL_MINT,
    infer_underlying_ticker,
    resolve_tokenized_asset,
)
from lattice_data.cleaning import CleaningConfig, clean_onchain_pools, clean_series
from lattice_data.coingecko_client import CoinGeckoAPIError, CoinGeckoClient, format_iso_utc

RWA_STOCK_QUOTE_PRESET = "rwa_stock"
_SKIP_TOKEN_INFO_MINTS: frozenset[str] = frozenset(
    {
        WSOL_MINT,
        USDC_SOLANA_MINT,
        "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",  # USDT
    }
)
_MISSING_TOKEN_INFO_CACHE: set[tuple[int, str]] = set()


def _is_rwa_stock_quote(pool: dict[str, Any]) -> bool:
    """Return True when the pool's quote token is a tokenized stock/ETF RWA (e.g. NVDAx, SPCXx)."""
    if pool.get("quote_rwa_instrument_id") is not None:
        return True
    q_cid = str(pool.get("quote_coingecko_id") or "").strip().lower()
    if q_cid.endswith(("-xstock", "-xstocks", "-tokenized-stock", "-ondo-tokenized-stock")):
        return True
    q_addr = str(pool.get("quote_token_address") or "").strip()
    q_sym = str(pool.get("quote_symbol") or "").strip()
    return q_addr.startswith("Xs") and len(q_sym) >= 3 and q_sym.endswith("x")


@dataclass(frozen=True)
class PoolCandle:
    """Single OHLCV candle for a Solana DEX liquidity pool (DA-03)."""

    ts: str
    open: float
    high: float
    low: float
    close: float
    volume: float


@dataclass(frozen=True)
class SolanaTokenInfo:
    """Combined market, reserve, security, and holder metadata for an SPL token (DA-03)."""

    address: str
    symbol: str
    name: str
    decimals: int | None
    coingecko_coin_id: str | None
    rwa_instrument_id: str | None
    price_usd: float | None
    total_reserve_in_usd: float | None
    volume_24h_usd: float | None
    market_cap_usd: float | None
    fdv_usd: float | None
    gt_score: float | None
    holders_count: int | None
    top_10_holder_pct: float | None
    is_honeypot: bool
    honeypot_status: str
    mint_authority: str | None
    freeze_authority: str | None
    categories: list[str]
    provenance: list[Provenance]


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
        quote_cid = str(quote_meta.get("coingecko_coin_id") or "").strip().lower()
        quote_underlying = (
            quote_rwa.underlying
            if quote_rwa is not None
            else (
                infer_underlying_ticker(quote_symbol)
                if quote_cid.endswith(("-xstock", "-xstocks", "-tokenized-stock"))
                or (quote_addr.startswith("Xs") and len(quote_symbol) >= 3 and quote_symbol.endswith("x"))
                else None
            )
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
                "quote_underlying": quote_underlying,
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
    client_key = id(client)
    for pool in pools:
        if pool.get("network") != "solana":
            continue
        addr = str(pool.get("base_token_address") or "").strip()
        if not addr or addr in _SKIP_TOKEN_INFO_MINTS or (client_key, addr) in _MISSING_TOKEN_INFO_CACHE:
            continue
        if addr not in seen_addrs:
            if len(seen_addrs) >= max_tokens:
                continue
            try:
                info = client.get(
                    f"/onchain/networks/solana/tokens/{addr}/info",
                    endpoint_template="/onchain/networks/solana/tokens/{address}/info",
                )
            except CoinGeckoAPIError as exc:
                if exc.status_code == 404:
                    _MISSING_TOKEN_INFO_CACHE.add((client_key, addr))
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
    if min_liquidity_usd is not None and min_liquidity_usd > 0:
        params["reserve_in_usd_min"] = (
            int(min_liquidity_usd) if float(min_liquidity_usd).is_integer() else min_liquidity_usd
        )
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
    extra_steps: list[CleaningStep] = []
    if quote_token_preset == RWA_STOCK_QUOTE_PRESET:
        rwa_kept = [p for p in pools if _is_rwa_stock_quote(p)]
        dropped_non_rwa = len(pools) - len(rwa_kept)
        pools = rwa_kept
        if dropped_non_rwa > 0:
            extra_steps.append(
                CleaningStep(
                    kind="thin_pool_filter",
                    count=dropped_non_rwa,
                    detail=(
                        f"Excluded {dropped_non_rwa} pool(s) not quoted in a tokenized "
                        f"stock/ETF RWA token (preset={quote_token_preset})."
                    ),
                )
            )

    effective_min_liq = float(min_liquidity_usd) if min_liquidity_usd is not None else 0.0
    cleaned, steps = clean_onchain_pools(
        pools,
        min_liquidity_usd=effective_min_liq,
        exclude_honeypots=exclude_honeypots,
    )
    steps = [*extra_steps, *steps]

    # Enrich SPL security/holder metadata only for pools surviving liquidity/wash/preset filters
    if enrich_token_limit > 0 and (exclude_honeypots or max_top10_pct is not None):
        _enrich_solana_token_security(client, cleaned, max_tokens=enrich_token_limit)
        if exclude_honeypots:
            post_kept: list[dict[str, Any]] = []
            post_hp = 0
            for p in cleaned:
                if p.get("is_honeypot") is True or str(p.get("honeypot_status", "")).lower() == "honeypot":
                    post_hp += 1
                else:
                    post_kept.append(p)
            cleaned = post_kept
            if post_hp > 0:
                existing_hp = next((s for s in steps if s.kind == "honeypot_exclude"), None)
                if existing_hp is not None:
                    existing_hp.count += post_hp
                    existing_hp.detail = (
                        f"Excluded {existing_hp.count} pool(s) flagged as honeypots "
                        "by security scanners."
                    )
                else:
                    steps.append(
                        CleaningStep(
                            kind="honeypot_exclude",
                            count=post_hp,
                            detail=(
                                f"Excluded {post_hp} pool(s) flagged as honeypots "
                                "by security scanners."
                            ),
                        )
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


def fetch_solana_pools(
    client: CoinGeckoClient,
    *,
    page: int = 1,
    min_liquidity_usd: float = 0.0,
    exclude_honeypots: bool = False,
    now_utc: datetime | None = None,
) -> tuple[list[dict[str, Any]], Provenance]:
    """Fetch top Solana liquidity pools via GET /onchain/networks/solana/pools (DA-03)."""
    ref_now = (now_utc or datetime.now(UTC)).astimezone(UTC)
    resp = client.get_with_meta(
        "/onchain/networks/solana/pools",
        params={"include": "base_token,quote_token,dex", "page": page},
        endpoint_template="/onchain/networks/solana/pools",
    )
    pools = parse_jsonapi_pools(resp.data, now_utc=ref_now, default_network="solana")
    cleaned, steps = clean_onchain_pools(
        pools,
        min_liquidity_usd=min_liquidity_usd,
        exclude_honeypots=exclude_honeypots,
    )
    prov = Provenance(
        source="coingecko",
        endpoint="/onchain/networks/solana/pools",
        fetched_at=resp.fetched_at,
        as_of=resp.fetched_at,
        cleaning=steps,
        sample=False,
    )
    return cleaned, prov


def fetch_solana_new_pools(
    client: CoinGeckoClient,
    *,
    page: int = 1,
    min_liquidity_usd: float = 0.0,
    exclude_honeypots: bool = True,
    enrich_token_limit: int = 5,
    now_utc: datetime | None = None,
) -> tuple[list[dict[str, Any]], Provenance]:
    """Fetch newly created Solana pools via GET /onchain/networks/solana/new_pools (DA-03)."""
    ref_now = (now_utc or datetime.now(UTC)).astimezone(UTC)
    resp = client.get_with_meta(
        "/onchain/networks/solana/new_pools",
        params={"include": "base_token,quote_token,dex", "page": page},
        endpoint_template="/onchain/networks/solana/new_pools",
    )
    pools = parse_jsonapi_pools(resp.data, now_utc=ref_now, default_network="solana")
    if exclude_honeypots and enrich_token_limit > 0:
        _enrich_solana_token_security(client, pools, max_tokens=enrich_token_limit)
    cleaned, steps = clean_onchain_pools(
        pools,
        min_liquidity_usd=min_liquidity_usd,
        exclude_honeypots=exclude_honeypots,
    )
    prov = Provenance(
        source="coingecko",
        endpoint="/onchain/networks/solana/new_pools",
        fetched_at=resp.fetched_at,
        as_of=resp.fetched_at,
        cleaning=steps,
        sample=False,
    )
    return cleaned, prov


def fetch_solana_pool(
    client: CoinGeckoClient,
    pool_address: str,
    *,
    now_utc: datetime | None = None,
) -> tuple[dict[str, Any], Provenance]:
    """Fetch single Solana pool metadata via GET /onchain/networks/solana/pools/{address} (DA-03)."""
    ref_now = (now_utc or datetime.now(UTC)).astimezone(UTC)
    addr = pool_address.strip()
    resp = client.get_with_meta(
        f"/onchain/networks/solana/pools/{addr}",
        params={"include": "base_token,quote_token,dex"},
        endpoint_template="/onchain/networks/solana/pools/{address}",
    )
    pools = parse_jsonapi_pools(resp.data, now_utc=ref_now, default_network="solana")
    pool = pools[0] if pools else {"address": addr, "network": "solana"}
    prov = Provenance(
        source="coingecko",
        endpoint="/onchain/networks/solana/pools/{address}",
        fetched_at=resp.fetched_at,
        as_of=resp.fetched_at,
        cleaning=[],
        sample=False,
    )
    return pool, prov


def fetch_solana_token_pools(
    client: CoinGeckoClient,
    token_address: str,
    *,
    page: int = 1,
    min_liquidity_usd: float = 0.0,
    exclude_honeypots: bool = False,
    now_utc: datetime | None = None,
) -> tuple[list[dict[str, Any]], Provenance]:
    """Fetch Solana DEX pools for an SPL token via /onchain/networks/solana/tokens/{address}/pools."""
    ref_now = (now_utc or datetime.now(UTC)).astimezone(UTC)
    mint = token_address.strip()
    resp = client.get_with_meta(
        f"/onchain/networks/solana/tokens/{mint}/pools",
        params={"include": "base_token,quote_token,dex", "page": page},
        endpoint_template="/onchain/networks/solana/tokens/{address}/pools",
    )
    pools = parse_jsonapi_pools(resp.data, now_utc=ref_now, default_network="solana")
    cleaned, steps = clean_onchain_pools(
        pools,
        min_liquidity_usd=min_liquidity_usd,
        exclude_honeypots=exclude_honeypots,
    )
    prov = Provenance(
        source="coingecko",
        endpoint="/onchain/networks/solana/tokens/{address}/pools",
        fetched_at=resp.fetched_at,
        as_of=resp.fetched_at,
        cleaning=steps,
        sample=False,
    )
    return cleaned, prov


def fetch_solana_token_info(
    client: CoinGeckoClient,
    token_address: str,
) -> SolanaTokenInfo:
    """Fetch market data and security/holder metadata for a Solana SPL token (DA-03)."""
    mint = token_address.strip()
    provs: list[Provenance] = []

    tok_resp = client.get_with_meta(
        f"/onchain/networks/solana/tokens/{mint}",
        endpoint_template="/onchain/networks/solana/tokens/{address}",
    )
    provs.append(
        Provenance(
            source="coingecko",
            endpoint="/onchain/networks/solana/tokens/{address}",
            fetched_at=tok_resp.fetched_at,
            as_of=tok_resp.fetched_at,
            cleaning=[],
            sample=False,
        )
    )
    tok_data = tok_resp.data.get("data") if isinstance(tok_resp.data, dict) else {}
    tok_attrs = (
        tok_data.get("attributes")
        if isinstance(tok_data, dict) and isinstance(tok_data.get("attributes"), dict)
        else {}
    )

    info_attrs: dict[str, Any] = {}
    try:
        info_resp = client.get_with_meta(
            f"/onchain/networks/solana/tokens/{mint}/info",
            endpoint_template="/onchain/networks/solana/tokens/{address}/info",
        )
        provs.append(
            Provenance(
                source="coingecko",
                endpoint="/onchain/networks/solana/tokens/{address}/info",
                fetched_at=info_resp.fetched_at,
                as_of=info_resp.fetched_at,
                cleaning=[],
                sample=False,
            )
        )
        info_data = info_resp.data.get("data") if isinstance(info_resp.data, dict) else {}
        if isinstance(info_data, dict) and isinstance(info_data.get("attributes"), dict):
            info_attrs = info_data["attributes"]
    except CoinGeckoAPIError:
        info_attrs = {}

    symbol = str(info_attrs.get("symbol") or tok_attrs.get("symbol") or "")
    name = str(info_attrs.get("name") or tok_attrs.get("name") or symbol)
    cg_coin_id = info_attrs.get("coingecko_coin_id") or tok_attrs.get("coingecko_coin_id")
    raw_dec = info_attrs.get("decimals") if info_attrs.get("decimals") is not None else tok_attrs.get("decimals")
    decimals = int(raw_dec) if isinstance(raw_dec, (int, float)) else None

    rwa = resolve_tokenized_asset(
        solana_mint=mint,
        coingecko_coin_id=cg_coin_id,
        symbol=symbol,
    )

    vol_obj = tok_attrs.get("volume_usd") if isinstance(tok_attrs.get("volume_usd"), dict) else {}
    holders = info_attrs.get("holders") if isinstance(info_attrs.get("holders"), dict) else {}
    dist = (
        holders.get("distribution_percentage")
        if isinstance(holders.get("distribution_percentage"), dict)
        else {}
    )
    holders_count_raw = holders.get("count")
    holders_count = int(holders_count_raw) if isinstance(holders_count_raw, (int, float)) else None

    raw_hp = info_attrs.get("is_honeypot")
    if raw_hp is True or str(raw_hp).strip().lower() in ("yes", "true", "honeypot"):
        is_hp = True
        hp_status = "honeypot"
    elif raw_hp is False or str(raw_hp).strip().lower() in ("no", "false"):
        is_hp = False
        hp_status = "clear"
    else:
        is_hp = False
        hp_status = "unknown"

    raw_cats = info_attrs.get("categories")
    categories = [str(c) for c in raw_cats if c] if isinstance(raw_cats, list) else []

    return SolanaTokenInfo(
        address=mint,
        symbol=symbol,
        name=name,
        decimals=decimals,
        coingecko_coin_id=str(cg_coin_id) if cg_coin_id else None,
        rwa_instrument_id=rwa.instrument_id if rwa else None,
        price_usd=_parse_float(tok_attrs.get("price_usd")),
        total_reserve_in_usd=_parse_float(tok_attrs.get("total_reserve_in_usd")),
        volume_24h_usd=_parse_float(vol_obj.get("h24")),
        market_cap_usd=_parse_float(tok_attrs.get("market_cap_usd")),
        fdv_usd=_parse_float(tok_attrs.get("fdv_usd")),
        gt_score=_parse_float(info_attrs.get("gt_score")),
        holders_count=holders_count,
        top_10_holder_pct=_parse_float(dist.get("top_10")),
        is_honeypot=is_hp,
        honeypot_status=hp_status,
        mint_authority=info_attrs.get("mint_authority"),
        freeze_authority=info_attrs.get("freeze_authority"),
        categories=categories,
        provenance=provs,
    )


def fetch_solana_pool_ohlcv(
    client: CoinGeckoClient,
    pool_address: str,
    *,
    timeframe: Literal["day", "hour", "minute"] = "hour",
    aggregate: int = 1,
    limit: int = 240,
    currency: str = "usd",
    token: str = "base",
    before_timestamp: int | None = None,
) -> tuple[list[PoolCandle], dict[str, Any], Provenance]:
    """Fetch historical OHLCV candles for a Solana pool (DA-03).

    CoinGecko Onchain OHLCV timestamps are Unix seconds (not milliseconds).
    """
    addr = pool_address.strip()
    params: dict[str, Any] = {
        "aggregate": aggregate,
        "limit": limit,
        "currency": currency,
    }
    if token != "base":
        params["token"] = token
    if before_timestamp is not None:
        params["before_timestamp"] = int(before_timestamp)

    template = f"/onchain/networks/solana/pools/{{address}}/ohlcv/{timeframe}"
    resp = client.get_with_meta(
        f"/onchain/networks/solana/pools/{addr}/ohlcv/{timeframe}",
        params=params,
        endpoint_template=template,
    )

    payload = resp.data if isinstance(resp.data, dict) else {}
    data_obj = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    attrs = data_obj.get("attributes") if isinstance(data_obj.get("attributes"), dict) else {}
    raw_list = attrs.get("ohlcv_list") if isinstance(attrs.get("ohlcv_list"), list) else []
    meta = payload.get("meta") if isinstance(payload.get("meta"), dict) else {}

    by_dt: dict[datetime, PoolCandle] = {}
    for row in raw_list:
        if not isinstance(row, (list, tuple)) or len(row) < 6:
            continue
        ts_sec = _parse_float(row[0])
        o, h, lo, c, v = (
            _parse_float(row[1]),
            _parse_float(row[2]),
            _parse_float(row[3]),
            _parse_float(row[4]),
            _parse_float(row[5]),
        )
        if ts_sec is None or None in (o, h, lo, c, v):
            continue
        # Guard against ms vs sec: Unix seconds in 2020..2100 are < 1e11
        epoch_sec = ts_sec / 1000.0 if ts_sec > 1e11 else ts_sec
        dt = datetime.fromtimestamp(epoch_sec, tz=UTC)
        by_dt[dt] = PoolCandle(
            ts=format_iso_utc(dt),
            open=float(o),  # type: ignore[arg-type]
            high=float(h),  # type: ignore[arg-type]
            low=float(lo),  # type: ignore[arg-type]
            close=float(c),  # type: ignore[arg-type]
            volume=float(v),  # type: ignore[arg-type]
        )

    candles = [by_dt[dt] for dt in sorted(by_dt)]
    as_of = candles[-1].ts if candles else resp.fetched_at
    prov = Provenance(
        source="coingecko",
        endpoint=template,
        fetched_at=resp.fetched_at,
        as_of=as_of,
        cleaning=[],
        sample=False,
    )
    return candles, meta, prov


def fetch_solana_pool_series(
    client: CoinGeckoClient,
    pool_address: str,
    *,
    instrument_id: str | None = None,
    field: FieldName = "price",
    freq: Freq = "1h",
    start: datetime | None = None,
    end: datetime | None = None,
    token: str = "base",
    clean: bool = True,
) -> Series:
    """Build a contract-valid Series (`price`, `volume`, `return`, `level`) from Solana pool OHLCV."""
    if field not in ("price", "volume", "return", "level"):
        raise ValueError(f"Unsupported pool OHLCV field: {field!r}")

    timeframe: Literal["day", "hour"] = "hour" if freq == "1h" else "day"
    limit = 240 if timeframe == "hour" else 180
    candles, meta, prov = fetch_solana_pool_ohlcv(
        client,
        pool_address,
        timeframe=timeframe,
        aggregate=1,
        limit=limit,
        currency="usd",
        token=token,
    )

    base_meta = meta.get("base") if isinstance(meta.get("base"), dict) else {}
    resolved_inst_id = (
        instrument_id
        or str(base_meta.get("symbol") or "").lower()
        or f"pool_{pool_address[:8]}"
    )

    ordered: list[tuple[datetime, float]] = []
    for candle in candles:
        dt = _parse_iso_utc(candle.ts)
        if dt is None:
            continue
        val = candle.volume if field == "volume" else candle.close
        ordered.append((dt, val))

    if freq == "1w":
        weekly: dict[tuple[int, int], tuple[datetime, float]] = {}
        for dt, val in ordered:
            iso_cal = dt.isocalendar()
            weekly[(iso_cal.year, iso_cal.week)] = (dt, val)
        ordered = sorted(weekly.values(), key=lambda pair: pair[0])

    if field == "return":
        rets: list[tuple[datetime, float]] = []
        for idx in range(1, len(ordered)):
            prev_val = ordered[idx - 1][1]
            curr_dt, curr_val = ordered[idx]
            if prev_val > 0.0:
                rets.append((curr_dt, (curr_val / prev_val) - 1.0))
        ordered = rets

    start_utc = start.astimezone(UTC) if start and start.tzinfo else (start.replace(tzinfo=UTC) if start else None)
    end_utc = end.astimezone(UTC) if end and end.tzinfo else (end.replace(tzinfo=UTC) if end else None)

    points: list[Point] = [
        (format_iso_utc(dt), val)
        for dt, val in ordered
        if (start_utc is None or dt >= start_utc) and (end_utc is None or dt <= end_utc)
    ]
    if points:
        prov.as_of = points[-1][0]

    raw_series = Series(
        instrument_id=resolved_inst_id,
        field=field,
        freq=freq,
        points=points,
        provenance=prov,
    )
    if not clean:
        return raw_series

    inst = Instrument(
        id=resolved_inst_id,
        symbol=str(base_meta.get("symbol") or resolved_inst_id.upper()),
        name=str(base_meta.get("name") or resolved_inst_id),
        asset_class="solana_token",
        calendar="24x7",
    )
    return clean_series(raw_series, instrument=inst, config=CleaningConfig())

