"""Offline recorded-response transports for fixture mode (LATTICE_FIXTURES=1).

Serves authentic recorded API payloads stored under services/data/fixtures/
without touching the network.
"""
from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from pathlib import Path

import httpx

from lattice_data.adapters.coingecko import CoinGeckoAdapter
from lattice_data.adapters.fred import FredAdapter
from lattice_data.coingecko_client import CoinGeckoClient
from lattice_data.fred_client import FredClient
from lattice_data.wallets import RECORDED_FIXTURE_WALLET, is_valid_solana_address

FIXTURES_ROOT = Path(__file__).resolve().parents[1] / "fixtures"
RECORDED_AS_OF = datetime(2026, 12, 11, 14, 31, 0, tzinfo=UTC)


def _align_recorded_trades_to_as_of(body: object, as_of: datetime) -> object:
    """Shift recorded pool trades backward by a constant offset if captured after RECORDED_AS_OF.

    Preserves exact inter-trade intervals, ties, volumes, prices and sides so fixture mode
    (where market.as_of == RECORDED_AS_OF and sample == True) does not filter out trades
    recorded on a later day.
    """
    if not isinstance(body, dict):
        return body
    rows = body.get("data")
    if not isinstance(rows, list) or not rows:
        return body
    parsed: list[tuple[dict[str, object], datetime]] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        attrs = row.get("attributes")
        if not isinstance(attrs, dict):
            continue
        raw_ts = attrs.get("block_timestamp")
        if not isinstance(raw_ts, str):
            continue
        try:
            ts = datetime.fromisoformat(raw_ts.replace("Z", "+00:00")).astimezone(UTC)
        except ValueError:
            continue
        parsed.append((attrs, ts))
    if not parsed:
        return body
    latest = max(ts for _, ts in parsed)
    if latest <= as_of:
        return body
    shift: timedelta = latest - as_of
    for attrs, ts in parsed:
        shifted = ts - shift
        attrs["block_timestamp"] = shifted.strftime("%Y-%m-%dT%H:%M:%SZ")
    return body


def recorded_pool_trade_shift_seconds(
    pool_address: str,
    fixtures_dir: Path | None = None,
) -> int | None:
    """Return the constant backward shift (in seconds) applied to a recorded pool's trade fixture."""
    target = (fixtures_dir or FIXTURES_ROOT) / "coingecko" / f"onchain_solana_pool_trades_{pool_address}.json"
    if not target.is_file():
        return None
    body = json.loads(target.read_text(encoding="utf-8"))
    rows = body.get("data") if isinstance(body, dict) else None
    if not isinstance(rows, list) or not rows:
        return None
    latest: datetime | None = None
    for row in rows:
        attrs = row.get("attributes") if isinstance(row, dict) else None
        raw_ts = attrs.get("block_timestamp") if isinstance(attrs, dict) else None
        if not isinstance(raw_ts, str):
            continue
        try:
            ts = datetime.fromisoformat(raw_ts.replace("Z", "+00:00")).astimezone(UTC)
        except ValueError:
            continue
        if latest is None or ts > latest:
            latest = ts
    if latest is None or latest <= RECORDED_AS_OF:
        return None
    return int((latest - RECORDED_AS_OF).total_seconds())


def format_shift_offset(seconds: int) -> str:
    """Format a positive backward shift duration in seconds as e.g. `-1d 01h 54m 44s`."""
    days, rem = divmod(abs(int(seconds)), 86_400)
    hours, rem = divmod(rem, 3_600)
    minutes, secs = divmod(rem, 60)
    parts: list[str] = []
    if days:
        parts.append(f"{days}d")
    if hours or days:
        parts.append(f"{hours:02d}h")
    parts.append(f"{minutes:02d}m")
    parts.append(f"{secs:02d}s")
    return "-" + " ".join(parts)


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

        if path.endswith("/derivatives"):
            target = cg_dir / "derivatives_unexpired.json"
            if target.is_file():
                return httpx.Response(200, json=json.loads(target.read_text(encoding="utf-8")))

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

        marker_wallets = "/onchain/wallets/"
        if marker_wallets in path and path.endswith("/balances"):
            wallet = path.split(marker_wallets, 1)[1][: -len("/balances")]
            target = cg_dir / f"onchain_wallet_balances_{wallet}.json"
            if not target.is_file() and is_valid_solana_address(wallet):
                target = cg_dir / f"onchain_wallet_balances_{RECORDED_FIXTURE_WALLET}.json"
            if target.is_file():
                body = json.loads(target.read_text(encoding="utf-8"))
                if isinstance(body, dict) and isinstance(body.get("data"), dict):
                    body["data"]["id"] = wallet
                    attrs = body["data"].get("attributes")
                    if isinstance(attrs, dict):
                        attrs["wallet_address"] = wallet
                return httpx.Response(200, json=body)

        if marker_wallets in path and path.endswith("/pnl"):
            wallet = path.split(marker_wallets, 1)[1][: -len("/pnl")]
            target = cg_dir / f"onchain_wallet_pnl_{wallet}.json"
            if not target.is_file() and is_valid_solana_address(wallet):
                target = cg_dir / f"onchain_wallet_pnl_{RECORDED_FIXTURE_WALLET}.json"
            if target.is_file():
                body = json.loads(target.read_text(encoding="utf-8"))
                if isinstance(body, dict) and isinstance(body.get("data"), dict):
                    body["data"]["id"] = wallet
                    attrs = body["data"].get("attributes")
                    if isinstance(attrs, dict):
                        attrs["wallet_address"] = wallet
                return httpx.Response(200, json=body)

        marker_net_wallets = "/onchain/networks/solana/wallets/"
        if marker_net_wallets in path and path.endswith("/trades"):
            wallet = path.split(marker_net_wallets, 1)[1][: -len("/trades")]
            target = cg_dir / f"onchain_wallet_trades_solana_{wallet}.json"
            if not target.is_file() and is_valid_solana_address(wallet):
                target = cg_dir / f"onchain_wallet_trades_solana_{RECORDED_FIXTURE_WALLET}.json"
            if target.is_file():
                return httpx.Response(200, json=json.loads(target.read_text(encoding="utf-8")))

        if marker_net_wallets in path and path.endswith("/transfers"):
            wallet = path.split(marker_net_wallets, 1)[1][: -len("/transfers")]
            target = cg_dir / f"onchain_wallet_transfers_solana_{wallet}.json"
            if not target.is_file() and is_valid_solana_address(wallet):
                target = cg_dir / f"onchain_wallet_transfers_solana_{RECORDED_FIXTURE_WALLET}.json"
            if target.is_file():
                return httpx.Response(200, json=json.loads(target.read_text(encoding="utf-8")))

        marker_tok_multi = "/onchain/networks/solana/tokens/multi/"
        if marker_tok_multi in path:
            requested_addrs = {
                a.strip()
                for a in path.split(marker_tok_multi, 1)[1].split(",")
                if a.strip()
            }
            target = cg_dir / "onchain_solana_tokens_multi.json"
            if target.is_file():
                body = json.loads(target.read_text(encoding="utf-8"))
                rows = body.get("data") if isinstance(body, dict) else []
                filtered = [
                    r
                    for r in (rows or [])
                    if isinstance(r, dict)
                    and str((r.get("attributes") or {}).get("address") or "") in requested_addrs
                ]
                return httpx.Response(200, json={"data": filtered})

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
            elif rest.endswith("/trades"):
                pool_addr = rest[: -len("/trades")]
                target = cg_dir / f"onchain_solana_pool_trades_{pool_addr}.json"
                if target.is_file():
                    body = json.loads(target.read_text(encoding="utf-8"))
                    return httpx.Response(200, json=_align_recorded_trades_to_as_of(body, RECORDED_AS_OF))
            elif "/" not in rest:
                target = cg_dir / f"onchain_solana_pool_{rest}.json"
                if target.is_file():
                    return httpx.Response(200, json=json.loads(target.read_text(encoding="utf-8")))

        marker_coins = "/coins/"
        suffix_range = "/market_chart/range"
        if marker_coins in path and path.endswith(suffix_range):
            coin_id = path.split(marker_coins, 1)[1][: -len(suffix_range)]
            interval = request.url.params.get("interval")
            if interval == "hourly":
                target = cg_dir / f"coins_{coin_id}_hourly_full.json"
                if target.is_file():
                    body = json.loads(target.read_text(encoding="utf-8"))
                    from_raw = request.url.params.get("from")
                    to_raw = request.url.params.get("to")
                    if isinstance(body, dict) and from_raw is not None and to_raw is not None:
                        lo_ms = int(from_raw) * 1000
                        hi_ms = int(to_raw) * 1000
                        sliced: dict[str, object] = {}
                        for k, rows in body.items():
                            if isinstance(rows, list):
                                sliced[k] = [
                                    pair
                                    for pair in rows
                                    if isinstance(pair, list)
                                    and len(pair) >= 2
                                    and lo_ms <= int(pair[0]) <= hi_ms
                                ]
                            else:
                                sliced[k] = rows
                        return httpx.Response(200, json=sliced)
                    return httpx.Response(200, json=body)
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
        if request.url.path.endswith("/release/dates"):
            release_id = (request.url.params.get("release_id") or "").strip()
            target = fred_dir / f"release_dates_{release_id}.json"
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


def make_recorded_solana_transport(
    fixtures_dir: Path | None = None,
) -> httpx.MockTransport:
    """Create an httpx.MockTransport backed by services/data/fixtures/solana/."""
    sol_dir = (fixtures_dir or FIXTURES_ROOT) / "solana"

    def handler(request: httpx.Request) -> httpx.Response:
        try:
            payload = json.loads(request.content.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            return httpx.Response(400, json={"jsonrpc": "2.0", "id": 1, "error": {"code": -32700, "message": "Invalid JSON"}})
        method = payload.get("method") if isinstance(payload, dict) else None
        params = payload.get("params") if isinstance(payload, dict) else None
        req_id = payload.get("id", 1) if isinstance(payload, dict) else 1
        if method == "getAccountInfo" and isinstance(params, list) and params and isinstance(params[0], str):
            pubkey = params[0]
            target = sol_dir / f"account_{pubkey}.json"
            if target.is_file():
                return httpx.Response(200, json=json.loads(target.read_text(encoding="utf-8")))
            return httpx.Response(200, json={"jsonrpc": "2.0", "id": req_id, "result": {"context": {"slot": 0}, "value": None}})
        return httpx.Response(404, json={"jsonrpc": "2.0", "id": req_id, "error": {"code": -32601, "message": "Method not recorded"}})

    return httpx.MockTransport(handler)

