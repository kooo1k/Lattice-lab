"""Read-only replay of public market responses captured for the demo."""
from collections import Counter
from datetime import datetime
import gzip
from hashlib import sha256
import json
import os
from pathlib import Path
from typing import Any

import httpx
from lattice_data.adapters.coingecko import CoinGeckoAdapter
from lattice_data.adapters.fred import FredAdapter
from lattice_data.adapters.public_macro import REPO, SOFR, TGA, PublicMacroAdapter, PublicMacroClient
from lattice_data.coingecko_client import CoinGeckoClient
from lattice_data.fred_client import FredClient
from lattice_data.solana_fees import SolanaRpcClient

from app.provider import ApiError, DataProvider, PROJECT_ROOT
from app.source_catalogue import snapshot_endpoint_counts

SNAPSHOT_PATH = PROJECT_ROOT / "data" / "demo-snapshot.json.gz"


def snapshot_path() -> Path:
    """Resolve snapshot file from LATTICE_SNAPSHOT_PATH, defaulting to data/demo-snapshot.json.gz."""
    raw = os.getenv("LATTICE_SNAPSHOT_PATH", "").strip()
    if raw:
        candidate = Path(raw)
        return candidate if candidate.is_absolute() else (PROJECT_ROOT / candidate)
    return SNAPSHOT_PATH


def request_key(request: httpx.Request) -> str:
    """Use public endpoint selectors without credentials or variable history bounds."""
    if request.method == "POST":
        try:
            body = json.loads(request.content.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError):
            body = None
        if isinstance(body, dict) and body.get("jsonrpc") == "2.0" and body.get("method") == "getAccountInfo":
            rpc_params = body.get("params")
            pubkey = rpc_params[0] if isinstance(rpc_params, list) and rpc_params and isinstance(rpc_params[0], str) else ""
            return json.dumps(["solana_rpc", "getAccountInfo", pubkey], sort_keys=True)
    params = dict(request.url.params)
    for key in ("api_key", "x_cg_pro_api_key", "x_cg_demo_api_key"):
        params.pop(key, None)
    path = request.url.path
    if path.endswith("/market_chart/range"):
        params.pop("from", None)
        params.pop("to", None)
    elif path.endswith("/market_chart") and "interval" in params:
        params.pop("days", None)
    elif path.endswith("/series/observations"):
        params.pop("observation_start", None)
        params.pop("realtime_start", None)
    elif path.endswith("/pools/megafilter"):
        # The capture queries the broad page. The adapter reapplies these filters from raw values.
        for key in ("reserve_in_usd_min", "pool_created_hour_min", "pool_created_hour_max"):
            params.pop(key, None)
    elif path in {SOFR, REPO}:
        params.pop("startDate", None)
        params.pop("endDate", None)
    elif path == TGA:
        # This adapter always requests the TGA closing row and filters replayed dates locally.
        params.pop("filter", None)
    return json.dumps([path, params], sort_keys=True)


class SnapshotRecorder(httpx.BaseTransport):
    def __init__(self, transport: httpx.BaseTransport) -> None:
        self.transport = transport
        self.responses: dict[str, Any] = {}
        self.call_counts: Counter[str] = Counter()

    def handle_request(self, request: httpx.Request) -> httpx.Response:
        response = self.transport.handle_request(request)
        response.read()
        if response.is_success:
            key = request_key(request)
            self.call_counts[key] += 1
            payload = response.json()
            previous = self.responses.get(key)
            if previous and request.url.path.endswith("/market_chart/range"):
                for field, points in payload.items():
                    if field in ("prices", "total_volumes", "market_caps"):
                        by_time = dict(previous.get(field, []) + points)
                        payload[field] = sorted(by_time.items())
            self.responses[key] = payload
        return response

    def close(self) -> None:
        self.transport.close()


def open_snapshot(path: Path) -> DataProvider:
    try:
        with gzip.open(path, "rt", encoding="utf-8") as stream:
            archive = json.load(stream)
        captured = datetime.fromisoformat(archive["capturedAt"])
        responses = archive["responses"]
        if archive["version"] != 1 or captured.utcoffset() is None or not isinstance(responses, dict) or not responses:
            raise ValueError("Invalid snapshot metadata")
        call_counts = archive.get("recordedCallCounts")
        if call_counts is not None and not isinstance(call_counts, dict):
            raise ValueError("Invalid snapshot call counts")
        endpoint_counts = snapshot_endpoint_counts(responses, call_counts)
    except (OSError, EOFError, ValueError, TypeError, KeyError) as exc:
        raise ApiError(503, "snapshot_unavailable", "The demo snapshot is missing or invalid") from exc

    def replay(request: httpx.Request) -> httpx.Response:
        data = responses.get(request_key(request))
        if data is None:
            return httpx.Response(404, json={"error_message": "Endpoint or instrument was not captured"})
        if request.url.path.endswith("/market_chart/range"):
            start, end = (1000 * int(request.url.params[name]) for name in ("from", "to"))
            data = {field: [row for row in rows if start <= row[0] <= end]
                    for field, rows in data.items() if field in ("prices", "total_volumes", "market_caps")}
        return httpx.Response(200, json=data)

    def clock() -> datetime:
        return captured

    cg = CoinGeckoClient(api_key="", transport=httpx.MockTransport(replay), now_fn=clock)
    fred = FredClient(api_key="", transport=httpx.MockTransport(replay), now_fn=clock)
    solana_rpc = SolanaRpcClient(
        rpc_url="https://snapshot-replay.invalid",
        transport=httpx.MockTransport(replay),
        now_fn=clock,
    )
    nyfed = PublicMacroAdapter(PublicMacroClient("nyfed", transport=httpx.MockTransport(replay), now_fn=clock))
    treasury = PublicMacroAdapter(PublicMacroClient("treasury", transport=httpx.MockTransport(replay), now_fn=clock))
    provider = DataProvider([CoinGeckoAdapter(cg, now_fn=clock), FredAdapter(fred, now_fn=clock), nyfed, treasury],
                            fixture_mode=False, snapshot_at=captured, solana_rpc=solana_rpc,
                            snapshot_endpoint_counts=endpoint_counts,
                            snapshot_count_basis="capture_calls" if call_counts is not None else "archive_responses")
    provider.snapshot_hash = sha256(json.dumps(archive, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()
    return provider
