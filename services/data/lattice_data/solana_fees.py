"""On-chain Solana DEX pool fee rate reader (Orca Whirlpool & Raydium CLMM).

Reads pool fee rates directly from Solana mainnet account state via JSON-RPC
`getAccountInfo` (base64 encoding) when CoinGecko pool metadata omits
`pool_fee_percentage`. Never guesses or hard-codes a fee: if the account cannot
be read or belongs to an unsupported program, returns `fee_known=False` with a
plain-language reason.
"""
from __future__ import annotations

import base64
import math
import os
import struct
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any

import httpx
from lattice_contracts.models import Provenance

from lattice_data.coingecko_client import format_iso_utc

ORCA_WHIRLPOOL_PROGRAM = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc"
RAYDIUM_CLMM_PROGRAM = "CAMMCzo5YL8w4VFF8KVHrK22GGUsp5VTaW7grrKgrWqK"
DEFAULT_SOLANA_RPC_URL = "https://api.mainnet-beta.solana.com"

# Primary liquid Solana USDC pools for weekend-study tokenized stocks.
DEFAULT_XSTOCK_POOLS: dict[str, dict[str, str]] = {
    "nvdax": {
        "address": "49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6",
        "label": "NVDAx / USDC · Raydium (CLMM)",
        "dex": "raydium-clmm",
    },
    "tslax": {
        "address": "8aDaBQkTrS6HVMjyc6EZebgdiaXhLYGriDWKWWp1NpFF",
        "label": "TSLAx / USDC · Raydium (CLMM)",
        "dex": "raydium-clmm",
    },
    "aaplx": {
        "address": "CKwJZwm7oj3nu4653N1EpDrqXbXAYXoPFiPeEnLouF8y",
        "label": "AAPLx / USDC · Raydium (CLMM)",
        "dex": "raydium-clmm",
    },
    "spyx": {
        "address": "6truu3rZuiB9rKQg4VYC3Dt3QwV7DgwGqXrYUcrvnDDE",
        "label": "SPYx / USDC · Raydium (CLMM)",
        "dex": "raydium-clmm",
    },
}

# Pools used by the demo Backtest / Execution Cost pages and captured in the demo snapshot.
DEMO_EXECUTION_POOLS: tuple[str, ...] = (
    "49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6",  # NVDAx / USDC (Raydium CLMM)
    "8aDaBQkTrS6HVMjyc6EZebgdiaXhLYGriDWKWWp1NpFF",  # TSLAx / USDC (Raydium CLMM)
    "CKwJZwm7oj3nu4653N1EpDrqXbXAYXoPFiPeEnLouF8y",  # AAPLx / USDC (Raydium CLMM)
    "6truu3rZuiB9rKQg4VYC3Dt3QwV7DgwGqXrYUcrvnDDE",  # SPYx / USDC (Raydium CLMM)
    "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",  # SOL / USDC (Orca Whirlpool)
)

_BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


def _b58encode(raw: bytes) -> str:
    n = int.from_bytes(raw, "big")
    out: list[str] = []
    while n > 0:
        n, rem = divmod(n, 58)
        out.append(_BASE58_ALPHABET[rem])
    for byte in raw:
        if byte == 0:
            out.append("1")
        else:
            break
    return "".join(reversed(out))


@dataclass(frozen=True)
class PoolFeeQuote:
    """Observed pool swap fee rate with provenance, or an explicit unknown reason."""

    pool_address: str
    fee_bps: float | None
    fee_known: bool
    reason: str | None = None
    source_account: str | None = None
    dex_program: str | None = None
    provenance: Provenance | None = None


def decode_orca_whirlpool_fee_bps(raw: bytes) -> float:
    """Decode `fee_rate` (u16 LE at offset 45, hundredths of a bp) from an Orca Whirlpool account.

    Layout: 8B Anchor discriminator + 32B whirlpools_config + 1B whirlpool_bump
    + 2B tick_spacing + 2B fee_tier_index_seed + 2B fee_rate.
    """
    if len(raw) < 47:
        raise ValueError(f"Orca Whirlpool account too short ({len(raw)} bytes)")
    fee_rate = struct.unpack_from("<H", raw, 45)[0]
    if fee_rate > 60_000:
        raise ValueError(f"Implausible Orca Whirlpool fee_rate={fee_rate}")
    return round(fee_rate / 100.0, 6)


def decode_raydium_clmm_amm_config(raw: bytes) -> str:
    """Decode the 32-byte `amm_config` pubkey (offset 9..41) from a Raydium CLMM PoolState account."""
    if len(raw) < 41:
        raise ValueError(f"Raydium CLMM PoolState account too short ({len(raw)} bytes)")
    return _b58encode(raw[9:41])


def decode_raydium_clmm_config_fee_bps(raw: bytes) -> float:
    """Decode `trade_fee_rate` (u32 LE at offset 47, millionths) from a Raydium CLMM AmmConfig account.

    Layout: 8B Anchor discriminator + 1B bump + 2B index + 32B owner
    + 4B protocol_fee_rate + 4B trade_fee_rate.
    """
    if len(raw) < 51:
        raise ValueError(f"Raydium CLMM AmmConfig account too short ({len(raw)} bytes)")
    trade_fee_rate = struct.unpack_from("<I", raw, 47)[0]
    if trade_fee_rate > 100_000:
        raise ValueError(f"Implausible Raydium CLMM trade_fee_rate={trade_fee_rate}")
    return round(trade_fee_rate / 100.0, 6)


class SolanaRpcClient:
    """Minimal read-only Solana JSON-RPC client for `getAccountInfo`."""

    def __init__(
        self,
        rpc_url: str | None = None,
        *,
        transport: httpx.BaseTransport | None = None,
        timeout_seconds: float = 15.0,
        now_fn: Callable[[], datetime] | None = None,
    ) -> None:
        self._rpc_url = (
            rpc_url.strip()
            if rpc_url is not None and rpc_url.strip()
            else os.getenv("SOLANA_RPC_URL", "").strip() or DEFAULT_SOLANA_RPC_URL
        )
        self._now_fn = now_fn or (lambda: datetime.now(UTC))
        self._client = httpx.Client(timeout=timeout_seconds, transport=transport)

    def close(self) -> None:
        self._client.close()

    def __enter__(self) -> SolanaRpcClient:
        return self

    def __exit__(self, *args: object) -> None:
        self.close()

    def get_account_info(self, pubkey: str) -> tuple[dict[str, Any] | None, str]:
        """Fetch base64-encoded account state via `getAccountInfo`.

        Returns `(value_dict_or_none, fetched_at_iso)`. Never exposes the RPC URL
        (which may embed a provider API key) in returned values or exceptions.
        """
        fetched_at = format_iso_utc(self._now_fn())
        try:
            resp = self._client.post(
                self._rpc_url,
                json={
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "getAccountInfo",
                    "params": [pubkey, {"encoding": "base64"}],
                },
            )
            resp.raise_for_status()
            body = resp.json()
        except (httpx.HTTPError, ValueError) as exc:
            raise RuntimeError(f"Solana RPC getAccountInfo failed for {pubkey}") from exc

        if not isinstance(body, dict):
            raise RuntimeError(f"Solana RPC returned non-object payload for {pubkey}")
        if body.get("error"):
            err_msg = body["error"].get("message", "RPC error") if isinstance(body["error"], dict) else str(body["error"])
            raise RuntimeError(f"Solana RPC error for {pubkey}: {err_msg}")
        result = body.get("result")
        if not isinstance(result, dict):
            return None, fetched_at
        val = result.get("value")
        return (val if isinstance(val, dict) else None), fetched_at


def _decode_account_bytes(account: dict[str, Any]) -> bytes:
    data = account.get("data")
    if isinstance(data, list) and data and isinstance(data[0], str):
        return base64.b64decode(data[0])
    raise ValueError("Solana account payload missing base64 data")


def fetch_pool_fee(
    pool_address: str,
    *,
    rpc_client: SolanaRpcClient | None = None,
    pool_metadata: dict[str, Any] | None = None,
    sample: bool = False,
    now_fn: Callable[[], datetime] | None = None,
) -> PoolFeeQuote:
    """Resolve a Solana pool's swap fee rate in basis points with provenance.

    Order:
    1. CoinGecko pool metadata `attributes.pool_fee_percentage` if present and finite.
    2. On-chain Solana account state via `rpc_client` (Orca Whirlpool or Raydium CLMM).
    3. Otherwise `fee_known=False` with a concrete reason (never guessed or hard-coded).
    """
    clock = now_fn or (lambda: datetime.now(UTC))
    attrs = pool_metadata.get("attributes") if isinstance(pool_metadata, dict) else None
    raw_pct = attrs.get("pool_fee_percentage") if isinstance(attrs, dict) else None
    if raw_pct is not None and raw_pct != "":
        try:
            pct = float(raw_pct)
        except (TypeError, ValueError):
            pct = float("nan")
        if math.isfinite(pct) and 0.0 <= pct <= 10.0:
            now_iso = format_iso_utc(clock())
            return PoolFeeQuote(
                pool_address=pool_address,
                fee_bps=round(pct * 100.0, 6),
                fee_known=True,
                source_account=pool_address,
                provenance=Provenance(
                    source="coingecko",
                    endpoint=f"/onchain/networks/solana/pools/{pool_address}",
                    fetched_at=now_iso,
                    as_of=now_iso,
                    sample=sample,
                ),
            )

    if rpc_client is None:
        return PoolFeeQuote(
            pool_address=pool_address,
            fee_bps=None,
            fee_known=False,
            reason="Pool metadata omitted fee rate and no Solana RPC client is configured.",
        )

    try:
        account, fetched_at = rpc_client.get_account_info(pool_address)
    except RuntimeError as exc:
        return PoolFeeQuote(
            pool_address=pool_address,
            fee_bps=None,
            fee_known=False,
            reason=str(exc),
        )

    if account is None:
        return PoolFeeQuote(
            pool_address=pool_address,
            fee_bps=None,
            fee_known=False,
            reason=f"Solana pool account {pool_address} was not found on-chain.",
        )

    owner = str(account.get("owner") or "")
    try:
        raw_bytes = _decode_account_bytes(account)
        if owner == ORCA_WHIRLPOOL_PROGRAM:
            fee_bps = decode_orca_whirlpool_fee_bps(raw_bytes)
            return PoolFeeQuote(
                pool_address=pool_address,
                fee_bps=fee_bps,
                fee_known=True,
                source_account=pool_address,
                dex_program="orca-whirlpool",
                provenance=Provenance(
                    source="solana",
                    endpoint=f"solana:getAccountInfo/{pool_address}",
                    fetched_at=fetched_at,
                    as_of=fetched_at,
                    sample=sample,
                ),
            )
        if owner == RAYDIUM_CLMM_PROGRAM:
            amm_config = decode_raydium_clmm_amm_config(raw_bytes)
            cfg_account, cfg_fetched_at = rpc_client.get_account_info(amm_config)
            if cfg_account is None:
                return PoolFeeQuote(
                    pool_address=pool_address,
                    fee_bps=None,
                    fee_known=False,
                    reason=f"Raydium CLMM AmmConfig account {amm_config} was not found on-chain.",
                )
            fee_bps = decode_raydium_clmm_config_fee_bps(_decode_account_bytes(cfg_account))
            return PoolFeeQuote(
                pool_address=pool_address,
                fee_bps=fee_bps,
                fee_known=True,
                source_account=amm_config,
                dex_program="raydium-clmm",
                provenance=Provenance(
                    source="solana",
                    endpoint=f"solana:getAccountInfo/{amm_config}",
                    fetched_at=cfg_fetched_at,
                    as_of=cfg_fetched_at,
                    sample=sample,
                ),
            )
    except (RuntimeError, ValueError) as exc:
        return PoolFeeQuote(
            pool_address=pool_address,
            fee_bps=None,
            fee_known=False,
            reason=f"Could not decode on-chain pool fee: {exc}",
        )

    return PoolFeeQuote(
        pool_address=pool_address,
        fee_bps=None,
        fee_known=False,
        reason=f"Unsupported Solana pool program {owner or 'unknown'}; fee rate cannot be decoded on-chain.",
    )
