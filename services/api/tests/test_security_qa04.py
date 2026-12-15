"""Server-side security tests (QA-04) and snapshot deployment verification."""
from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta

import base58
import httpx
from fastapi.testclient import TestClient
from nacl.signing import SigningKey
from uvicorn.middleware.proxy_headers import ProxyHeadersMiddleware

from app import actions, snapshot
from app.main import app
from app.provider import _PROVIDERS, _snapshot_provider
from app.security import (
    DEFAULT_RATE_LIMIT_STUDIES,
    RATE_LIMITER,
    parse_allowed_origins,
    redact_sensitive,
)
from capture_demo_snapshot import capture_snapshot


def test_cors_origins_env_and_no_wildcard(monkeypatch):
    monkeypatch.setenv("LATTICE_ALLOWED_ORIGINS", "https://lattice.vercel.app, *, http://localhost:3000/")
    origins = parse_allowed_origins()
    assert origins == ["https://lattice.vercel.app", "http://localhost:3000"]
    assert "*" not in origins

    monkeypatch.setenv("LATTICE_ALLOWED_ORIGINS", "*")
    fallback = parse_allowed_origins()
    assert "*" not in fallback
    assert "http://localhost:3000" in fallback

    # Fallback to CORS_ORIGINS when LATTICE_ALLOWED_ORIGINS is unset
    monkeypatch.delenv("LATTICE_ALLOWED_ORIGINS", raising=False)
    monkeypatch.setenv("CORS_ORIGINS", "https://demo.vercel.app")
    assert parse_allowed_origins() == ["https://demo.vercel.app"]


def test_rate_limits_return_429_with_retry_after(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    monkeypatch.setenv("LATTICE_RATE_LIMIT_ENABLED", "1")
    monkeypatch.setenv("LATTICE_TRUST_PROXY", "1")
    monkeypatch.setenv("LATTICE_RATE_LIMIT_WINDOW_SECONDS", "60")
    monkeypatch.setenv("LATTICE_RATE_LIMIT_STUDIES", "2")
    monkeypatch.setenv("LATTICE_RATE_LIMIT_SHARE", "1")
    monkeypatch.setenv("LATTICE_RATE_LIMIT_AUTH", "1")
    RATE_LIMITER.clear()

    client = TestClient(app)
    ip_headers = {"Fly-Client-IP": "203.0.113.10"}

    # POST /studies/rerun (studies bucket, limit=2)
    r1 = client.post("/studies/rerun", json={"reproducibilityKey": "missing"}, headers=ip_headers)
    r2 = client.post("/studies/rerun", json={"reproducibilityKey": "missing"}, headers=ip_headers)
    r3 = client.post("/studies/rerun", json={"reproducibilityKey": "missing"}, headers=ip_headers)
    assert r1.status_code != 429
    assert r2.status_code != 429
    assert r3.status_code == 429
    assert int(r3.headers["Retry-After"]) >= 1
    assert r3.json()["error"]["code"] == "rate_limited"
    assert r3.json()["error"]["requestId"]

    # POST /studies/share (share bucket, limit=1)
    s1 = client.post("/studies/share", json={}, headers={"Fly-Client-IP": "203.0.113.11"})
    s2 = client.post("/studies/share", json={}, headers={"Fly-Client-IP": "203.0.113.11"})
    assert s1.status_code != 429
    assert s2.status_code == 429
    assert int(s2.headers["Retry-After"]) >= 1

    # POST /auth/solana (auth bucket, limit=1)
    a1 = client.post("/auth/solana", json={}, headers={"Fly-Client-IP": "203.0.113.12"})
    a2 = client.post("/auth/solana", json={}, headers={"Fly-Client-IP": "203.0.113.12"})
    assert a1.status_code != 429
    assert a2.status_code == 429
    assert int(a2.headers["Retry-After"]) >= 1


def test_rate_limiter_trust_proxy_flag_and_fly_client_ip(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    monkeypatch.setenv("LATTICE_RATE_LIMIT_ENABLED", "1")
    monkeypatch.setenv("LATTICE_RATE_LIMIT_WINDOW_SECONDS", "60")
    monkeypatch.setenv("LATTICE_RATE_LIMIT_STUDIES", "1")

    # Default studies limit leaves generous headroom for browsing all 4 workspaces twice in 1 minute (46 calls).
    assert DEFAULT_RATE_LIMIT_STUDIES >= 120

    client = TestClient(app)

    # 1. With LATTICE_TRUST_PROXY unset/0, X-Forwarded-For and Fly-Client-IP are ignored (socket IP only).
    monkeypatch.delenv("LATTICE_TRUST_PROXY", raising=False)
    RATE_LIMITER.clear()
    first = client.post(
        "/studies/rerun",
        json={"reproducibilityKey": "missing"},
        headers={"X-Forwarded-For": "198.51.100.1", "Fly-Client-IP": "198.51.100.1"},
    )
    spoofed = client.post(
        "/studies/rerun",
        json={"reproducibilityKey": "missing"},
        headers={"X-Forwarded-For": "198.51.100.2", "Fly-Client-IP": "198.51.100.2"},
    )
    assert first.status_code != 429
    assert spoofed.status_code == 429

    # 2. With LATTICE_TRUST_PROXY=1, Fly-Client-IP identifies clients and overrides spoofed X-Forwarded-For.
    monkeypatch.setenv("LATTICE_TRUST_PROXY", "1")
    RATE_LIMITER.clear()
    c1_a = client.post(
        "/studies/rerun",
        json={"reproducibilityKey": "missing"},
        headers={"Fly-Client-IP": "203.0.113.50", "X-Forwarded-For": "198.51.100.10"},
    )
    c1_b = client.post(
        "/studies/rerun",
        json={"reproducibilityKey": "missing"},
        headers={"Fly-Client-IP": "203.0.113.50", "X-Forwarded-For": "198.51.100.99"},
    )
    c2_a = client.post(
        "/studies/rerun",
        json={"reproducibilityKey": "missing"},
        headers={"Fly-Client-IP": "203.0.113.51", "X-Forwarded-For": "198.51.100.10"},
    )
    assert c1_a.status_code != 429
    assert c1_b.status_code == 429  # Same Fly-Client-IP despite different X-Forwarded-For
    assert c2_a.status_code != 429  # Distinct Fly-Client-IP gets its own bucket


def test_funnel_rate_limit_uses_uvicorn_client_from_trusted_loopback(monkeypatch):
    monkeypatch.setenv("LATTICE_TRUST_PROXY", "0")
    monkeypatch.setenv("LATTICE_RATE_LIMIT_ENABLED", "1")
    monkeypatch.setenv("LATTICE_RATE_LIMIT_WINDOW_SECONDS", "60")
    monkeypatch.setenv("LATTICE_RATE_LIMIT_STUDIES", "1")
    RATE_LIMITER.clear()
    forwarded_app = ProxyHeadersMiddleware(app, trusted_hosts="127.0.0.1")

    def rerun(client: TestClient, visitor: str, fake_fly_ip: str) -> httpx.Response:
        return client.post(
            "/studies/rerun", json={"reproducibilityKey": "missing"},
            headers={"X-Forwarded-For": visitor, "Fly-Client-IP": fake_fly_ip},
        )

    proxy = TestClient(forwarded_app, client=("127.0.0.1", 40000))
    assert rerun(proxy, "203.0.113.50", "198.51.100.10").status_code != 429
    limited = rerun(proxy, "203.0.113.50", "198.51.100.99")
    assert limited.status_code == 429
    assert 1 <= int(limited.headers["Retry-After"]) <= 60
    assert rerun(proxy, "2001:db8::51", "198.51.100.10").status_code != 429

    direct = TestClient(forwarded_app, client=("192.0.2.10", 40000))
    assert rerun(direct, "203.0.113.52", "198.51.100.10").status_code != 429
    assert rerun(direct, "203.0.113.53", "198.51.100.99").status_code == 429


def test_input_validation_bounds(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    client = TestClient(app)

    # 1. Oversized date span (> 3650 days)
    span = client.post(
        "/studies/run",
        json={
            "studyId": "rolling_beta",
            "params": {"x": "us10y_real", "y": "btc", "window": 30},
            "range": {"from": "2000-01-01T00:00:00Z", "to": "2026-12-11T00:00:00Z"},
        },
    )
    assert span.status_code == 400
    assert span.json()["error"]["code"] == "invalid_range"

    # 2. Future date range
    future = (datetime.now(UTC) + timedelta(days=30)).strftime("%Y-%m-%dT00:00:00Z")
    fut_resp = client.get("/series", params={"ids": "btc", "from": "2026-11-01", "to": future})
    assert fut_resp.status_code == 400
    assert fut_resp.json()["error"]["code"] == "invalid_range"

    # 3. Trade size bounds (zero, negative, oversized)
    for bad_size in (0, -50, 500_000_000):
        resp = client.post(
            "/studies/run",
            json={
                "studyId": "execution_cost",
                "params": {"pool": "49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6", "notionalUsd": bad_size},
                "range": {"from": "2026-11-11T00:00:00Z", "to": "2026-12-11T00:00:00Z"},
            },
        )
        assert resp.status_code == 400, f"Expected 400 for notionalUsd={bad_size}, got {resp.status_code}"
        assert resp.json()["error"]["code"] == "invalid_params"

    # 4. Unknown series ID
    unk_series = client.get("/series", params={"ids": "nonexistent_asset_xyz"})
    assert unk_series.status_code == 404
    assert unk_series.json()["error"]["code"] == "unknown_instrument"

    # 5. Unknown study parameter key rejected
    unk_param = client.post(
        "/studies/run",
        json={
            "studyId": "rolling_beta",
            "params": {"x": "us10y_real", "y": "btc", "window": 30, "injectedParam": "bad"},
            "range": {"from": "2026-06-01T00:00:00Z", "to": "2026-12-11T00:00:00Z"},
        },
    )
    assert unk_param.status_code == 400
    assert unk_param.json()["error"]["code"] == "invalid_params"
    assert "injectedParam" in unk_param.json()["error"]["message"]


def test_auth_solana_nonce_expiry_and_replay_protection(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    monkeypatch.setenv("CORS_ORIGINS", "http://localhost:3000")
    client = TestClient(app)

    sk = SigningKey.generate()
    wallet = base58.b58encode(bytes(sk.verify_key)).decode()

    def build_signed(issued_dt: datetime, nonce: str) -> dict[str, str]:
        msg = (
            f"localhost:3000 wants you to sign in with your Solana account:\n"
            f"{wallet}\n\nSign in to Lattice with this wallet.\n\n"
            f"URI: http://localhost:3000\nVersion: 1\nNonce: {nonce}\n"
            f"Issued At: {issued_dt.isoformat()}"
        )
        sig = base58.b58encode(sk.sign(msg.encode("utf-8")).signature).decode()
        return {"wallet": wallet, "message": msg, "signature": sig}

    # Expired message (> 5 minutes old) rejected
    expired = build_signed(datetime.now(UTC) - timedelta(minutes=6), "expiredNonce12345678")
    r_exp = client.post("/auth/solana", json=expired, headers={"Origin": "http://localhost:3000"})
    assert r_exp.status_code == 401

    # Valid sign-in succeeds once; replay of same nonce rejected
    fresh = build_signed(datetime.now(UTC), "singleUseNonce123456")
    r_ok = client.post("/auth/solana", json=fresh, headers={"Origin": "http://localhost:3000"})
    assert r_ok.status_code == 200
    assert r_ok.json().get("token")
    r_replay = client.post("/auth/solana", json=fresh, headers={"Origin": "http://localhost:3000"})
    assert r_replay.status_code == 401
    assert r_replay.json()["error"]["code"] == "nonce_reused"


def test_error_sanitization_and_request_id(monkeypatch):
    monkeypatch.setenv("COINGECKO_API_KEY", "CG-SUPER-SECRET-TOKEN-999")
    redacted = redact_sensitive(r"Error reading C:\Users\secret\file.py with CG-SUPER-SECRET-TOKEN-999")
    assert "CG-SUPER-SECRET-TOKEN-999" not in redacted
    assert r"C:\Users\secret\file.py" not in redacted
    assert "[REDACTED]" in redacted
    assert "[PATH]" in redacted

    # Health exposes only public fields and returns X-Request-Id
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    client = TestClient(app)
    health = client.get("/health")
    assert health.status_code == 200
    assert health.headers.get("X-Request-Id")
    body = health.json()
    assert set(body.keys()) <= {"ok", "version", "fixtures", "dataMode", "snapshotAt"}
    assert "CG-SUPER-SECRET-TOKEN-999" not in health.text


def test_actions_spec_headers_and_read_only():
    client = TestClient(app)
    cfg = client.get("/actions.json")
    assert cfg.status_code == 200
    assert cfg.headers["Access-Control-Allow-Origin"] == "*"
    assert cfg.headers["X-Action-Version"] == "2.4"
    assert "solana:" in cfg.headers["X-Blockchain-Ids"]

    opt = client.options("/actions/study/study_example")
    assert opt.status_code == 204
    assert opt.headers["Access-Control-Allow-Origin"] == "*"
    origin = {"Origin": "https://third-party.example"}
    missing_action = client.get("/actions/study/study_missing", headers=origin)
    assert missing_action.status_code == 404
    assert missing_action.headers["Access-Control-Allow-Origin"] == "*"
    missing_result = client.get("/studies/shared/study_missing", headers=origin)
    assert missing_result.status_code == 404
    assert "Access-Control-Allow-Origin" not in missing_result.headers


def test_post_body_size_limit_returns_413(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    monkeypatch.setenv("LATTICE_MAX_BODY_BYTES", "2048")
    client = TestClient(app)

    oversized = json.dumps({"studyId": "rolling_beta", "params": {"padding": "x" * 4096}})
    resp = client.post("/studies/run", content=oversized, headers={"Content-Type": "application/json"})
    assert resp.status_code == 413
    assert resp.json()["error"]["code"] == "payload_too_large"
    assert resp.json()["error"]["requestId"]


def test_api_keys_never_echoed_by_any_endpoint(monkeypatch):
    sentinels = {
        "COINGECKO_API_KEY": "CG-SENTINEL-SECRET-111111",
        "FRED_API_KEY": "FRED-SENTINEL-SECRET-222222",
        "SOLANA_RPC_URL": "https://rpc.example.invalid/?api-key=SOL-SENTINEL-333333",
    }
    for k, v in sentinels.items():
        monkeypatch.setenv(k, v)
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    client = TestClient(app)

    responses = [
        client.get("/health"),
        client.get("/instruments"),
        client.get("/series", params={"ids": "btc,us10y_real"}),
        client.get("/studies"),
        client.get("/derivatives/snapshot"),
        client.get("/onchain/screen"),
        client.get("/sources"),
        client.get("/sources/calls"),
        client.post(
            "/studies/run",
            json={
                "studyId": "execution_cost",
                "params": {"pool": "49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6", "notionalUsd": 1000},
                "range": {"from": "2026-11-13T00:00:00Z", "to": "2026-12-13T00:00:00Z"},
            },
        ),
    ]
    for resp in responses:
        assert resp.status_code == 200, f"{resp.url}: {resp.text}"
        raw_headers = json.dumps(dict(resp.headers))
        for secret in sentinels.values():
            assert secret not in resp.text
            assert secret not in raw_headers


def test_snapshot_deployment_starts_and_serves_without_any_api_keys(tmp_path, monkeypatch):
    snap_path = tmp_path / "demo-snapshot.json.gz"
    capture_snapshot(snap_path, recorded=True)

    # Clear all API keys & configure snapshot deployment env matching fly.toml
    for key in ("COINGECKO_API_KEY", "FRED_API_KEY", "SOLANA_RPC_URL"):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv("LATTICE_FIXTURES", "0")
    monkeypatch.setenv("LATTICE_SNAPSHOT", "1")
    monkeypatch.setenv("LATTICE_SNAPSHOT_PATH", str(snap_path))
    monkeypatch.setenv("LATTICE_DATA_DIR", str(tmp_path))
    _PROVIDERS.clear()
    _snapshot_provider.cache_clear()

    def deny_network(*args, **kwargs):
        raise AssertionError("Snapshot deployment must not call live upstream network")

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", deny_network)

    mounted = actions.mounted_app()
    with TestClient(mounted) as client:
        health = client.get("/health")
        assert health.status_code == 200
        assert health.json()["ok"] is True
        assert health.json()["fixtures"] is False
        assert health.json()["dataMode"] == "snapshot"
        assert health.json()["snapshotAt"]

        # Derivatives snapshot works with zero API keys
        deriv = client.get("/derivatives/snapshot")
        assert deriv.status_code == 200
        assert [a["asset"] for a in deriv.json()["assets"]] == ["BTC", "ETH", "SOL"]

        # All four demo studies + both execution_cost pools work with zero API keys
        demo_reqs = client.get("/demo/studies").json()
        for name, req in demo_reqs.items():
            res = client.post("/studies/run", json=req)
            assert res.status_code == 200, f"Demo study {name} failed: {res.text}"

        for pool_addr in (
            "49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6",
            "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",
        ):
            res = client.post(
                "/studies/run",
                json={
                    "studyId": "execution_cost",
                    "params": {"pool": pool_addr, "notionalUsd": 1000},
                    "range": {"from": "2026-11-11T00:00:00Z", "to": "2026-12-11T00:00:00Z"},
                },
            )
            assert res.status_code == 200, f"Pool {pool_addr} failed: {res.text}"
            assert res.json()["payload"]["data"]["feeKnown"] is True

    _PROVIDERS.clear()
    _snapshot_provider.cache_clear()
    monkeypatch.setattr(snapshot, "SNAPSHOT_PATH", snapshot.SNAPSHOT_PATH)
