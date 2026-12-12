"""Tests for CoinGecko categories and tokenized-stock / tokenized-gold mapping (DA-04)."""
from __future__ import annotations

from datetime import UTC, datetime

from lattice_contracts.models import Series
from lattice_data.categories import (
    TOKENIZED_GOLD_CATEGORY,
    TOKENIZED_STOCK_CATEGORY,
    TOKENIZED_STOCK_SOLANA_MINTS,
    XSTOCKS_CATEGORY,
    classify_coin_category,
    infer_underlying_ticker,
    resolve_tokenized_asset,
)
from lattice_data.recorded_fixtures import make_recorded_coingecko_adapter


def test_list_categories_and_category_classification() -> None:
    adapter = make_recorded_coingecko_adapter()
    all_cats = adapter.list_categories(rwa_only=False)
    rwa_cats = adapter.list_categories(rwa_only=True)

    assert len(all_cats) > 200
    rwa_ids = {c["category_id"] for c in rwa_cats}
    assert {TOKENIZED_STOCK_CATEGORY, TOKENIZED_GOLD_CATEGORY, XSTOCKS_CATEGORY} <= rwa_ids
    assert classify_coin_category([TOKENIZED_STOCK_CATEGORY]) == "tokenized_stock"
    assert classify_coin_category([TOKENIZED_GOLD_CATEGORY]) == "tokenized_commodity"


def test_bidirectional_tokenized_stock_and_gold_mapping() -> None:
    # Lookup by Solana SPL mint (NVDAx xStock)
    nvda = resolve_tokenized_asset(solana_mint="Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh")
    assert nvda is not None
    assert nvda.instrument_id == "nvdax"
    assert nvda.rwa_id == "nvidia"
    assert nvda.underlying == "NVDA"
    assert nvda.solana_mint in TOKENIZED_STOCK_SOLANA_MINTS

    # Lookup by CoinGecko gold token IDs (Tether Gold & PAX Gold -> RWA 'gold' / 'XAU')
    xaut = resolve_tokenized_asset(coingecko_coin_id="tether-gold")
    paxg = resolve_tokenized_asset(coingecko_coin_id="pax-gold")
    assert xaut is not None and xaut.rwa_id == "gold" and xaut.solana_mint is not None
    assert paxg is not None and paxg.rwa_id == "gold" and paxg.solana_mint is not None

    assert infer_underlying_ticker("TSLAx") == "TSLA"
    assert infer_underlying_ticker("xaut", category_id=TOKENIZED_GOLD_CATEGORY) == "XAU"


def test_map_tokenized_universe_and_fetch_xaut_via_rwa_gold() -> None:
    adapter = make_recorded_coingecko_adapter()
    universe = adapter.map_tokenized_universe()
    assert len(universe) >= 40

    by_coin = {row["coingeckoCoinId"]: row for row in universe}
    assert by_coin["nvidia-xstock"]["rwaId"] == "nvidia"
    assert by_coin["nvidia-xstock"]["instrumentId"] == "nvdax"
    assert by_coin["nvidia-xstock"]["solanaMint"] == "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh"
    assert by_coin["tether-gold"]["rwaId"] == "gold"
    assert by_coin["tether-gold"]["assetClass"] == "tokenized_commodity"
    assert by_coin["pax-gold"]["rwaId"] == "gold"

    # XAUt and PAXG instruments resolve directly to CoinGecko RWA 'gold' historical series
    xaut_inst = adapter.get_instrument("xaut")
    assert xaut_inst.ids.solana_mint == "AymATz4TCL9sWNEEV9Kvyz45CHVhDZ6kUgjTJPzLpU9P"
    series = adapter.fetch(
        xaut_inst,
        field="price",
        freq="1d",
        start=datetime(2026, 1, 1, 0, 0, tzinfo=UTC),
        end=datetime(2026, 12, 11, 0, 0, tzinfo=UTC),
    )
    validated = Series.model_validate(series.model_dump(by_alias=True))
    assert validated.instrument_id == "xaut"
    assert len(validated.points) >= 340
