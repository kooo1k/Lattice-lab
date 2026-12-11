"""API tests for GET /instruments and GET /series in fixture and live modes."""
from __future__ import annotations

import httpx
import pytest
from app.main import app
from app.provider import DataProvider, set_provider_for_tests
from fastapi.testclient import TestClient
from lattice_contracts.models import Instrument, Series
from lattice_data.adapters.coingecko import CoinGeckoAdapter
from lattice_data.coingecko_client import CoinGeckoClient

client = TestClient(app)


def test_get_instruments_validates_contract(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    res = client.get("/instruments")
    assert res.status_code == 200
    payload = res.json()
    assert isinstance(payload, list) and len(payload) >= 17

    validated = [Instrument.model_validate(item) for item in payload]
    by_id = {inst.id: inst for inst in validated}
    assert {"btc", "eth", "sol", "nvdax", "tslax", "gold"} <= set(by_id)
    assert payload[0]["assetClass"] == "crypto"


def test_get_series_in_fixture_mode_serves_recorded_responses(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    res = client.get(
        "/series",
        params={
            "ids": "btc,nvdax",
            "field": "price",
            "freq": "1d",
            "from": "2026-06-01T00:00:00Z",
            "to": "2026-12-11T00:00:00Z",
        },
    )
    assert res.status_code == 200
    items = [Series.model_validate(item) for item in res.json()]
    assert [s.instrument_id for s in items] == ["btc", "nvdax"]
    assert all(len(s.points) >= 180 for s in items)
    assert items[0].provenance.source == "coingecko"
    assert items[0].provenance.endpoint == "/coins/{id}/market_chart/range"
    assert items[1].provenance.endpoint == "/rwas/{id}/market_chart"
    # Fixture mode honestly labels sample=True
    assert all(s.provenance.sample is True for s in items)


def test_get_series_supports_empty_from_and_to_query_params(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    res = client.get("/series?ids=sol&field=volume&freq=1w&from=&to=")
    assert res.status_code == 200
    items = [Series.model_validate(item) for item in res.json()]
    assert len(items) == 1
    assert items[0].instrument_id == "sol"
    assert items[0].field == "volume"
    assert items[0].freq == "1w"
    assert len(items[0].points) >= 100


def test_get_series_in_live_mode_calls_live_adapter(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LATTICE_FIXTURES", "0")
    adapter_calls = 0

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal adapter_calls
        adapter_calls += 1
        assert request.url.path.endswith("/coins/bitcoin/market_chart/range")
        return httpx.Response(
            200,
            json={
                "prices": [
                    [1796860800000, 99100.5],
                    [1796947200000, 100250.0],
                ]
            },
        )

    live_cg = CoinGeckoAdapter(
        CoinGeckoClient(api_key="dummy-live-key", transport=httpx.MockTransport(handler))
    )
    set_provider_for_tests(DataProvider([live_cg], fixture_mode=False), fixture_mode=False)
    try:
        res = client.get(
            "/series",
            params={
                "ids": "btc",
                "field": "price",
                "freq": "1d",
                "from": "2026-12-10T00:00:00Z",
                "to": "2026-12-11T23:59:59Z",
            },
        )
        assert res.status_code == 200
        items = [Series.model_validate(item) for item in res.json()]
        assert adapter_calls == 1
        assert items[0].points == [
            ("2026-12-10T00:00:00Z", 99100.5),
            ("2026-12-11T00:00:00Z", 100250.0),
        ]
        # Live mode emits sample=False
        assert items[0].provenance.sample is False
    finally:
        set_provider_for_tests(None, fixture_mode=False)


def test_get_series_error_shapes_match_contract(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("LATTICE_FIXTURES", "1")

    r_missing = client.get("/series?ids=")
    assert r_missing.status_code == 400
    assert r_missing.json()["error"]["code"] == "invalid_params"

    r_unknown = client.get("/series?ids=does_not_exist&field=price&freq=1d")
    assert r_unknown.status_code == 404
    assert r_unknown.json()["error"]["code"] == "unknown_instrument"

    r_range = client.get("/series?ids=btc&from=2026-12-11T00:00:00Z&to=2026-01-01T00:00:00Z")
    assert r_range.status_code == 400
    assert r_range.json()["error"]["code"] == "invalid_range"
