"""Tests for CoinGecko Onchain Solana pools, new pools, token info, and pool OHLCV (DA-03)."""
from __future__ import annotations

from datetime import UTC, datetime

from lattice_contracts.models import Instrument, InstrumentIds, Series
from lattice_data.recorded_fixtures import make_recorded_coingecko_adapter

NVDAX_SOLANA_MINT = "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh"
NVDAX_USDC_POOL = "49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6"


def test_solana_pools_and_new_pools_from_recorded_responses() -> None:
    adapter = make_recorded_coingecko_adapter()

    top_pools, top_prov = adapter.fetch_solana_pools(min_liquidity_usd=10_000.0)
    assert len(top_pools) > 0
    assert top_prov.source == "coingecko"
    assert top_prov.endpoint == "/onchain/networks/solana/pools"
    assert all(p["network"] == "solana" for p in top_pools)
    assert all(float(p["reserve_in_usd"]) >= 10_000.0 for p in top_pools)

    new_pools, new_prov = adapter.fetch_solana_new_pools(exclude_honeypots=True)
    assert len(new_pools) > 0
    assert new_prov.endpoint == "/onchain/networks/solana/new_pools"
    assert all(not p["is_honeypot"] for p in new_pools)

    single_pool, single_prov = adapter.fetch_solana_pool(NVDAX_USDC_POOL)
    assert single_pool["address"] == NVDAX_USDC_POOL
    assert "NVDAx" in single_pool["name"]
    assert single_prov.endpoint == "/onchain/networks/solana/pools/{address}"


def test_solana_token_info_and_token_pools() -> None:
    adapter = make_recorded_coingecko_adapter()

    info = adapter.fetch_solana_token_info(NVDAX_SOLANA_MINT)
    assert info.address == NVDAX_SOLANA_MINT
    assert info.rwa_instrument_id == "nvdax"
    assert info.price_usd is not None and info.price_usd > 10.0
    assert info.total_reserve_in_usd is not None and info.total_reserve_in_usd > 10_000.0
    assert info.gt_score is not None and info.gt_score > 50.0
    assert info.top_10_holder_pct is not None and 0.0 < info.top_10_holder_pct <= 100.0
    assert {p.endpoint for p in info.provenance} == {
        "/onchain/networks/solana/tokens/{address}",
        "/onchain/networks/solana/tokens/{address}/info",
    }

    token_pools, pools_prov = adapter.fetch_solana_token_pools(NVDAX_SOLANA_MINT)
    assert len(token_pools) > 0
    assert any(p["address"] == NVDAX_USDC_POOL for p in token_pools)
    assert pools_prov.endpoint == "/onchain/networks/solana/tokens/{address}/pools"


def test_solana_pool_ohlcv_history_and_solana_token_instrument_fetch() -> None:
    adapter = make_recorded_coingecko_adapter()

    candles_h, meta_h, prov_h = adapter.fetch_solana_pool_ohlcv(
        NVDAX_USDC_POOL,
        timeframe="hour",
        limit=240,
    )
    assert len(candles_h) >= 100
    assert [c.ts for c in candles_h] == sorted(c.ts for c in candles_h)
    assert all(c.high >= c.low and c.close > 10.0 for c in candles_h)
    assert meta_h.get("base", {}).get("address") == NVDAX_SOLANA_MINT
    assert prov_h.endpoint == "/onchain/networks/solana/pools/{address}/ohlcv/hour"

    hourly_series = adapter.fetch_solana_pool_series(
        NVDAX_USDC_POOL,
        instrument_id="nvdax_usdc_pool",
        field="price",
        freq="1h",
    )
    validated_h = Series.model_validate(hourly_series.model_dump(by_alias=True))
    assert validated_h.freq == "1h"
    assert len(validated_h.points) >= 100
    assert validated_h.provenance.endpoint == "/onchain/networks/solana/pools/{address}/ohlcv/hour"

    # CoinGeckoAdapter.fetch() supports asset_class="solana_token" via deepest Solana DEX pool OHLCV
    spl_inst = Instrument(
        id="nvdax_spl",
        symbol="NVDAx",
        name="NVDAx SPL Token",
        asset_class="solana_token",
        calendar="24x7",
        ids=InstrumentIds(solana_mint=NVDAX_SOLANA_MINT),
    )
    daily_spl = adapter.fetch(
        spl_inst,
        field="volume",
        freq="1d",
        start=datetime(2026, 7, 1, 0, 0, tzinfo=UTC),
        end=datetime(2026, 12, 12, 23, 59, tzinfo=UTC),
    )
    validated_d = Series.model_validate(daily_spl.model_dump(by_alias=True))
    assert validated_d.instrument_id == "nvdax_spl"
    assert validated_d.field == "volume"
    assert validated_d.freq == "1d"
    assert len(validated_d.points) >= 100
    assert validated_d.provenance.endpoint == "/onchain/networks/solana/pools/{address}/ohlcv/day"
