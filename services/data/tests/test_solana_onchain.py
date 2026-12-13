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


def test_execution_cost_from_recorded_nvdax_and_sol_usdc_pool_trades() -> None:
    from datetime import UTC, datetime

    import numpy as np
    import pytest
    import statsmodels.api as sm

    from app.provider import DataProvider
    from app.studies import StudyEvaluator
    from lattice_contracts.models import StudyResult
    from lattice_data.adapters.coingecko import CoinGeckoAdapter
    from lattice_data.coingecko_client import CoinGeckoClient
    from lattice_data.recorded_fixtures import make_recorded_coingecko_transport

    as_of = datetime(2026, 12, 13, 3, 0, tzinfo=UTC)
    client = CoinGeckoClient(
        api_key="recorded-fixture-mode",
        transport=make_recorded_coingecko_transport(),
        now_fn=lambda: as_of,
    )
    provider = DataProvider([CoinGeckoAdapter(client, now_fn=lambda: as_of)], fixture_mode=True)
    evaluator = StudyEvaluator()

    def quote(pool_addr: str, notional: float) -> StudyResult:
        result = evaluator.run(
            provider,
            study_id="execution_cost",
            raw_params={"pool": pool_addr, "notionalUsd": notional},
            raw_range={"from": "2026-12-01T00:00:00Z", "to": "2026-12-13T03:00:00Z"},
        )
        return StudyResult.model_validate(result.model_dump(by_alias=True))

    def assert_bound_only(result: StudyResult, reason: str) -> None:
        data = result.payload.data
        assert data["unavailableReason"] == reason
        assert data["feeKnown"] is False and data["feeBps"] is None
        assert data["appliedCostBoundBps"] is None
        row = dict(zip(data["columns"], data["rows"][0], strict=True))
        assert row["impactPct"] is None and row["costUsd"] is None
        assert row["ciLowPct"] is None and row["ciHighPct"] is None
        bound = result.stats[-1]
        assert bound.name == "Full-range reserve scenario cap (%)"
        assert bound.value == row["upperBoundPct"] > 0 and bound.ci is None
        if reason == "insufficient trade sizes":
            assert len(result.stats) == 1 and data["ciUpperBoundBps"] is None
        else:
            assert result.stats[0].name == "95% upper impact bound (bp)"
            assert data["boundLabel"] == f"at most {data['ciUpperBoundBps']:.4g} bp (95%)"

    for pool_addr, min_trades, reason in (
        ("49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6", 100, "not distinguishable from zero"),  # NVDAx/USDC Raydium
        ("Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE", 100, None),  # SOL/USDC Orca (~$14M liquidity)
    ):
        validated = quote(pool_addr, 1000)
        assert validated.study_id == "execution_cost"
        assert validated.method.model == "Concentrated liquidity from pool trades"
        assert validated.payload.kind == "lens"
        data = validated.payload.data
        assert data["trades"] >= min_trades
        assert 0 < data["smallestTradeUsd"] <= 1000 <= data["largestTradeUsd"]
        if reason:
            assert_bound_only(validated, reason)
        else:
            volume, price, side = np.asarray(data["calibration"]["trades"]).T
            reference = sm.OLS(side[1:] * (price[1:] / price[:-1] - 1), sm.add_constant(volume[1:])).fit(
                cov_type="HAC", cov_kwds={"maxlags": 3, "use_correction": True}, use_t=False,
            )
            assert data["regressionP"] == pytest.approx(reference.pvalues[1])
            slope_lo, slope_hi = reference.conf_int()[1]
            if slope_lo <= 0:
                assert slope_lo <= reference.params[1] <= slope_hi
                assert_bound_only(validated, "not distinguishable from zero")
                assert data["calibration"]["fee"] is None
                upper = 10_000 * max(0., slope_hi) * 1000
                assert data["ciUpperBoundBps"] == pytest.approx(upper)
                assert data["impactBoundBps"] == pytest.approx(min(upper, data["reserveBoundBps"]))
            else:
                assert data["unavailableReason"] is None
                row = dict(zip(data["columns"], data["rows"][0], strict=True))
                assert validated.stats[0].ci is not None
                lo, hi = validated.stats[0].ci
                assert 0.0 <= lo <= validated.stats[0].value <= hi
                assert (row["ciLowPct"], row["impactPct"], row["ciHighPct"]) == (lo, validated.stats[0].value, hi)
                assert row["costUsd"] is None

        oversized = quote(pool_addr, data["largestTradeUsd"] * 2)
        assert oversized.params["notionalUsd"] > oversized.payload.data["largestTradeUsd"]
        assert_bound_only(oversized, "insufficient trade sizes")
        endpoints = {p.endpoint for p in validated.provenance}
        assert {
            "/onchain/networks/solana/pools/{address}",
            "/onchain/networks/solana/pools/{address}/trades",
        } <= endpoints
