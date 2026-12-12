"""CoinGecko sector categories and tokenized-stock / tokenized-gold mapping (DA-04).

Maps between Lattice Instrument IDs, CoinGecko RWA IDs (`/rwas/{id}`), CoinGecko
coin IDs (`/coins/{id}`), CoinGecko sector categories (`tokenized-stock`,
`tokenized-gold`, `xstocks-ecosystem`, etc.), underlying TradFi tickers, and
verified Solana SPL mint addresses.
"""
from __future__ import annotations

import re
from collections.abc import Sequence
from dataclasses import dataclass

from lattice_contracts.models import AssetClass, Instrument, InstrumentIds

TOKENIZED_STOCK_CATEGORY = "tokenized-stock"
TOKENIZED_GOLD_CATEGORY = "tokenized-gold"
TOKENIZED_COMMODITIES_CATEGORY = "tokenized-commodities"
TOKENIZED_ETF_CATEGORY = "tokenized-exchange-traded-funds-etfs"
XSTOCKS_CATEGORY = "xstocks-ecosystem"
RWA_CATEGORY = "real-world-assets-rwa"

RWA_CATEGORY_IDS: frozenset[str] = frozenset(
    {
        TOKENIZED_STOCK_CATEGORY,
        TOKENIZED_GOLD_CATEGORY,
        TOKENIZED_COMMODITIES_CATEGORY,
        TOKENIZED_ETF_CATEGORY,
        XSTOCKS_CATEGORY,
        "bstocks-ecosystem",
        "ondo-tokenized-assets",
        "remora-markets-tokenized-rstocks",
        "tokenized-products",
        "tokenized-silver",
        "tokenized-treasuries",
        "tokenized-t-bills",
        RWA_CATEGORY,
    }
)

_STOCK_CATEGORIES: frozenset[str] = frozenset(
    {
        TOKENIZED_STOCK_CATEGORY,
        TOKENIZED_ETF_CATEGORY,
        XSTOCKS_CATEGORY,
        "bstocks-ecosystem",
        "remora-markets-tokenized-rstocks",
        "four-meme-tokenized-stocks-4stock",
        "openstock-ecosystem",
        "prestocks-ecosystem",
        "robinhood-chain-stocks-ecosystem",
        "tokenized-pre-ipo-stocks",
    }
)

_COMMODITY_CATEGORIES: frozenset[str] = frozenset(
    {
        TOKENIZED_GOLD_CATEGORY,
        TOKENIZED_COMMODITIES_CATEGORY,
        "tokenized-silver",
        "tokenized-uranium",
        "tokenized-commodity-exchange-traded-products-etps",
        "goldfish-ecosystem",
    }
)

WSOL_MINT = "So11111111111111111111111111111111111111112"
USDC_SOLANA_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"


@dataclass(frozen=True)
class TokenizedAssetEntry:
    """Canonical cross-reference for a tokenized stock, ETF, or commodity."""

    instrument_id: str
    symbol: str
    name: str
    asset_class: AssetClass
    rwa_id: str
    coingecko_coin_id: str
    category_id: str
    underlying: str
    solana_mint: str | None = None

    def to_instrument(self) -> Instrument:
        return Instrument(
            id=self.instrument_id,
            symbol=self.symbol,
            name=self.name,
            asset_class=self.asset_class,
            calendar="24x7",
            ids=InstrumentIds(
                coingecko=self.rwa_id,
                solana_mint=self.solana_mint,
                underlying=self.underlying,
            ),
        )


TOKENIZED_ASSET_REGISTRY: tuple[TokenizedAssetEntry, ...] = (
    TokenizedAssetEntry(
        instrument_id="nvdax",
        symbol="NVDAx",
        name="Tokenized NVIDIA",
        asset_class="tokenized_stock",
        rwa_id="nvidia",
        coingecko_coin_id="nvidia-xstock",
        category_id=TOKENIZED_STOCK_CATEGORY,
        underlying="NVDA",
        solana_mint="Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
    ),
    TokenizedAssetEntry(
        instrument_id="tslax",
        symbol="TSLAx",
        name="Tokenized Tesla",
        asset_class="tokenized_stock",
        rwa_id="tesla",
        coingecko_coin_id="tesla-xstock",
        category_id=TOKENIZED_STOCK_CATEGORY,
        underlying="TSLA",
        solana_mint="XsDoVfqeBukxuZHWhdvWHBhgEHjGNst4MLodqsJHzoB",
    ),
    TokenizedAssetEntry(
        instrument_id="aaplx",
        symbol="AAPLx",
        name="Tokenized Apple",
        asset_class="tokenized_stock",
        rwa_id="apple",
        coingecko_coin_id="apple-xstock",
        category_id=TOKENIZED_STOCK_CATEGORY,
        underlying="AAPL",
        solana_mint="XsbEhLAtcf6HdfpFZ5xEMdqW8nfAvcsP5bdudRLJzJp",
    ),
    TokenizedAssetEntry(
        instrument_id="msftx",
        symbol="MSFTx",
        name="Tokenized Microsoft",
        asset_class="tokenized_stock",
        rwa_id="microsoft",
        coingecko_coin_id="microsoft-xstock",
        category_id=TOKENIZED_STOCK_CATEGORY,
        underlying="MSFT",
        solana_mint="XspzcW1PRtgf6Wj92HCiZdjzKCyFekVD8P5Ueh3dRMX",
    ),
    TokenizedAssetEntry(
        instrument_id="spyx",
        symbol="SPYx",
        name="Tokenized S&P 500 ETF",
        asset_class="tokenized_stock",
        rwa_id="spdr-s-p-500-etf-trust",
        coingecko_coin_id="sp500-xstock",
        category_id=TOKENIZED_ETF_CATEGORY,
        underlying="SPY",
        solana_mint="XsoCS1TfEyfFhfvj8EtZ528L3CaKBDBRqRapnBbDF2W",
    ),
    TokenizedAssetEntry(
        instrument_id="qqqx",
        symbol="QQQx",
        name="Tokenized Nasdaq-100 ETF",
        asset_class="tokenized_stock",
        rwa_id="invesco-qqq-etf",
        coingecko_coin_id="nasdaq-xstock",
        category_id=TOKENIZED_ETF_CATEGORY,
        underlying="QQQ",
        solana_mint="Xs8S1uUs1zvS2p7iwtsG3b6fkhpvmwz4GYU3gWAmWHZ",
    ),
    TokenizedAssetEntry(
        instrument_id="gold",
        symbol="XAU",
        name="Tokenized Gold",
        asset_class="tokenized_commodity",
        rwa_id="gold",
        coingecko_coin_id="gold-xstock",
        category_id=TOKENIZED_GOLD_CATEGORY,
        underlying="XAU",
        solana_mint="Xsv9hRk1z5ystj9MhnA7Lq4vjSsLwzL2nxrwmwtD3re",
    ),
    TokenizedAssetEntry(
        instrument_id="xaut",
        symbol="XAUt",
        name="Tether Gold",
        asset_class="tokenized_commodity",
        rwa_id="gold",
        coingecko_coin_id="tether-gold",
        category_id=TOKENIZED_GOLD_CATEGORY,
        underlying="XAU",
        solana_mint="AymATz4TCL9sWNEEV9Kvyz45CHVhDZ6kUgjTJPzLpU9P",
    ),
    TokenizedAssetEntry(
        instrument_id="paxg",
        symbol="PAXG",
        name="PAX Gold",
        asset_class="tokenized_commodity",
        rwa_id="gold",
        coingecko_coin_id="pax-gold",
        category_id=TOKENIZED_GOLD_CATEGORY,
        underlying="XAU",
        solana_mint="5GgRAEmv8ZxF2PR5hY72Qs5x1bnQ6UK2RbTPoqJ3wSwW",
    ),
)

_BY_INSTRUMENT: dict[str, TokenizedAssetEntry] = {
    e.instrument_id.lower(): e for e in TOKENIZED_ASSET_REGISTRY
}
_BY_MINT: dict[str, TokenizedAssetEntry] = {
    e.solana_mint: e for e in TOKENIZED_ASSET_REGISTRY if e.solana_mint is not None
}
_BY_COIN_ID: dict[str, TokenizedAssetEntry] = {
    e.coingecko_coin_id.lower(): e for e in TOKENIZED_ASSET_REGISTRY
}
_BY_RWA_ID: dict[str, TokenizedAssetEntry] = {}
_BY_UNDERLYING: dict[str, TokenizedAssetEntry] = {}
_BY_SYMBOL: dict[str, TokenizedAssetEntry] = {}
for _entry in TOKENIZED_ASSET_REGISTRY:
    _BY_RWA_ID.setdefault(_entry.rwa_id.lower(), _entry)
    _BY_UNDERLYING.setdefault(_entry.underlying.upper(), _entry)
    _BY_SYMBOL.setdefault(_entry.symbol.upper(), _entry)

TOKENIZED_STOCK_SOLANA_MINTS: frozenset[str] = frozenset(
    e.solana_mint
    for e in TOKENIZED_ASSET_REGISTRY
    if e.asset_class == "tokenized_stock" and e.solana_mint is not None
)


def resolve_tokenized_asset(
    *,
    instrument_id: str | None = None,
    solana_mint: str | None = None,
    coingecko_coin_id: str | None = None,
    rwa_id: str | None = None,
    underlying: str | None = None,
    symbol: str | None = None,
) -> TokenizedAssetEntry | None:
    """Resolve a tokenized stock or gold entry from any known identifier."""
    if instrument_id:
        hit = _BY_INSTRUMENT.get(instrument_id.strip().lower())
        if hit is not None:
            return hit
    if solana_mint:
        hit = _BY_MINT.get(solana_mint.strip())
        if hit is not None:
            return hit
    if coingecko_coin_id:
        cid = coingecko_coin_id.strip().lower()
        hit = _BY_COIN_ID.get(cid) or _BY_RWA_ID.get(cid)
        if hit is not None:
            return hit
        if cid == "tether-gold-tokens":
            return _BY_INSTRUMENT.get("xaut")
    if rwa_id:
        hit = _BY_RWA_ID.get(rwa_id.strip().lower())
        if hit is not None:
            return hit
    if underlying:
        hit = _BY_UNDERLYING.get(underlying.strip().upper())
        if hit is not None:
            return hit
    if symbol:
        sym_up = symbol.strip().upper()
        hit = _BY_SYMBOL.get(sym_up) or _BY_UNDERLYING.get(sym_up.rstrip("X"))
        if hit is not None:
            return hit
    return None


def classify_coin_category(category_ids: Sequence[str]) -> AssetClass | None:
    """Map CoinGecko category slugs to a Lattice tokenized AssetClass, if applicable."""
    lowered = {c.strip().lower() for c in category_ids if c}
    if lowered & _COMMODITY_CATEGORIES:
        return "tokenized_commodity"
    if lowered & _STOCK_CATEGORIES:
        return "tokenized_stock"
    return None


_TOKEN_SUFFIX_RE = re.compile(r"[xXbBrR]$")


def infer_underlying_ticker(symbol: str, *, category_id: str | None = None) -> str:
    """Infer the underlying TradFi ticker (e.g. NVDAx -> NVDA, XAUt -> XAU)."""
    raw = symbol.strip().upper()
    if not raw:
        return raw
    if category_id == TOKENIZED_GOLD_CATEGORY or raw in ("XAU", "XAUT", "XAUT0", "PAXG", "GLDX", "KAU"):
        return "XAU"
    known = resolve_tokenized_asset(symbol=raw)
    if known is not None:
        return known.underlying
    if len(raw) >= 3 and _TOKEN_SUFFIX_RE.search(raw):
        return raw[:-1]
    return raw
