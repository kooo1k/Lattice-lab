"""API tests for GET /portfolio/{wallet} and CoinGecko onchain holdings pricing (PF-02)."""
from __future__ import annotations

import httpx
import pytest
from app.main import app
from app.provider import DataProvider, set_provider_for_tests
from fastapi.testclient import TestClient
from lattice_contracts.models import Portfolio
from lattice_data.adapters.coingecko import CoinGeckoAdapter
from lattice_data.coingecko_client import CoinGeckoClient
from lattice_data.wallets import NATIVE_SOL_ADDRESS, RECORDED_FIXTURE_WALLET


def test_get_portfolio_in_fixture_mode_returns_recorded_solana_holdings(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    set_provider_for_tests(None, fixture_mode=True)
    api_client = TestClient(app)

    res = api_client.get(f"/portfolio/{RECORDED_FIXTURE_WALLET}")
    assert res.status_code == 200
    raw = res.json()
    assert "totalUsd" in raw
    assert "instrumentId" in raw["holdings"][0]

    portfolio = Portfolio.model_validate(raw)
    assert portfolio.wallet == RECORDED_FIXTURE_WALLET
    assert portfolio.total_usd > 3700.0
    # Native SOL + Wrapped SOL aggregate into a single 'sol' holding
    inst_ids = [h.instrument_id for h in portfolio.holdings]
    assert len(inst_ids) == len(set(inst_ids))
    by_id = {h.instrument_id: h for h in portfolio.holdings}
    assert {"sol", "usdc", "usdt"} <= set(by_id)
    assert by_id["sol"].amount == pytest.approx(19.887169884 + 10.280509919)
    assert by_id["sol"].priced is True
    assert by_id["sol"].value_usd is not None and by_id["sol"].value_usd > 1700.0
    assert sum(h.value_usd for h in portfolio.holdings if h.value_usd is not None) == pytest.approx(
        portfolio.total_usd
    )
    assert portfolio.provenance[0].source == "coingecko"
    assert portfolio.provenance[0].endpoint == "/onchain/wallets/{address}/balances"
    assert all(p.sample is True for p in portfolio.provenance)

    # Invalid Solana pubkey fails cleanly with 400 invalid_wallet
    bad_res = api_client.get("/portfolio/not-a-solana-wallet!!")
    assert bad_res.status_code == 400
    assert bad_res.json()["error"]["code"] == "invalid_wallet"


def test_get_portfolio_prices_unquoted_spl_holdings_via_coingecko_onchain(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("LATTICE_FIXTURES", "0")
    wallet = "2dGhoC5tg323WcnG9ff7QPnZmxKSHhwhoyzcdctSMo7J"
    nvdax_mint = "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh"
    unlisted_mint = "Unlisted11111111111111111111111111111111111"

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith(f"/onchain/wallets/{wallet}/balances"):
            return httpx.Response(
                200,
                json={
                    "data": {
                        "id": wallet,
                        "type": "wallet_balance",
                        "attributes": {
                            "wallet_address": wallet,
                            "total_value_usd": "300.0",
                            "total_holdings": 3,
                            "networks": [
                                {
                                    "network": "solana",
                                    "value_usd": "300.0",
                                    "holdings": 3,
                                    "last_updated_at": "2026-12-12T08:00:00Z",
                                }
                            ],
                            "balances": [
                                {
                                    "network": "solana",
                                    "address": NATIVE_SOL_ADDRESS,
                                    "token_type": "native",
                                    "name": "Solana",
                                    "symbol": "SOL",
                                    "decimals": 9,
                                    "coingecko_coin_id": "solana",
                                    "balance_raw": "5000000000",
                                    "balance": "5.0",
                                    "price_usd": "60.0",
                                    "value_usd": "300.0",
                                },
                                {
                                    "network": "solana",
                                    "address": nvdax_mint,
                                    "token_type": "spl",
                                    "name": "NVIDIA xStock",
                                    "symbol": "NVDAx",
                                    "decimals": 8,
                                    "coingecko_coin_id": None,
                                    "balance_raw": "1000000000",
                                    "balance": "10.0",
                                    "price_usd": None,
                                    "value_usd": None,
                                },
                                {
                                    "network": "solana",
                                    "address": unlisted_mint,
                                    "token_type": "spl",
                                    "name": "Mystery SPL",
                                    "symbol": "MYST",
                                    "decimals": 6,
                                    "coingecko_coin_id": None,
                                    "balance_raw": "500000000",
                                    "balance": "500.0",
                                    "price_usd": None,
                                    "value_usd": None,
                                },
                            ],
                        },
                    }
                },
            )
        if "/onchain/networks/solana/tokens/multi/" in path:
            return httpx.Response(
                200,
                json={
                    "data": [
                        {
                            "id": f"solana_{nvdax_mint}",
                            "type": "token",
                            "attributes": {
                                "address": nvdax_mint,
                                "symbol": "NVDAx",
                                "price_usd": "128.50",
                            },
                        }
                    ]
                },
            )
        return httpx.Response(404, json={})

    cg_client = CoinGeckoClient(api_key="dummy-key", transport=httpx.MockTransport(handler))
    live_provider = DataProvider([CoinGeckoAdapter(cg_client)], fixture_mode=False, store=None)
    set_provider_for_tests(live_provider, fixture_mode=False)
    api_client = TestClient(app)
    try:
        res = api_client.get(f"/portfolio/{wallet}")
        assert res.status_code == 200
        portfolio = Portfolio.model_validate(res.json())
        assert portfolio.wallet == wallet
        by_id = {h.instrument_id: h for h in portfolio.holdings}

        assert by_id["nvdax"].priced is True
        assert by_id["nvdax"].amount == 10.0
        assert by_id["nvdax"].value_usd == pytest.approx(1285.0)

        assert by_id["sol"].priced is True
        assert by_id["sol"].value_usd == pytest.approx(300.0)

        unlisted_key = f"spl:{unlisted_mint}"
        assert by_id[unlisted_key].priced is False
        assert by_id[unlisted_key].value_usd is None
        assert by_id[unlisted_key].amount == 500.0

        assert portfolio.total_usd == pytest.approx(1585.0)
        endpoints = [p.endpoint for p in portfolio.provenance]
        assert endpoints == [
            "/onchain/wallets/{address}/balances",
            "/onchain/networks/{network}/tokens/multi/{addresses}",
        ]
        assert all(p.sample is False for p in portfolio.provenance)
    finally:
        set_provider_for_tests(None, fixture_mode=False)
