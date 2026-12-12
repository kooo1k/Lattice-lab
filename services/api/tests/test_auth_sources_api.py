from datetime import UTC, datetime, timedelta
from secrets import token_hex

import base58
import pytest
from fastapi.testclient import TestClient
from lattice_data.coingecko_client import CoinGeckoAPIError
from lattice_data.recorded_fixtures import make_recorded_coingecko_adapter, make_recorded_fred_adapter
from nacl.signing import SigningKey

from app.auth import wallet_for_session
from app.main import app
from app.provider import DataProvider
from app.source_calls import source_feed


def _signin(issued: datetime, origin: str = "http://testserver") -> dict:
    key = SigningKey.generate()
    wallet = base58.b58encode(bytes(key.verify_key)).decode()
    domain = origin.split("//", 1)[1]
    text = (f"{domain} wants you to sign in with your Solana account:\n{wallet}\n\n"
            "Sign in to Lattice with this wallet.\n\n"
            f"URI: {origin}\nVersion: 1\nNonce: {token_hex(16)}\nIssued At: {issued.isoformat()}")
    signature = base58.b58encode(key.sign(text.encode()).signature).decode()
    return {"wallet": wallet, "message": text, "signature": signature}


def test_wallet_signin_verifies_ed25519_and_refuses_replays():
    client = TestClient(app)
    request = _signin(datetime.now(UTC))
    altered = {**request, "message": request["message"].replace("this wallet.", "this wallet. Tampered.")}
    assert client.post("/auth/solana", json=altered).json()["error"]["code"] == "invalid_signature"
    signed = client.post("/auth/solana", json=request)
    assert signed.status_code == 200 and signed.headers["cache-control"] == "no-store"
    assert wallet_for_session(signed.json()["token"]) == request["wallet"]
    assert wallet_for_session(signed.json()["token"] + "a") is None
    assert client.post("/auth/solana", json=request).json()["error"]["code"] == "nonce_reused"
    assert client.post("/auth/solana", json=_signin(datetime.now(UTC) - timedelta(minutes=6))).status_code == 401
    assert client.post("/auth/solana", json=_signin(datetime.now(UTC), "https://other.test")).status_code == 401


def test_call_journal_records_data_feeds_and_failures(monkeypatch):
    cg, fred = make_recorded_coingecko_adapter(), make_recorded_fred_adapter()
    provider = DataProvider([cg, fred], fixture_mode=True)
    monkeypatch.setattr("app.main.get_provider", lambda: provider)
    client = TestClient(app)
    params = {"ids": "btc,us10y_real", "from": "2026-10-01", "to": "2026-12-11"}
    assert client.get("/series", params=params).status_code == 200
    before = client.get("/sources/calls?screen=workstation").json()
    assert {row["source"] for row in before} == {"coingecko", "fred"}
    assert all(row["status"] == "ok" and row["fed"] == "Chart series" for row in before)
    assert all(row["lastAt"] == row["calls"][0]["time"] for row in before)
    assert client.get("/series", params=params).status_code == 200
    assert client.get("/sources/calls?screen=workstation").json() == before
    assert client.get("/sources/calls?screen=lab").json() == []
    response = client.get("/series", params={**params, "ids": "btc", "freq": "1h",
                                              "field": "unsupported"})
    assert response.status_code == 400
    with source_feed("workstation", "Failed study"), pytest.raises(CoinGeckoAPIError):
        cg.client.get_with_meta("/not-a-recorded-path", endpoint_template="/redacted/{id}")
    error = next(row for row in client.get("/sources/calls").json() if row["status"] == 404)
    assert error["endpoint"] == "/redacted/{id}" and error["fed"] == "Failed study"
