"""Offline recorded-response transports for fixture mode (LATTICE_FIXTURES=1).

Serves authentic recorded API payloads stored under services/data/fixtures/
without touching the network.
"""
from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path

import httpx

from lattice_data.adapters.coingecko import CoinGeckoAdapter
from lattice_data.adapters.fred import FredAdapter
from lattice_data.coingecko_client import CoinGeckoClient
from lattice_data.fred_client import FredClient

FIXTURES_ROOT = Path(__file__).resolve().parents[1] / "fixtures"
RECORDED_AS_OF = datetime(2026, 12, 11, 14, 31, 0, tzinfo=UTC)


def make_recorded_coingecko_transport(
    fixtures_dir: Path | None = None,
) -> httpx.MockTransport:
    """Create an httpx.MockTransport backed by services/data/fixtures/coingecko/."""
    cg_dir = (fixtures_dir or FIXTURES_ROOT) / "coingecko"

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("/key"):
            return httpx.Response(
                200,
                json={
                    "plan": "Pro",
                    "rate_limit_request_per_minute": 500,
                    "monthly_call_credit": 500000,
                    "current_total_monthly_calls": 12500,
                },
            )

        if path.endswith("/rwas/list"):
            target = cg_dir / "rwas_list.json"
            if target.is_file():
                return httpx.Response(200, json=json.loads(target.read_text(encoding="utf-8")))

        if path.endswith("/rwas/markets"):
            target = cg_dir / "rwas_markets_page1.json"
            if target.is_file():
                return httpx.Response(200, json=json.loads(target.read_text(encoding="utf-8")))

        if path.endswith("/coins/categories/list"):
            target = cg_dir / "coins_categories_list.json"
            if target.is_file():
                return httpx.Response(200, json=json.loads(target.read_text(encoding="utf-8")))

        if path.endswith("/coins/markets"):
            category = (request.url.params.get("category") or "").replace("-", "_")
            target = cg_dir / f"coins_markets_{category}.json"
            if target.is_file():
                return httpx.Response(200, json=json.loads(target.read_text(encoding="utf-8")))

        if path.endswith("/onchain/pools/megafilter"):
            preset = request.url.params.get("quote_token_preset")
            fname = (
                "onchain_megafilter_solana_rwa_stock.json"
                if preset == "rwa_stock"
                else "onchain_megafilter_solana.json"
            )
            target = cg_dir / fname
            if target.is_file():
                return httpx.Response(200, json=json.loads(target.read_text(encoding="utf-8")))

        marker_tok_info = "/onchain/networks/solana/tokens/"
        if marker_tok_info in path and path.endswith("/info"):
            addr = path.split(marker_tok_info, 1)[1][: -len("/info")]
            target = cg_dir / f"onchain_solana_token_info_{addr}.json"
            if target.is_file():
                return httpx.Response(200, json=json.loads(target.read_text(encoding="utf-8")))

        if marker_tok_info in path and path.endswith("/pools"):
            addr = path.split(marker_tok_info, 1)[1][: -len("/pools")]
            target = cg_dir / f"onchain_solana_token_pools_{addr}.json"
            if target.is_file():
                return httpx.Response(200, json=json.loads(target.read_text(encoding="utf-8")))

        if marker_tok_info in path:
            addr = path.split(marker_tok_info, 1)[1]
            if "/" not in addr:
                target = cg_dir / f"onchain_solana_token_{addr}.json"
                if target.is_file():
                    return httpx.Response(200, json=json.loads(target.read_text(encoding="utf-8")))

        if path.endswith("/onchain/networks/solana/pools"):
            target = cg_dir / "onchain_solana_pools.json"
            if target.is_file():
                return httpx.Response(200, json=json.loads(target.read_text(encoding="utf-8")))

        if path.endswith("/onchain/networks/solana/new_pools"):
            target = cg_dir / "onchain_solana_new_pools.json"
            if target.is_file():
                return httpx.Response(200, json=json.loads(target.read_text(encoding="utf-8")))

        marker_sol_pools = "/onchain/networks/solana/pools/"
        if marker_sol_pools in path:
            rest = path.split(marker_sol_pools, 1)[1]
            if "/ohlcv/" in rest:
                pool_addr, timeframe = rest.split("/ohlcv/", 1)
                target = cg_dir / f"onchain_solana_pool_ohlcv_{timeframe}_{pool_addr}.json"
                if target.is_file():
                    return httpx.Response(200, json=json.loads(target.read_text(encoding="utf-8")))
            elif "/" not in rest:
                target = cg_dir / f"onchain_solana_pool_{rest}.json"
                if target.is_file():
                    return httpx.Response(200, json=json.loads(target.read_text(encoding="utf-8")))

        marker_coins = "/coins/"
        suffix_range = "/market_chart/range"
        if marker_coins in path and path.endswith(suffix_range):
            coin_id = path.split(marker_coins, 1)[1][: -len(suffix_range)]
            target = cg_dir / f"coins_{coin_id}_daily_2y.json"
            if target.is_file():
                return httpx.Response(200, json=json.loads(target.read_text(encoding="utf-8")))

        marker_rwas = "/rwas/"
        suffix_chart = "/market_chart"
        if marker_rwas in path and path.endswith(suffix_chart):
            rwa_id = path.split(marker_rwas, 1)[1][: -len(suffix_chart)]
            days = request.url.params.get("days")
            interval = request.url.params.get("interval")
            if days == "1" and interval is None:
                target = cg_dir / f"rwas_{rwa_id}_5m_1d.json"
            elif interval == "hourly":
                target = cg_dir / f"rwas_{rwa_id}_hourly_100d.json"
            else:
                target = cg_dir / f"rwas_{rwa_id}_daily_2y.json"
            if target.is_file():
                return httpx.Response(200, json=json.loads(target.read_text(encoding="utf-8")))

        return httpx.Response(
            404,
            json={"status": {"error_message": f"No recorded CoinGecko fixture for {path}"}},
        )

    return httpx.MockTransport(handler)


def make_recorded_coingecko_adapter(
    fixtures_dir: Path | None = None,
) -> CoinGeckoAdapter:
    """Build a CoinGeckoAdapter backed by recorded responses under services/data/fixtures."""
    client = CoinGeckoClient(
        api_key="recorded-fixture-mode",
        transport=make_recorded_coingecko_transport(fixtures_dir),
        now_fn=lambda: RECORDED_AS_OF,
    )
    return CoinGeckoAdapter(client, now_fn=lambda: RECORDED_AS_OF)


def make_recorded_fred_transport(
    fixtures_dir: Path | None = None,
) -> httpx.MockTransport:
    """Create an httpx.MockTransport backed by services/data/fixtures/fred/."""
    fred_dir = (fixtures_dir or FIXTURES_ROOT) / "fred"

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/series/observations"):
            series_id = (request.url.params.get("series_id") or "").upper()
            target = fred_dir / f"{series_id}.json"
            if target.is_file():
                return httpx.Response(200, json=json.loads(target.read_text(encoding="utf-8")))
        return httpx.Response(
            404,
            json={"error_code": 404, "error_message": f"No recorded FRED fixture for {request.url.path}"},
        )

    return httpx.MockTransport(handler)


def make_recorded_fred_adapter(
    fixtures_dir: Path | None = None,
) -> FredAdapter:
    """Build a FredAdapter backed by recorded responses under services/data/fixtures."""
    client = FredClient(
        api_key="recorded-fixture-mode",
        transport=make_recorded_fred_transport(fixtures_dir),
        now_fn=lambda: RECORDED_AS_OF,
    )
    return FredAdapter(client, now_fn=lambda: RECORDED_AS_OF)

