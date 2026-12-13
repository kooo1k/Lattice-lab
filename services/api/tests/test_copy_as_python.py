"""Tests for QE-31 Copy as Python (GET /studies/code/{reproducibilityKey})."""
from __future__ import annotations

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import subprocess
import sys
import threading
from urllib.parse import parse_qs, urlparse

from fastapi.testclient import TestClient

from app.main import app
from app.provider import _PROVIDERS

FIXTURE_NVDAX = (
    Path(__file__).resolve().parents[2]
    / "data"
    / "fixtures"
    / "coingecko"
    / "coins_nvidia-xstock_hourly_full.json"
)


def _start_fixture_coingecko_server() -> tuple[ThreadingHTTPServer, str]:
    raw_body = json.loads(FIXTURE_NVDAX.read_text(encoding="utf-8"))

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: object) -> None:
            return

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            if parsed.path.endswith("/coins/nvidia-xstock/market_chart/range"):
                qs = parse_qs(parsed.query)
                lo_ms = int(qs["from"][0]) * 1000
                hi_ms = int(qs["to"][0]) * 1000
                sliced = {
                    k: [p for p in v if lo_ms <= int(p[0]) <= hi_ms]
                    for k, v in raw_body.items()
                    if isinstance(v, list)
                }
                data = json.dumps(sliced).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)
                return
            self.send_response(404)
            self.end_headers()

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f"http://127.0.0.1:{port}"


def test_copy_as_python_reproduces_nvdax_weekend_gap_to_stored_precision(tmp_path, monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    monkeypatch.setenv("COINGECKO_API_KEY", "SHOULD-NEVER-APPEAR-IN-SCRIPT")
    _PROVIDERS.clear()
    client = TestClient(app)

    run_resp = client.post(
        "/studies/run",
        json={
            "studyId": "weekend_gap",
            "workspaceId": "weekend",
            "record": True,
            "params": {"asset": "nvdax"},
            "range": {"from": "2025-06-01T00:00:00Z", "to": "2026-12-11T00:00:00Z"},
        },
    )
    assert run_resp.status_code == 200, run_resp.text
    stored = run_resp.json()
    repro_key = stored["params"]["reproducibilityKey"]
    stats = {s["name"]: s for s in stored["stats"]}
    expected_beta = stats["Monday-gap beta"]["value"]
    expected_ci = stats["Monday-gap beta"]["ci"]
    expected_slope_p = stats["Monday-gap beta"]["p"]
    expected_forecast_p = stats["Walk-forward MSE gain over pre-open persistence"]["p"]
    expected_weekends = int(stats["Complete weekends"]["value"])

    code_resp = client.get(f"/studies/code/{repro_key}")
    assert code_resp.status_code == 200, code_resp.text
    payload = code_resp.json()
    assert payload["reproducibilityKey"] == repro_key
    assert payload["studyId"] == "weekend_gap"
    assert payload["language"] == "python"
    code = payload["code"]

    # Never embed keys or Lattice's own data; expected outputs are comments
    assert "SHOULD-NEVER-APPEAR-IN-SCRIPT" not in code
    assert 'os.getenv("COINGECKO_API_KEY"' in code
    assert f"# Reproducibility key: {repro_key}" in code
    assert "# Expected Monday-gap beta =" in code
    compile(code, payload["filename"], "exec")

    # Plain-text download mode works too
    txt_resp = client.get(f"/studies/code/{repro_key}", params={"format": "text"})
    assert txt_resp.status_code == 200
    assert "text/x-python" in txt_resp.headers["content-type"]
    assert txt_resp.text == code

    # Execute the generated script verbatim against a local fixture CoinGecko HTTP server
    script_path = tmp_path / payload["filename"]
    script_path.write_text(code, encoding="utf-8")

    server, base_url = _start_fixture_coingecko_server()
    try:
        env = {
            **os.environ,
            "COINGECKO_API_KEY": "user-provided-test-key",
            "COINGECKO_BASE_URL": base_url,
        }
        proc = subprocess.run(
            [sys.executable, str(script_path)],
            capture_output=True,
            text=True,
            env=env,
            timeout=30,
            check=True,
        )
    finally:
        server.shutdown()

    reproduced = json.loads(proc.stdout)
    assert reproduced["complete_weekends"] == expected_weekends
    assert abs(reproduced["beta"] - expected_beta) < 1e-9
    assert abs(reproduced["beta_ci"][0] - expected_ci[0]) < 1e-9
    assert abs(reproduced["beta_ci"][1] - expected_ci[1]) < 1e-9
    assert abs(reproduced["slope_p"] - expected_slope_p) < 1e-9
    assert abs(reproduced["forecast_p"] - expected_forecast_p) < 1e-9


def test_copy_as_python_rejects_unknown_or_malformed_key(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    client = TestClient(app)

    bad = client.get("/studies/code/not-a-hex-key")
    assert bad.status_code == 400
    assert bad.json()["error"]["code"] == "invalid_reproducibility_key"

    missing = client.get("/studies/code/" + ("0" * 64))
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "unknown_reproducibility_key"
