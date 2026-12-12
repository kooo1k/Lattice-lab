"""Tests for CoinGecko megafilter with honeypot checks and rwa_stock quote preset (DA-27)."""
from __future__ import annotations

from datetime import UTC, datetime

import httpx
import pytest
from app.main import app
from app.provider import set_provider_for_tests
from fastapi.testclient import TestClient
from lattice_contracts.models import StudyResult
from lattice_data.coingecko_client import CoinGeckoClient
from lattice_data.onchain import RWA_STOCK_QUOTE_PRESET, megafilter_pools
from lattice_data.recorded_fixtures import make_recorded_coingecko_adapter


def test_megafilter_rwa_stock_preset_resolves_tokenized_stock_quotes() -> None:
    adapter = make_recorded_coingecko_adapter()
    pools, prov = adapter.fetch_rwa_stock_quote_pools()

    assert len(pools) > 0
    assert prov.source == "coingecko"
    assert prov.endpoint == "/onchain/pools/megafilter"
    # Recorded pools quoted in xStocks (e.g. NVDAx / SPYx / TSLAx) resolve to Lattice RWA instruments
    assert any(p.get("quote_rwa_instrument_id") is not None for p in pools)


def test_megafilter_sends_honeypot_check_and_excludes_flagged_pools() -> None:
    seen_params: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/onchain/pools/megafilter"):
            seen_params.update(dict(request.url.params))
            return httpx.Response(
                200,
                json={
                    "data": [
                        {
                            "id": "solana_pool_good",
                            "type": "pool",
                            "attributes": {
                                "address": "pool_good",
                                "name": "GOOD / NVDAx",
                                "base_token_price_usd": "1.25",
                                "quote_token_price_usd": "135.0",
                                "reserve_in_usd": "45000",
                                "pool_created_at": "2026-12-10T00:00:00Z",
                                "volume_usd": {"h24": "85000"},
                                "transactions": {"h24": {"buys": 120, "sells": 95}},
                            },
                            "relationships": {
                                "base_token": {"data": {"id": "solana_mint_good", "type": "token"}},
                                "quote_token": {
                                    "data": {
                                        "id": "solana_Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
                                        "type": "token",
                                    }
                                },
                                "dex": {"data": {"id": "raydium", "type": "dex"}},
                            },
                        },
                        {
                            "id": "solana_pool_scanner_hp",
                            "type": "pool",
                            "attributes": {
                                "address": "pool_scanner_hp",
                                "name": "TRAP1 / NVDAx",
                                "base_token_price_usd": "0.02",
                                "reserve_in_usd": "30000",
                                "pool_created_at": "2026-12-11T00:00:00Z",
                                "volume_usd": {"h24": "25000"},
                                "transactions": {"h24": {"buys": 40, "sells": 5}},
                            },
                            "relationships": {
                                "base_token": {"data": {"id": "solana_mint_hp", "type": "token"}},
                                "quote_token": {
                                    "data": {
                                        "id": "solana_Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
                                        "type": "token",
                                    }
                                },
                                "dex": {"data": {"id": "raydium", "type": "dex"}},
                            },
                        },
                        {
                            "id": "solana_pool_zero_sell_trap",
                            "type": "pool",
                            "attributes": {
                                "address": "pool_zero_sell_trap",
                                "name": "TRAP2 / NVDAx",
                                "base_token_price_usd": "0.05",
                                "reserve_in_usd": "28000",
                                "pool_created_at": "2026-12-11T02:00:00Z",
                                "volume_usd": {"h24": "18000"},
                                "transactions": {"h24": {"buys": 65, "sells": 0}},
                            },
                            "relationships": {
                                "base_token": {"data": {"id": "solana_mint_trap2", "type": "token"}},
                                "quote_token": {
                                    "data": {
                                        "id": "solana_Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
                                        "type": "token",
                                    }
                                },
                                "dex": {"data": {"id": "meteora", "type": "dex"}},
                            },
                        },
                        {
                            "id": "solana_pool_non_rwa",
                            "type": "pool",
                            "attributes": {
                                "address": "pool_non_rwa",
                                "name": "MEME / SOL",
                                "base_token_price_usd": "0.10",
                                "reserve_in_usd": "50000",
                                "pool_created_at": "2026-12-10T00:00:00Z",
                                "volume_usd": {"h24": "40000"},
                                "transactions": {"h24": {"buys": 60, "sells": 50}},
                            },
                            "relationships": {
                                "base_token": {"data": {"id": "solana_mint_meme", "type": "token"}},
                                "quote_token": {
                                    "data": {
                                        "id": "solana_So11111111111111111111111111111111111111112",
                                        "type": "token",
                                    }
                                },
                                "dex": {"data": {"id": "raydium", "type": "dex"}},
                            },
                        },
                        {
                            "id": "solana_pool_implausible",
                            "type": "pool",
                            "attributes": {
                                "address": "pool_implausible",
                                "name": "SLUSD / NVDAx",
                                "base_token_price_usd": "1.0",
                                "reserve_in_usd": "551759826297.13",
                                "pool_created_at": "2026-12-01T00:00:00Z",
                                "volume_usd": {"h24": "5000000"},
                                "transactions": {"h24": {"buys": 50, "sells": 50}},
                            },
                            "relationships": {
                                "base_token": {"data": {"id": "solana_mint_slusd", "type": "token"}},
                                "quote_token": {
                                    "data": {
                                        "id": "solana_Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
                                        "type": "token",
                                    }
                                },
                                "dex": {"data": {"id": "raydium", "type": "dex"}},
                            },
                        },
                    ],
                    "included": [],
                },
            )
        if request.url.path.endswith("/tokens/mint_good/info"):
            return httpx.Response(
                200,
                json={
                    "data": {
                        "attributes": {
                            "is_honeypot": "no",
                            "gt_score": 84.5,
                            "holders": {"distribution_percentage": {"top_10": "22.4"}},
                        }
                    }
                },
            )
        if request.url.path.endswith("/tokens/mint_hp/info"):
            return httpx.Response(
                200,
                json={
                    "data": {
                        "attributes": {
                            "is_honeypot": "yes",
                            "gt_score": 12.0,
                            "holders": {"distribution_percentage": {"top_10": "91.0"}},
                        }
                    }
                },
            )
        return httpx.Response(404, json={})

    cg_client = CoinGeckoClient(api_key="dummy-key", transport=httpx.MockTransport(handler))
    pools, prov = megafilter_pools(
        cg_client,
        networks="solana",
        quote_token_preset=RWA_STOCK_QUOTE_PRESET,
        exclude_honeypots=True,
        min_liquidity_usd=10_000.0,
        now_utc=datetime(2026, 12, 12, 0, 0, tzinfo=UTC),
    )

    assert seen_params["checks"] == "no_honeypot"
    assert seen_params["include_unknown_honeypot_tokens"] == "true"
    assert seen_params["quote_token_preset"] == "rwa_stock"

    assert [p["address"] for p in pools] == ["pool_good"]
    assert pools[0]["quote_rwa_instrument_id"] == "nvdax"
    assert pools[0]["top_10_holder_pct"] == 22.4
    hp_steps = [s for s in prov.cleaning if s.kind == "honeypot_exclude"]
    assert len(hp_steps) == 1 and hp_steps[0].count == 2
    outlier_steps = [s for s in prov.cleaning if s.kind == "outlier_cap"]
    assert len(outlier_steps) == 1 and outlier_steps[0].count == 1
    assert "SLUSD / NVDAx" in outlier_steps[0].detail


def test_get_onchain_screen_endpoint_contract(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    set_provider_for_tests(None, fixture_mode=True)
    api_client = TestClient(app)

    res = api_client.get(
        "/onchain/screen?minLiquidityUsd=&minAgeHours=&maxTop10Pct=&excludeHoneypots=true"
    )
    assert res.status_code == 200
    sr = StudyResult.model_validate(res.json())
    assert sr.study_id == "onchain_screen"
    assert sr.payload.kind == "lens"
    assert sr.payload.lens == "table"
    assert len(sr.payload.data["columns"]) == 8
    assert len(sr.payload.data["rows"]) > 0
    assert sr.provenance[0].endpoint == "/onchain/pools/megafilter"
    assert sr.provenance[0].sample is True
    # Implausible liquidity pool (SLUSD / 92C at $551.76B) is excluded and logged as outlier_cap
    pool_names = [row[0] for row in sr.payload.data["rows"]]
    assert not any("SLUSD" in str(name) for name in pool_names)
    assert all(float(row[2]) <= 1_000_000_000.0 for row in sr.payload.data["rows"])
    assert any(
        step.kind == "outlier_cap" and "SLUSD" in step.detail
        for step in sr.provenance[0].cleaning
    )

    res_rwa = api_client.get("/onchain/screen?quoteTokenPreset=rwa_stock&excludeHoneypots=true")
    assert res_rwa.status_code == 200
    sr_rwa = StudyResult.model_validate(res_rwa.json())
    assert sr_rwa.params["quoteTokenPreset"] == "rwa_stock"
    assert len(sr_rwa.payload.data["rows"]) > 0
    assert all(row[7] is not None for row in sr_rwa.payload.data["rows"])

    # No 404 token-info errors recorded in /sources/calls across both screen queries
    calls_res = api_client.get("/sources/calls")
    assert calls_res.status_code == 200
    for entry in calls_res.json():
        for call in entry.get("calls", []):
            assert call.get("status") != 404, f"Unexpected 404 in source_calls: {entry}"

    # Also listed in GET /studies and executable via POST /studies/run
    cat_res = api_client.get("/studies")
    assert cat_res.status_code == 200
    assert any(d["id"] == "onchain_screen" for d in cat_res.json())

    run_res = api_client.post(
        "/studies/run",
        json={
            "studyId": "onchain_screen",
            "params": {
                "minLiquidityUsd": 10000,
                "excludeHoneypots": "true",
                "quoteTokenPreset": "rwa_stock",
            },
            "range": {"from": "2026-12-01T00:00:00Z", "to": "2026-12-12T00:00:00Z"},
        },
    )
    assert run_res.status_code == 200
    sr_post = StudyResult.model_validate(run_res.json())
    assert sr_post.study_id == "onchain_screen"
    assert sr_post.payload.kind == "lens"
    assert sr_post.payload.lens == "table"
    assert sr_post.range.from_ == "2026-12-01T00:00:00Z"
    assert len(sr_post.payload.data["rows"]) > 0

