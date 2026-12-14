import json

from app.source_catalogue import GROUPS, snapshot_endpoint_counts


def test_legacy_snapshot_counts_each_distinct_response():
    keys = [
        ["/api/v3/coins/bitcoin/market_chart/range", {"interval": "daily"}],
        ["/api/v3/coins/solana/market_chart/range", {"interval": "daily"}],
        ["/api/v3/onchain/networks/solana/pools/example/ohlcv/day", {}],
        ["/api/v3/onchain/networks/solana/pools/example/trades", {}],
        ["/fred/release/dates", {"release_id": "50"}],
        ["solana_rpc", "getAccountInfo", "example"],
    ]
    responses = {json.dumps(key): {} for key in keys}
    counts = snapshot_endpoint_counts(responses)
    assert counts == {
        ("coingecko", "/coins/{id}/market_chart/range"): 2,
        ("coingecko", "/onchain/networks/solana/pools/{address}/ohlcv/day"): 1,
        ("coingecko", "/onchain/networks/solana/pools/{address}/trades"): 1,
        ("fred", "/fred/release/dates"): 1,
        ("solana", "solana:getAccountInfo"): 1,
    }
    actual = snapshot_endpoint_counts(responses, {key: 5 for key in responses})
    assert actual == {pair: value * 5 for pair, value in counts.items()}


def test_catalogue_lists_optional_endpoints_without_a_recorded_call():
    inventory = {(source, endpoint) for source, _, rows in GROUPS for endpoint, _ in rows}
    assert ("coingecko", "/coins/markets") in inventory
    assert ("coingecko", "/rwas/list") in inventory
    assert ("coingecko", "/onchain/networks/{network}/wallets/{address}/transfers") in inventory
    assert ("coingecko", "/derivatives") in inventory
