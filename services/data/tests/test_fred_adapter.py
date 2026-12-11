"""Tests for FRED rates, dollar index, macro releases, and bank reserves (DA-05, DA-06)."""
from __future__ import annotations

from datetime import UTC, datetime

import httpx
import pytest
from app.main import app
from app.provider import set_provider_for_tests
from fastapi.testclient import TestClient
from lattice_contracts.models import Instrument, Series, SourceHealth
from lattice_data.adapters.fred import FRED_INSTRUMENTS, FredAdapter
from lattice_data.fred_client import FredAPIError, FredClient
from lattice_data.recorded_fixtures import make_recorded_fred_adapter


def test_fred_client_scrubs_secret_and_retries_429_and_500() -> None:
    fake_key = "FRED-SECRET-DO-NOT-PRINT"
    attempts = 0
    sleeps: list[float] = []

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal attempts
        attempts += 1
        assert request.url.params.get("api_key") == fake_key
        if attempts == 1:
            return httpx.Response(500, json={"error_message": f"Server error for {fake_key}"})
        if attempts == 2:
            return httpx.Response(429, headers={"Retry-After": "1.25"}, json={"error_message": "Rate limit"})
        if request.url.params.get("series_id") == "BAD":
            return httpx.Response(400, json={"error_message": f"Bad key {fake_key}"})
        return httpx.Response(200, json={"observations": []})

    fc = FredClient(
        api_key=fake_key,
        backoff_base=0.5,
        transport=httpx.MockTransport(handler),
        sleep_fn=sleeps.append,
    )
    assert fake_key not in repr(fc)
    resp = fc.get_with_meta("/series/observations", params={"series_id": "DFII10"})
    assert resp.data == {"observations": []}
    assert sleeps == [0.5, 1.25]

    with pytest.raises(FredAPIError) as exc_info:
        fc.get_with_meta("/series/observations", params={"series_id": "BAD"})
    assert fake_key not in str(exc_info.value)
    assert "[REDACTED]" in str(exc_info.value)


def test_fred_instruments_cover_da05_and_da06() -> None:
    adapter = make_recorded_fred_adapter()
    validated = [Instrument.model_validate(i.model_dump(by_alias=True)) for i in adapter.instruments()]
    fred_ids = {i.ids.fred for i in validated}

    assert len(FRED_INSTRUMENTS) == 7
    assert fred_ids == {"DFII10", "DGS10", "DGS2", "DTWEXBGS", "PCEPI", "PAYEMS", "WRESBAL"}
    assert all(i.calendar == "release" for i in validated)


@pytest.mark.parametrize(
    ("inst_id", "field", "min_points"),
    [
        ("us10y_real", "yield", 450),
        ("us10y", "yield", 450),
        ("us2y", "yield", 450),
        ("usd_broad", "level", 450),
        ("pce", "level", 20),
        ("payrolls", "level", 20),
        ("reserves", "level", 95),
    ],
)
def test_fetch_all_seven_fred_series_from_recorded_responses(
    inst_id: str,
    field: str,
    min_points: int,
) -> None:
    adapter = make_recorded_fred_adapter()
    inst = adapter.get_instrument(inst_id)
    series = adapter.fetch(
        inst,
        field=field,
        freq="1d",
        start=datetime(2024, 12, 11, 0, 0, tzinfo=UTC),
        end=datetime(2026, 12, 11, 23, 59, tzinfo=UTC),
    )
    validated = Series.model_validate(series.model_dump(by_alias=True))
    assert validated.instrument_id == inst_id
    assert validated.field == field
    assert len(validated.points) >= min_points
    timestamps = [pt[0] for pt in validated.points]
    assert timestamps == sorted(timestamps)
    assert len(set(timestamps)) == len(timestamps)
    assert validated.provenance.source == "fred"
    assert validated.provenance.endpoint == "/fred/series/observations"


def test_reserves_and_payrolls_use_point_in_time_release_timestamps() -> None:
    adapter = make_recorded_fred_adapter()
    start = datetime(2026, 8, 1, 0, 0, tzinfo=UTC)
    end = datetime(2026, 12, 11, 23, 59, tzinfo=UTC)

    # DA-06: WRESBAL Wednesday 2026-10-28 observation is released Thursday 2026-10-29 at 16:30 EDT (20:30Z)
    reserves_obs = adapter.fetch_observations("reserves", start=start, end=end)
    oct28 = next(o for o in reserves_obs if o.observation_date == "2026-10-28")
    assert oct28.release_date == "2026-10-29"
    assert oct28.release_at == "2026-10-29T20:30:00Z"

    reserves_series = adapter.fetch(
        adapter.get_instrument("reserves"),
        field="level",
        freq="1d",
        start=start,
        end=end,
    )
    pts_dict = dict(reserves_series.points)
    assert "2026-10-29T20:30:00Z" in pts_dict
    assert "2026-10-28T00:00:00Z" not in pts_dict

    # DA-05: PAYEMS August 2026 (2026-08-01) was initially released 2026-09-04 at 08:30 EDT (12:30Z)
    # with initial value 159075 (not the later Nov revision 159068)
    payrolls_obs = adapter.fetch_observations("payrolls", start=start, end=end)
    aug_payrolls = next(o for o in payrolls_obs if o.observation_date == "2026-08-01")
    assert aug_payrolls.release_date == "2026-09-04"
    assert aug_payrolls.release_at == "2026-09-04T12:30:00Z"
    assert aug_payrolls.value == 159075.0


def test_fred_health_and_api_series_integration(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("FRED_API_KEY", raising=False)
    disconnected = FredAdapter(FredClient(api_key=""))
    h0 = SourceHealth.model_validate(disconnected.health().model_dump(by_alias=True))
    assert h0.status == "not_connected"

    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    set_provider_for_tests(None, fixture_mode=True)
    api_client = TestClient(app)

    inst_res = api_client.get("/instruments")
    assert inst_res.status_code == 200
    inst_ids = {item["id"] for item in inst_res.json()}
    assert {"us10y_real", "us10y", "us2y", "usd_broad", "pce", "payrolls", "reserves"} <= inst_ids

    series_res = api_client.get(
        "/series",
        params={
            "ids": "us10y_real,reserves",
            "field": "level",
            "freq": "1d",
            "from": "2026-01-01T00:00:00Z",
            "to": "2026-12-11T23:59:59Z",
        },
    )
    assert series_res.status_code == 200
    items = [Series.model_validate(x) for x in series_res.json()]
    assert [s.instrument_id for s in items] == ["us10y_real", "reserves"]
    assert all(len(s.points) >= 45 for s in items)
    assert all(s.provenance.source == "fred" for s in items)
