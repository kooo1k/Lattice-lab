"""CoinGecko Onchain Wallet endpoints: holdings, PnL, trades, and transfers (DA-26)."""
from __future__ import annotations

import math
import re
from dataclasses import dataclass
from typing import Any, Literal

from lattice_contracts.models import Provenance

from lattice_data.categories import (
    USDC_SOLANA_MINT,
    WSOL_MINT,
    resolve_tokenized_asset,
)
from lattice_data.coingecko_client import CoinGeckoClient

RECORDED_FIXTURE_WALLET = "3SFvQgCYt7t1P9rg51ypwod9UhPwkBRmFkG3ZBXUWZGt"
NATIVE_SOL_ADDRESS = "11111111111111111111111111111111"
USDT_SOLANA_MINT = "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB"

_SOLANA_BASE58_RE = re.compile(r"^[1-9A-HJ-NP-Za-km-z]{32,44}$")

_MAJOR_INSTRUMENT_BY_COIN_ID: dict[str, str] = {
    "bitcoin": "btc",
    "ethereum": "eth",
    "solana": "sol",
    "wrapped-solana": "sol",
    "binancecoin": "bnb",
    "ripple": "xrp",
    "dogecoin": "doge",
    "cardano": "ada",
    "avalanche-2": "avax",
    "chainlink": "link",
    "sui": "sui",
    "usd-coin": "usdc",
    "tether": "usdt",
}


def is_valid_solana_address(address: str) -> bool:
    """Return True if `address` is a syntactically valid base58 Solana public key."""
    return bool(_SOLANA_BASE58_RE.match(address.strip()))


def _require_wallet_address(wallet: str) -> str:
    cleaned = wallet.strip()
    if not is_valid_solana_address(cleaned):
        raise ValueError(f"Invalid Solana wallet address: {wallet!r}")
    return cleaned


def _parse_float(raw: Any) -> float | None:
    if raw is None or raw == "":
        return None
    try:
        val = float(raw)
    except (TypeError, ValueError):
        return None
    return val if math.isfinite(val) else None


def _parse_int(raw: Any) -> int | None:
    if raw is None or raw == "":
        return None
    try:
        return int(raw)
    except (TypeError, ValueError):
        return None


def resolve_wallet_token_instrument_id(
    *,
    address: str,
    token_type: str = "spl",
    symbol: str = "",
    coingecko_coin_id: str | None = None,
) -> str:
    """Map an on-chain wallet token to a canonical Lattice `instrument_id`.

    Uses verified SPL mint addresses and verified CoinGecko coin IDs rather than
    unverified SPL symbols so spoofed tickers cannot collide with canonical instruments.
    """
    addr = address.strip()
    cid = (coingecko_coin_id or "").strip().lower() or None

    if (
        token_type == "native"
        or addr in (NATIVE_SOL_ADDRESS, WSOL_MINT)
        or cid in ("solana", "wrapped-solana")
    ):
        return "sol"

    if addr == USDC_SOLANA_MINT:
        return "usdc"
    if addr == USDT_SOLANA_MINT:
        return "usdt"

    rwa_entry = resolve_tokenized_asset(
        solana_mint=addr or None,
        coingecko_coin_id=cid,
    )
    if rwa_entry is not None:
        return rwa_entry.instrument_id

    if cid is not None and cid in _MAJOR_INSTRUMENT_BY_COIN_ID:
        return _MAJOR_INSTRUMENT_BY_COIN_ID[cid]

    if cid is not None:
        return cid

    if addr:
        return f"spl:{addr}"

    sym_clean = symbol.strip().lower()
    return sym_clean or "unknown"


@dataclass(frozen=True)
class WalletTokenBalance:
    """Single token holding returned by CoinGecko `/onchain/wallets/{address}/balances`."""

    network: str
    address: str
    token_type: str
    name: str
    symbol: str
    decimals: int | None
    coingecko_coin_id: str | None
    instrument_id: str
    balance_raw: str
    amount: float
    price_usd: float | None
    value_usd: float | None
    h24_price_change_pct: float | None
    total_reserve_in_usd: float | None


@dataclass(frozen=True)
class WalletHoldingsSnapshot:
    """Wallet balance snapshot across requested networks (DA-26)."""

    wallet: str
    total_value_usd: float
    total_holdings: int
    balances: list[WalletTokenBalance]
    provenance: Provenance


@dataclass(frozen=True)
class WalletTokenPnL:
    """Per-token realized and unrealized PnL breakdown from `/onchain/wallets/{address}/pnl`."""

    network: str
    address: str
    name: str
    symbol: str
    decimals: int | None
    instrument_id: str
    realized_pnl_usd: float | None
    unrealized_pnl_usd: float | None
    average_buy_price_usd: float | None
    average_sell_price_usd: float | None
    total_buy_count: int
    total_sell_count: int
    total_buy_token_amount: float
    total_sell_token_amount: float
    total_buy_usd: float
    total_sell_usd: float


@dataclass(frozen=True)
class WalletPnLSnapshot:
    """Aggregate and per-token PnL snapshot for a wallet (DA-26)."""

    wallet: str
    total_realized_pnl_usd: float
    total_unrealized_pnl_usd: float
    total_tokens: int
    token_stats: list[WalletTokenPnL]
    provenance: Provenance


@dataclass(frozen=True)
class WalletTrade:
    """Single on-chain DEX swap executed by a wallet (DA-26)."""

    id: str
    network: str
    pool_address: str
    pool_dex: str
    block_number: int | None
    block_timestamp: str
    tx_hash: str
    tx_from_address: str
    kind: str
    from_token_address: str
    to_token_address: str
    from_token_amount: float
    to_token_amount: float
    price_from_in_usd: float | None
    price_to_in_usd: float | None
    volume_in_usd: float | None
    is_anomalous: bool


@dataclass(frozen=True)
class WalletTransfer:
    """Single SPL or native token transfer involving a wallet (DA-26)."""

    id: str
    network: str
    block_number: int | None
    block_timestamp: str
    tx_hash: str
    direction: Literal["in", "out"]
    token_address: str
    from_address: str
    to_address: str
    name: str
    symbol: str
    decimals: int | None
    amount_raw: str
    amount: float


def fetch_wallet_holdings(
    client: CoinGeckoClient,
    wallet: str,
    *,
    networks: str = "solana",
) -> WalletHoldingsSnapshot:
    """Fetch on-chain token balances for `wallet` via CoinGecko (DA-26)."""
    addr = _require_wallet_address(wallet)
    template = "/onchain/wallets/{address}/balances"
    resp = client.get_with_meta(
        f"/onchain/wallets/{addr}/balances",
        params={"networks": networks},
        endpoint_template=template,
    )
    payload = resp.data if isinstance(resp.data, dict) else {}
    data_obj = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    attrs = data_obj.get("attributes") if isinstance(data_obj.get("attributes"), dict) else {}

    as_of = resp.fetched_at
    net_rows = attrs.get("networks")
    if isinstance(net_rows, list):
        timestamps = [
            str(n.get("last_updated_at")).strip()
            for n in net_rows
            if isinstance(n, dict) and n.get("last_updated_at")
        ]
        if timestamps:
            as_of = max(timestamps)

    balances: list[WalletTokenBalance] = []
    raw_balances = attrs.get("balances")
    if isinstance(raw_balances, list):
        for row in raw_balances:
            if not isinstance(row, dict):
                continue
            tok_addr = str(row.get("address") or "").strip()
            tok_type = str(row.get("token_type") or "spl").strip().lower()
            sym = str(row.get("symbol") or "").strip()
            name = str(row.get("name") or sym or tok_addr[:8]).strip()
            raw_cid = row.get("coingecko_coin_id")
            cid = str(raw_cid).strip() if isinstance(raw_cid, str) and raw_cid.strip() else None
            amount = _parse_float(row.get("balance")) or 0.0
            price_usd = _parse_float(row.get("price_usd"))
            value_usd = _parse_float(row.get("value_usd"))
            if value_usd is None and price_usd is not None and price_usd >= 0.0:
                value_usd = amount * price_usd

            inst_id = resolve_wallet_token_instrument_id(
                address=tok_addr,
                token_type=tok_type,
                symbol=sym,
                coingecko_coin_id=cid,
            )
            balances.append(
                WalletTokenBalance(
                    network=str(row.get("network") or networks).strip(),
                    address=tok_addr,
                    token_type=tok_type,
                    name=name,
                    symbol=sym or name,
                    decimals=_parse_int(row.get("decimals")),
                    coingecko_coin_id=cid,
                    instrument_id=inst_id,
                    balance_raw=str(row.get("balance_raw") or "0"),
                    amount=amount,
                    price_usd=price_usd,
                    value_usd=value_usd,
                    h24_price_change_pct=_parse_float(row.get("h24_price_change_percentage")),
                    total_reserve_in_usd=_parse_float(row.get("total_reserve_in_usd")),
                )
            )

    total_val = _parse_float(attrs.get("total_value_usd"))
    if total_val is None:
        total_val = sum(b.value_usd for b in balances if b.value_usd is not None)
    total_count = _parse_int(attrs.get("total_holdings"))
    if total_count is None:
        total_count = len(balances)

    prov = Provenance(
        source="coingecko",
        endpoint=template,
        fetched_at=resp.fetched_at,
        as_of=as_of,
        cleaning=[],
        sample=False,
    )
    return WalletHoldingsSnapshot(
        wallet=str(attrs.get("wallet_address") or addr),
        total_value_usd=total_val,
        total_holdings=total_count,
        balances=balances,
        provenance=prov,
    )


def fetch_wallet_pnl(
    client: CoinGeckoClient,
    wallet: str,
    *,
    networks: str = "solana",
) -> WalletPnLSnapshot:
    """Fetch realized and unrealized PnL for `wallet` via CoinGecko (DA-26)."""
    addr = _require_wallet_address(wallet)
    template = "/onchain/wallets/{address}/pnl"
    resp = client.get_with_meta(
        f"/onchain/wallets/{addr}/pnl",
        params={"networks": networks},
        endpoint_template=template,
    )
    payload = resp.data if isinstance(resp.data, dict) else {}
    data_obj = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    attrs = data_obj.get("attributes") if isinstance(data_obj.get("attributes"), dict) else {}

    token_stats: list[WalletTokenPnL] = []
    raw_stats = attrs.get("token_stats")
    if isinstance(raw_stats, list):
        for row in raw_stats:
            if not isinstance(row, dict):
                continue
            tok_addr = str(row.get("address") or "").strip()
            sym = str(row.get("symbol") or "").strip()
            name = str(row.get("name") or sym or tok_addr[:8]).strip()
            inst_id = resolve_wallet_token_instrument_id(
                address=tok_addr,
                symbol=sym,
            )
            token_stats.append(
                WalletTokenPnL(
                    network=str(row.get("network") or networks).strip(),
                    address=tok_addr,
                    name=name,
                    symbol=sym or name,
                    decimals=_parse_int(row.get("decimals")),
                    instrument_id=inst_id,
                    realized_pnl_usd=_parse_float(row.get("realized_pnl_usd")),
                    unrealized_pnl_usd=_parse_float(row.get("unrealized_pnl_usd")),
                    average_buy_price_usd=_parse_float(row.get("average_buy_price_usd")),
                    average_sell_price_usd=_parse_float(row.get("average_sell_price_usd")),
                    total_buy_count=_parse_int(row.get("total_buy_count")) or 0,
                    total_sell_count=_parse_int(row.get("total_sell_count")) or 0,
                    total_buy_token_amount=_parse_float(row.get("total_buy_token_amount")) or 0.0,
                    total_sell_token_amount=_parse_float(row.get("total_sell_token_amount")) or 0.0,
                    total_buy_usd=_parse_float(row.get("total_buy_usd")) or 0.0,
                    total_sell_usd=_parse_float(row.get("total_sell_usd")) or 0.0,
                )
            )

    prov = Provenance(
        source="coingecko",
        endpoint=template,
        fetched_at=resp.fetched_at,
        as_of=resp.fetched_at,
        cleaning=[],
        sample=False,
    )
    return WalletPnLSnapshot(
        wallet=str(attrs.get("wallet_address") or addr),
        total_realized_pnl_usd=_parse_float(attrs.get("total_realized_pnl_usd")) or 0.0,
        total_unrealized_pnl_usd=_parse_float(attrs.get("total_unrealized_pnl_usd")) or 0.0,
        total_tokens=_parse_int(attrs.get("total_tokens")) or len(token_stats),
        token_stats=token_stats,
        provenance=prov,
    )


def fetch_wallet_trades(
    client: CoinGeckoClient,
    wallet: str,
    *,
    network: str = "solana",
    page: int = 1,
) -> tuple[list[WalletTrade], Provenance]:
    """Fetch recent on-chain DEX trades executed by `wallet` via CoinGecko (DA-26)."""
    addr = _require_wallet_address(wallet)
    net = network.strip().lower() or "solana"
    template = "/onchain/networks/{network}/wallets/{address}/trades"
    params: dict[str, Any] | None = {"page": page} if page > 1 else None
    resp = client.get_with_meta(
        f"/onchain/networks/{net}/wallets/{addr}/trades",
        params=params,
        endpoint_template=template,
    )
    payload = resp.data if isinstance(resp.data, dict) else {}
    raw_rows = payload.get("data") if isinstance(payload.get("data"), list) else []

    trades: list[WalletTrade] = []
    timestamps: list[str] = []
    for item in raw_rows:
        if not isinstance(item, dict):
            continue
        attrs = item.get("attributes") if isinstance(item.get("attributes"), dict) else {}
        ts = str(attrs.get("block_timestamp") or resp.fetched_at).strip()
        if ts:
            timestamps.append(ts)
        trades.append(
            WalletTrade(
                id=str(item.get("id") or ""),
                network=net,
                pool_address=str(attrs.get("pool_address") or ""),
                pool_dex=str(attrs.get("pool_dex") or ""),
                block_number=_parse_int(attrs.get("block_number")),
                block_timestamp=ts,
                tx_hash=str(attrs.get("tx_hash") or ""),
                tx_from_address=str(attrs.get("tx_from_address") or addr),
                kind=str(attrs.get("kind") or ""),
                from_token_address=str(attrs.get("from_token_address") or ""),
                to_token_address=str(attrs.get("to_token_address") or ""),
                from_token_amount=_parse_float(attrs.get("from_token_amount")) or 0.0,
                to_token_amount=_parse_float(attrs.get("to_token_amount")) or 0.0,
                price_from_in_usd=_parse_float(attrs.get("price_from_in_usd")),
                price_to_in_usd=_parse_float(attrs.get("price_to_in_usd")),
                volume_in_usd=_parse_float(attrs.get("volume_in_usd")),
                is_anomalous=bool(attrs.get("is_anomalous", False)),
            )
        )

    as_of = max(timestamps) if timestamps else resp.fetched_at
    prov = Provenance(
        source="coingecko",
        endpoint=template,
        fetched_at=resp.fetched_at,
        as_of=as_of,
        cleaning=[],
        sample=False,
    )
    return trades, prov


def fetch_wallet_transfers(
    client: CoinGeckoClient,
    wallet: str,
    *,
    network: str = "solana",
    page: int = 1,
) -> tuple[list[WalletTransfer], Provenance]:
    """Fetch recent on-chain token transfers for `wallet` via CoinGecko (DA-26)."""
    addr = _require_wallet_address(wallet)
    net = network.strip().lower() or "solana"
    template = "/onchain/networks/{network}/wallets/{address}/transfers"
    params: dict[str, Any] | None = {"page": page} if page > 1 else None
    resp = client.get_with_meta(
        f"/onchain/networks/{net}/wallets/{addr}/transfers",
        params=params,
        endpoint_template=template,
    )
    payload = resp.data if isinstance(resp.data, dict) else {}
    raw_rows = payload.get("data") if isinstance(payload.get("data"), list) else []

    transfers: list[WalletTransfer] = []
    timestamps: list[str] = []
    for item in raw_rows:
        if not isinstance(item, dict):
            continue
        attrs = item.get("attributes") if isinstance(item.get("attributes"), dict) else {}
        ts = str(attrs.get("block_timestamp") or resp.fetched_at).strip()
        if ts:
            timestamps.append(ts)
        raw_dir = str(attrs.get("direction") or "in").strip().lower()
        direction: Literal["in", "out"] = "out" if raw_dir == "out" else "in"
        tok_addr = str(attrs.get("token_address") or "")
        sym = str(attrs.get("symbol") or "").strip()
        name = str(attrs.get("name") or sym or tok_addr[:8]).strip()
        transfers.append(
            WalletTransfer(
                id=str(item.get("id") or ""),
                network=net,
                block_number=_parse_int(attrs.get("block_number")),
                block_timestamp=ts,
                tx_hash=str(attrs.get("tx_hash") or ""),
                direction=direction,
                token_address=tok_addr,
                from_address=str(attrs.get("from_address") or ""),
                to_address=str(attrs.get("to_address") or ""),
                name=name,
                symbol=sym or name,
                decimals=_parse_int(attrs.get("decimals")),
                amount_raw=str(attrs.get("amount_raw") or "0"),
                amount=_parse_float(attrs.get("amount")) or 0.0,
            )
        )

    as_of = max(timestamps) if timestamps else resp.fetched_at
    prov = Provenance(
        source="coingecko",
        endpoint=template,
        fetched_at=resp.fetched_at,
        as_of=as_of,
        cleaning=[],
        sample=False,
    )
    return transfers, prov
