"""Export public demo responses from an already running local snapshot API.

Run with contracts/python, services/data, services/quant and services/api on PYTHONPATH.
Pass a browser request capture as a JSON array of method/path/query/body objects
to include exact first-load URL and body variants from the deployed frontend.
"""
from __future__ import annotations

import argparse
from collections import Counter, defaultdict
from dataclasses import dataclass
from datetime import datetime
from hashlib import sha256
import json
from pathlib import Path
import re
from time import sleep
from typing import Any

import httpx
from lattice_contracts.models import StudyResult

from app.demo import (
    demo_requests, recorded_page_requests, regime_page_requests, snapshot_first_load_requests,
    snapshot_regime_detail_requests,
)
from app.snapshot import SNAPSHOT_PATH, open_snapshot

ROOT = Path(__file__).resolve().parents[3]
GET_PATHS = (
    "/health", "/sources", "/sources/catalogue", "/sources/calls", "/studies", "/demo/studies",
    "/weekend/assets", "/instruments", "/events", "/derivatives/snapshot", "/ledger",
)
PUBLIC_GET = {*GET_PATHS, "/series", "/onchain/screen"}
PUBLIC_POST = {"/studies/run", "/studies/run-batch", "/hypothesis/run"}
RECORD_FIELDS = {"workspaceId", "record"}
UNSAFE_GET_FIELDS = {"api_key", "apikey", "api-key", "authorization", "token", "secret", "signature"}


def _without_record_fields(fields: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in fields.items() if key not in RECORD_FIELDS}


@dataclass(frozen=True)
class RecordedRequest:
    method: str
    path: str
    query: dict[str, str] | None = None
    body: dict[str, Any] | None = None

    def identity(self) -> dict[str, Any]:
        request: dict[str, Any] = {"method": self.method, "path": self.path}
        if query := _without_record_fields(self.query or {}):
            if not all(isinstance(value, str) for value in query.values()):
                raise ValueError("Query values must be strings, as sent in the URL.")
            request["query"] = query
        if self.body is not None:
            request["body"] = _without_record_fields(self.body)
        return request

    def canonical(self) -> str:
        return json.dumps(self.identity(), ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)

    def key(self) -> str:
        return sha256(self.canonical().encode("utf-8")).hexdigest()


class Exporter:
    def __init__(self, client: httpx.Client, output: Path) -> None:
        self.client = client
        self.output = output
        self.entries: dict[str, dict[str, Any]] = {}

    def record(self, request: RecordedRequest) -> Any:
        identity = request.identity()
        key = request.key()
        destination = self.output / f"{key}.json"
        if key in self.entries:
            return json.loads(destination.read_bytes())
        if request.method == "GET" and request.path in PUBLIC_GET:
            if UNSAFE_GET_FIELDS.intersection(field.casefold() for field in identity.get("query", {})):
                raise ValueError("The request capture contains a private query field.")
        elif request.method == "POST" and request.path in PUBLIC_POST:
            if request.path == "/studies/run-batch" and any(
                item.get("record") not in (None, False) for item in identity["body"]["items"]
            ):
                raise ValueError("The request capture contains a batch that writes to the ledger.")
        else:
            raise ValueError(f"Unsupported export request: {request.method} {request.path}")

        for attempt in range(4):
            response = self.client.request(request.method, request.path, params=identity.get("query"),
                                           json=identity.get("body"))
            if response.status_code not in {429, 503, 504} or attempt == 3:
                break
            sleep(max(1, min(60, int(response.headers.get("Retry-After", "3")))))
        if response.status_code >= 500 or response.status_code == 429 or response.is_redirect:
            raise RuntimeError(f"HTTP {response.status_code} exporting {request.method} {request.path}")
        payload = response.json()
        if request.path == "/ledger" and (payload.get("runs") != [] or payload.get("testCount") != 0):
            raise RuntimeError("Run the exporter against a snapshot API with an empty ledger.")
        destination.write_bytes(response.content)
        self.entries[key] = {"method": request.method, "path": request.path, "status": response.status_code}
        return payload


def export(api: str, snapshot: Path, output: Path, browser_requests: list[RecordedRequest]) -> None:
    url = httpx.URL(api)
    if url.scheme != "http" or url.host != "127.0.0.1" or url.path != "/" or url.query or url.userinfo:
        raise ValueError("Use the local snapshot API at http://127.0.0.1:<port>.")
    output.mkdir(parents=True, exist_ok=True)
    provider = open_snapshot(snapshot)
    with httpx.Client(base_url=url, timeout=60, trust_env=False) as client:
        recorder = Exporter(client, output)
        health = recorder.record(RecordedRequest("GET", "/health"))
        if health.get("dataMode") != "snapshot" or datetime.fromisoformat(health["snapshotAt"]) != provider.snapshot_at:
            raise RuntimeError("The local API is not serving the specified snapshot.")
        for path in GET_PATHS:
            recorder.record(RecordedRequest("GET", path))
        recorder.record(RecordedRequest("GET", "/ledger", {"limit": "500"}))
        recorder.record(RecordedRequest("GET", "/onchain/screen", {"minLiquidityUsd": "10000", "excludeHoneypots": "true"}))

        defaults = demo_requests(provider)
        compass = {**defaults["compass"], "params": {"driver": "us10y_real"}}
        recorded = recorded_page_requests(provider, defaults)
        first_load = snapshot_first_load_requests(provider, recorded)
        compass_result = StudyResult.model_validate(recorder.record(RecordedRequest("POST", "/studies/run", body=compass)))
        warm_groups = (defaults, recorded, first_load, regime_page_requests(provider, compass["range"]),
                       snapshot_regime_detail_requests(provider, compass_result))
        for group in warm_groups:
            for body in group.values():
                recorder.record(RecordedRequest("POST", "/studies/run", body=body))

        stationarity: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
        for name, body in first_load.items():
            if ":stationarity:" in name:
                page = name.split(":", 1)[0]
                stationarity[page, body["params"]["y"]].append({**body, "workspaceId": page, "record": False})
        for items in stationarity.values():
            # The frontend sends level ADF/KPSS, then change ADF/KPSS.
            items.sort(key=lambda item: (item["params"]["transform"] != "level", item["studyId"]))
            recorder.record(RecordedRequest("POST", "/studies/run-batch", body={"items": items}))

        weekend = defaults["weekendGap"]
        asset = weekend["params"]["asset"]
        symbol = provider.resolve_instrument(asset)[0].symbol
        snapshot_day = health["snapshotAt"][:10]
        recorder.record(RecordedRequest("POST", "/hypothesis/run", body={
            "claim": f"{symbol} weekend move and Monday opening gap",
            "cause": {"instrumentId": asset, "transform": "weekend_return"},
            "effect": {"instrumentId": asset, "transform": "monday_gap", "horizon": ""},
            "direction": "any", "alpha": 0.05,
            "sample": {"from": f"{weekend['range']['from'][:10]}T00:00:00Z", "to": f"{snapshot_day}T23:59:59Z", "freq": "1w"},
        }))

        for request in browser_requests:
            recorder.record(request)

    index = {"snapshotAt": health["snapshotAt"], "entries": recorder.entries}
    (output / "index.json").write_text(json.dumps(index, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    for path in output.glob("*.json"):
        if re.fullmatch(r"[0-9a-f]{64}", path.stem) and path.stem not in recorder.entries:
            path.unlink()
    print(f"Snapshot {index['snapshotAt']}")
    print(f"{len(recorder.entries)} responses, {dict(Counter(entry['status'] for entry in recorder.entries.values()))}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--api", default="http://127.0.0.1:8080")
    parser.add_argument("--snapshot", type=Path, default=SNAPSHOT_PATH)
    parser.add_argument("--output", type=Path, default=ROOT / "exports" / "recorded")
    parser.add_argument("--browser-requests", type=Path, required=True)
    args = parser.parse_args()
    capture = json.loads(args.browser_requests.read_text(encoding="utf-8-sig"))
    export(args.api, args.snapshot, args.output, [RecordedRequest(**request) for request in capture])


if __name__ == "__main__":
    main()
