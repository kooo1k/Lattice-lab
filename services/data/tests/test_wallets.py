"""Tests for CoinGecko Onchain Wallet endpoints: holdings, PnL, trades, transfers (DA-26)."""
from __future__ import annotations

import pytest
from lattice_data.recorded_fixtures import make_recorded_coingecko_adapter
from lattice_data.wallets import (
    NATIVE_SOL_ADDRESS,
    RECORDED_FIXTURE_WALLET,
    is_valid_solana_address,
    resolve_wallet_token_instrument_id,
)


def test_wallet_holdings_pnl_trades_and_transfers_from_recorded_fixtures() -> None:
    adapter = make_recorded_coingecko_adapter()

    holdings = adapter.fetch_wallet_holdings(RECORDED_FIXTURE_WALLET)
    assert holdings.wallet == RECORDED_FIXTURE_WALLET
    assert holdings.total_holdings == 7
    assert holdings.total_value_usd > 3000.0
    assert len(holdings.balances) == 7
    assert holdings.provenance.source == "coingecko"
    assert holdings.provenance.endpoint == "/onchain/wallets/{address}/balances"

    native_sol = holdings.balances[0]
    assert native_sol.address == NATIVE_SOL_ADDRESS
    assert native_sol.token_type == "native"
    assert native_sol.instrument_id == "sol"
    assert native_sol.amount > 19.0
    assert native_sol.price_usd is not None and native_sol.price_usd > 0.0

    usdc = next(b for b in holdings.balances if b.symbol == "USDC")
    assert usdc.instrument_id == "usdc"
    assert usdc.value_usd is not None and usdc.value_usd > 1000.0

    pnl = adapter.fetch_wallet_pnl(RECORDED_FIXTURE_WALLET)
    assert pnl.wallet == RECORDED_FIXTURE_WALLET
    assert pnl.total_realized_pnl_usd > 2900.0
    assert pnl.total_tokens >= len(pnl.token_stats) > 0
    assert pnl.provenance.source == "coingecko"
    assert pnl.provenance.endpoint == "/onchain/wallets/{address}/pnl"
    sol_pnl = next(t for t in pnl.token_stats if t.instrument_id == "sol")
    assert sol_pnl.total_buy_count > 0
    assert sol_pnl.total_sell_count > 0
    assert sol_pnl.realized_pnl_usd is not None

    trades, trades_prov = adapter.fetch_wallet_trades(RECORDED_FIXTURE_WALLET)
    assert len(trades) > 10
    assert trades_prov.source == "coingecko"
    assert trades_prov.endpoint == "/onchain/networks/{network}/wallets/{address}/trades"
    assert trades[0].kind in ("buy", "sell")
    assert trades[0].pool_address != ""
    assert trades[0].tx_hash != ""
    assert trades[0].from_token_amount > 0.0

    transfers, transfers_prov = adapter.fetch_wallet_transfers(RECORDED_FIXTURE_WALLET)
    assert len(transfers) > 10
    assert transfers_prov.source == "coingecko"
    assert transfers_prov.endpoint == "/onchain/networks/{network}/wallets/{address}/transfers"
    assert {t.direction for t in transfers} <= {"in", "out"}
    assert transfers[0].tx_hash != ""
    assert transfers[0].amount > 0.0

    # API calls panel logs all four templated wallet endpoints
    logged_endpoints = {entry["endpoint"] for entry in adapter.calls()}
    assert {
        "/onchain/wallets/{address}/balances",
        "/onchain/wallets/{address}/pnl",
        "/onchain/networks/{network}/wallets/{address}/trades",
        "/onchain/networks/{network}/wallets/{address}/transfers",
    } <= logged_endpoints

    # Source health includes the 'wallets' feed
    assert "wallets" in adapter.health().feeds


def test_wallet_validation_and_spoof_resistant_instrument_mapping() -> None:
    assert is_valid_solana_address(RECORDED_FIXTURE_WALLET) is True
    assert is_valid_solana_address("not-a-valid-pubkey!") is False

    # Verified NVDAx mint resolves to canonical 'nvdax'
    assert (
        resolve_wallet_token_instrument_id(
            address="Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh",
            symbol="NVDAx",
        )
        == "nvdax"
    )

    # Spoofed SPL token claiming symbol 'NVDAx' with an unverified mint must NOT map to 'nvdax'
    spoof_id = resolve_wallet_token_instrument_id(
        address="4CxjZyMNoF1p6eXHXHv1TWpS2X47CuUmLwtGe18spump",
        symbol="NVDAx",
        coingecko_coin_id=None,
    )
    assert spoof_id == "spl:4CxjZyMNoF1p6eXHXHv1TWpS2X47CuUmLwtGe18spump"

    adapter = make_recorded_coingecko_adapter()
    with pytest.raises(ValueError, match="Invalid Solana wallet address"):
        adapter.fetch_wallet_holdings("invalid_wallet!!")
