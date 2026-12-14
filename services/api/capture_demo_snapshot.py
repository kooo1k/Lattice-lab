"""Capture the public upstream market data used by the two demo workspaces."""
import argparse
from datetime import UTC, datetime, timedelta
import gzip
import json
from pathlib import Path
from tempfile import NamedTemporaryFile

import httpx
from lattice_data.adapters.coingecko import XSTOCKS_LAUNCH_START, CoinGeckoAdapter
from lattice_data.adapters.fred import FredAdapter
from lattice_data.adapters.public_macro import PublicMacroAdapter, PublicMacroClient, make_recorded_public_macro_transport
from lattice_data.coingecko_client import CoinGeckoAPIError, CoinGeckoClient, load_dotenv
from lattice_data.fred_client import FredClient
from lattice_data.recorded_fixtures import (
    RECORDED_AS_OF,
    make_recorded_coingecko_transport,
    make_recorded_fred_transport,
    make_recorded_solana_transport,
)
from lattice_data.solana_fees import DEMO_EXECUTION_POOLS, SolanaRpcClient
from lattice_data.storage import default_field_for_instrument
from lattice_data.wallets import RECORDED_FIXTURE_WALLET

from app.provider import DataProvider
from app.snapshot import SnapshotRecorder, snapshot_path


def capture_snapshot(path: Path, *, recorded: bool = False) -> datetime:
    captured = RECORDED_AS_OF if recorded else datetime.now(UTC)
    coin_tape = SnapshotRecorder(make_recorded_coingecko_transport() if recorded else httpx.HTTPTransport())
    fred_tape = SnapshotRecorder(make_recorded_fred_transport() if recorded else httpx.HTTPTransport())
    solana_tape = SnapshotRecorder(make_recorded_solana_transport() if recorded else httpx.HTTPTransport())
    nyfed_tape = SnapshotRecorder(make_recorded_public_macro_transport() if recorded else httpx.HTTPTransport())
    treasury_tape = SnapshotRecorder(make_recorded_public_macro_transport() if recorded else httpx.HTTPTransport())

    def clock() -> datetime:
        return captured

    if not recorded:
        load_dotenv()
    no_key = "" if recorded else None
    nyfed = PublicMacroClient("nyfed", transport=nyfed_tape, now_fn=clock)
    treasury = PublicMacroClient("treasury", transport=treasury_tape, now_fn=clock)
    with CoinGeckoClient(api_key=no_key, transport=coin_tape, now_fn=clock) as cg, FredClient(
        api_key=no_key, transport=fred_tape, now_fn=clock,
    ) as fred, SolanaRpcClient(
        rpc_url="https://recorded-fixture.invalid" if recorded else None,
        transport=solana_tape,
        now_fn=clock,
    ) as solana_rpc, nyfed.http, treasury.http:
        if not recorded and not (cg.has_api_key and fred.has_api_key):
            raise ValueError("Set COINGECKO_API_KEY and FRED_API_KEY before capturing live data")
        provider = DataProvider(
            [CoinGeckoAdapter(cg, now_fn=clock), FredAdapter(fred, now_fn=clock),
             PublicMacroAdapter(nyfed), PublicMacroAdapter(treasury)],
            fixture_mode=False,
            solana_rpc=solana_rpc,
        )
        for instrument in provider.instruments():
            series = provider.load_or_fetch_series(
                instrument.id, field=default_field_for_instrument(instrument), freq="1d",
                start=captured - timedelta(days=780), end=captured, observed_only=True,
            )
            if not series.points:
                raise ValueError(f"No daily observations captured for {instrument.id}")
        # Capture full hourly history from xStocks launch (plus recent 100d RWA chart) for all weekend-study xStocks.
        # Existing recorded BTC and SOL cassettes contain daily observations only.
        weekend_xstocks = ("nvdax", "tslax", "aaplx", "spyx")
        hourly_assets = weekend_xstocks if recorded else (*weekend_xstocks, "btc", "sol")
        for asset in hourly_assets:
            series = provider.load_or_fetch_series(
                asset,
                field="price",
                freq="1h",
                start=XSTOCKS_LAUNCH_START,
                end=captured,
                observed_only=True,
            )
            if not series.points:
                raise ValueError(f"No hourly observations captured for {asset}")
        # Also capture the 100-day /rwas/{id}/market_chart feed for short-window replay.
        for asset in weekend_xstocks:
            provider.load_or_fetch_series(
                asset,
                field="price",
                freq="1h",
                start=captured - timedelta(days=100),
                end=captured,
                observed_only=True,
            )
        for preset in (None, "rwa_stock"):
            for exclude_honeypots in (True, False):
                for min_liq in (0, 10_000):
                    provider.screen_onchain(
                        min_liquidity_usd=min_liq,
                        min_age_hours=None,
                        max_top10_pct=None,
                        exclude_honeypots=exclude_honeypots,
                        quote_token_preset=preset,
                    )
        # Capture metadata, recent trades, and on-chain fee accounts for the demo execution-cost pools.
        for pool_addr in DEMO_EXECUTION_POOLS:
            cg.get_with_meta(
                f"/onchain/networks/solana/pools/{pool_addr}",
                endpoint_template="/onchain/networks/solana/pools/{address}",
            )
            cg.get_with_meta(
                f"/onchain/networks/solana/pools/{pool_addr}/trades",
                endpoint_template="/onchain/networks/solana/pools/{address}/trades",
            )
            provider.resolve_pool_fee(pool_addr)
        candle_pools = DEMO_EXECUTION_POOLS[:1] if recorded else DEMO_EXECUTION_POOLS
        for pool_addr in candle_pools:
            try:
                provider.coingecko_adapter().fetch_solana_pool_ohlcv(pool_addr, timeframe="day", limit=1000)
            except CoinGeckoAPIError as exc:
                if pool_addr == DEMO_EXECUTION_POOLS[0]:
                    raise
                print(f"Pool candles for {pool_addr} unavailable (HTTP {exc.status_code})")
        # Capture the point-in-time perpetual derivatives snapshot (BTC, ETH, SOL).
        provider.get_derivatives_snapshot()
        # Capture US macro release dates (CPI, FOMC, nonfarm payrolls) for event studies.
        provider.get_events()
        if recorded:
            provider.get_portfolio(RECORDED_FIXTURE_WALLET)

    archive = {
        "version": 1,
        "capturedAt": captured.isoformat(),
        "responses": coin_tape.responses | fred_tape.responses | solana_tape.responses |
        nyfed_tape.responses | treasury_tape.responses,
        "recordedCallCounts": dict(coin_tape.call_counts + fred_tape.call_counts + solana_tape.call_counts
                                   + nyfed_tape.call_counts + treasury_tape.call_counts),
    }
    path.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(dir=path.parent, delete=False) as stream:
        temp_path = Path(stream.name)
    try:
        with gzip.open(temp_path, "wt", encoding="utf-8") as stream:
            json.dump(archive, stream, separators=(",", ":"), allow_nan=False)
        temp_path.replace(path)
    finally:
        temp_path.unlink(missing_ok=True)
    return captured


if __name__ == "__main__":
    from precompute_snapshot_regimes import write_cache

    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--recorded", action="store_true", help="Package the checked-in upstream recordings offline")
    parser.add_argument("--output", type=Path, default=snapshot_path())
    args = parser.parse_args()
    capture_time = capture_snapshot(args.output, recorded=args.recorded)
    print(f"Saved {args.output} with capture time {capture_time.isoformat()}")
    print(f"Saved {write_cache(args.output)} causal regime labels next to the snapshot")
