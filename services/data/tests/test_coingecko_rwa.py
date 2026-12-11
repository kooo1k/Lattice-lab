"""Tests for CoinGecko RWA tokenized stocks and gold adapter (DA-25)."""
from __future__ import annotations

import json
from datetime import UTC, datetime
from pathlib import Path

import httpx
import pytest
from lattice_contracts.models import Instrument, InstrumentIds, Series
from lattice_data.adapters.coingecko import RWA_INSTRUMENTS, CoinGeckoAdapter
from lattice_data.coingecko_client import CoinGeckoClient

FIXTURES_DIR = Path(__file__).resolve().parents[1] / "fixtures" / "coingecko"


def _make_rwa_adapter() -> CoinGeckoAdapter:
    now = datetime(2026, 12, 11, 13, 0, 0, tzinfo=UTC)

    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path.endswith("/rwas/list"):
            body = json.loads((FIXTURES_DIR / "rwas_list.json").read_text(encoding="utf-8"))
            return httpx.Response(200, json=body)
        if path.endswith("/rwas/markets"):
            body = json.loads((FIXTURES_DIR / "rwas_markets_page1.json").read_text(encoding="utf-8"))
            return httpx.Response(200, json=body)
        for rwa_id in ("nvidia", "tesla", "gold"):
            if path.endswith(f"/rwas/{rwa_id}/market_chart"):
                body = json.loads((FIXTURES_DIR / f"rwas_{rwa_id}_daily_2y.json").read_text(encoding="utf-8"))
                return httpx.Response(200, json=body)
        return httpx.Response(404, json={"status": {"error_message": f"Unrecorded path {path}"}})

    client = CoinGeckoClient(
        api_key="dummy-test-key",
        transport=httpx.MockTransport(handler),
        now_fn=lambda: now,
    )
    return CoinGeckoAdapter(client, now_fn=lambda: now)


def test_rwa_instruments_include_tokenized_stocks_and_gold() -> None:
    adapter = _make_rwa_adapter()
    by_id = {inst.id: inst for inst in adapter.instruments()}

    assert {"nvdax", "tslax", "aaplx", "msftx", "spyx", "qqqx", "gold"} <= set(by_id)
    assert len(RWA_INSTRUMENTS) >= 7
    assert by_id["nvdax"].asset_class == "tokenized_stock"
    assert by_id["nvdax"].ids.coingecko == "nvidia"
    assert by_id["nvdax"].ids.underlying == "NVDA"
    assert by_id["gold"].asset_class == "tokenized_commodity"
    assert by_id["gold"].ids.coingecko == "gold"
    assert by_id["gold"].ids.underlying == "XAU"


@pytest.mark.parametrize(
    ("inst_id", "min_points", "min_price"),
    [
        ("nvdax", 300, 10.0),
        ("tslax", 300, 10.0),
        ("gold", 720, 1000.0),
    ],
)
def test_fetch_daily_rwa_stocks_and_gold(inst_id: str, min_points: int, min_price: float) -> None:
    adapter = _make_rwa_adapter()
    inst = adapter.get_instrument(inst_id)
    start = datetime(2024, 12, 11, 0, 0, tzinfo=UTC)
    end = datetime(2026, 12, 11, 0, 0, tzinfo=UTC)

    series = adapter.fetch(inst, field="price", freq="1d", start=start, end=end)
    validated = Series.model_validate(series.model_dump(by_alias=True))

    assert validated.instrument_id == inst_id
    assert validated.field == "price"
    assert validated.freq == "1d"
    assert len(validated.points) >= min_points
    assert all(pt[1] > min_price for pt in validated.points)

    prov = validated.provenance
    assert prov.source == "coingecko"
    assert prov.endpoint == "/rwas/{id}/market_chart"
    assert prov.sample is False
    assert prov.as_of == validated.points[-1][0]


def test_resolves_fixture_style_instrument_without_coingecko_id_and_rwas_list() -> None:
    adapter = _make_rwa_adapter()
    # Mirrors contracts/fixtures/instruments.json where ids.coingecko is null and underlying is NVDA
    fixture_nvdax = Instrument(
        id="nvdax",
        symbol="NVDAx",
        name="Tokenized NVIDIA",
        asset_class="tokenized_stock",
        calendar="24x7",
        ids=InstrumentIds(coingecko=None, underlying="NVDA"),
    )
    series = adapter.fetch(
        fixture_nvdax,
        field="volume",
        freq="1d",
        start=datetime(2026, 6, 1, 0, 0, tzinfo=UTC),
        end=datetime(2026, 12, 11, 0, 0, tzinfo=UTC),
    )
    assert series.field == "volume"
    assert len(series.points) >= 180
    assert all(pt[1] >= 0.0 for pt in series.points)

    stocks = adapter.list_rwas(asset_type="stock")
    commodities = adapter.list_rwas(asset_type="commodity")
    markets = adapter.fetch_rwa_markets(per_page=10, page=1)
    assert any(row["id"] == "nvidia" for row in stocks)
    assert any(row["id"] == "gold" for row in commodities)
    assert len(markets) == 10
