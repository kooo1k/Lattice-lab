"""Public endpoint inventory and counts for the Sources page."""

import json
import re
from collections import Counter

from lattice_data.adapters.public_macro import REPO, SOFR, TGA

GROUPS = (
    ("coingecko", "Prices and history", (
        ("/coins/markets", "Current prices and market capitalisation"),
        ("/coins/categories/list", "Coin categories"),
        ("/coins/{id}/market_chart/range", "Historical prices, volumes and market capitalisation"),
        ("/key", "API usage and quota"),
    )),
    ("coingecko", "Tokenized assets", (
        ("/rwas/list", "Tokenized asset IDs"),
        ("/rwas/markets", "Tokenized asset market prices and metadata"),
        ("/rwas/{id}/market_chart", "Tokenized asset price history"),
    )),
    ("coingecko", "On-chain pools and trades", (
        ("/onchain/pools/megafilter", "Pool screening and sell-flow checks"),
        ("/onchain/networks/solana/pools", "Solana pool listings"),
        ("/onchain/networks/solana/new_pools", "New Solana pools"),
        ("/onchain/networks/solana/pools/{address}", "Pool reserves, fee metadata and token addresses"),
        ("/onchain/networks/solana/pools/{address}/trades", "Trades for execution-cost calibration"),
        ("/onchain/networks/solana/pools/{address}/ohlcv/day", "Daily pool candles and volatility estimators"),
        ("/onchain/networks/solana/pools/{address}/ohlcv/hour", "Hourly pool candles"),
        ("/onchain/networks/solana/pools/{address}/ohlcv/minute", "Minute pool candles"),
        ("/onchain/networks/solana/tokens/{address}/pools", "Pools for a Solana token"),
        ("/onchain/networks/solana/tokens/{address}", "Solana token details and price"),
        ("/onchain/networks/solana/tokens/{address}/info", "Token information and risk flags"),
        ("/onchain/networks/{network}/tokens/multi/{addresses}", "Fallback wallet token prices"),
        ("/onchain/wallets/{address}/balances", "Wallet holdings"),
        ("/onchain/wallets/{address}/pnl", "Wallet profit and loss"),
        ("/onchain/networks/{network}/wallets/{address}/trades", "Wallet trades"),
        ("/onchain/networks/{network}/wallets/{address}/transfers", "Wallet transfers"),
    )),
    ("coingecko", "Derivatives", (
        ("/derivatives", "Perpetual funding rates and open interest"),
    )),
    ("fred", "US macro releases", (
        ("/fred/series/observations", "Yields, reserves, dollar measures and release-time values"),
        ("/fred/release/dates", "Macroeconomic release calendar"),
    )),
    ("nyfed", "Funding markets", (
        (SOFR, "Published SOFR rates"),
        (REPO, "Overnight reverse repo and standing repo operations"),
    )),
    ("treasury", "Treasury cash", (
        (TGA, "Daily Treasury operating cash balance"),
    )),
    ("solana", "Solana RPC", (
        ("solana:getAccountInfo", "On-chain Solana pool fees"),
    )),
)


_TEMPLATES = {
    source: [(endpoint, re.compile(re.sub(r"\\\{\w+\\\}", r"[^/]+", re.escape(endpoint))))
             for group_source, _, entries in GROUPS if group_source == source
             for endpoint, _ in entries]
    for source, _, _ in GROUPS
}


def snapshot_endpoint_counts(responses: dict, call_counts: dict | None = None) -> Counter[tuple[str, str]]:
    counts = Counter()
    for key in responses:
        selector = json.loads(key)
        if not isinstance(selector, list) or len(selector) < 2 or not isinstance(selector[0], str):
            continue
        raw = selector[0]
        if raw == "solana_rpc" and selector[1] == "getAccountInfo":
            source, path = "solana", "solana:getAccountInfo"
        elif raw.startswith("/api/v3/"):
            source, path = "coingecko", raw.removeprefix("/api/v3")
        elif raw.startswith("/fred/"):
            source, path = "fred", raw
        elif raw == TGA:
            source, path = "treasury", raw
        elif raw in {SOFR, REPO}:
            source, path = "nyfed", raw
        else:
            continue
        count = 1 if call_counts is None else call_counts.get(key, 0)
        if type(count) is not int or count < 0:
            raise ValueError("Invalid snapshot call count")
        for endpoint, pattern in _TEMPLATES[source]:
            if pattern.fullmatch(path):
                counts[source, endpoint] += count
                break
    return counts


def catalogue_rows(counts: dict) -> list[dict]:
    return [
        {"source": source, "group": group, "endpoints": [
            {"endpoint": endpoint, "purpose": purpose, "count": counts.get((source, endpoint), 0)}
            for endpoint, purpose in entries
        ]}
        for source, group, entries in GROUPS
    ]
