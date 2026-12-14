"""Tests for MO-01 US macro event calendar (GET /events)."""
from __future__ import annotations

from datetime import datetime
from zoneinfo import ZoneInfo

import httpx
from fastapi.testclient import TestClient

from app import snapshot
from app.main import app
from app.provider import _PROVIDERS, _snapshot_provider
from capture_demo_snapshot import capture_snapshot

ET = ZoneInfo("America/New_York")


def test_events_endpoint_returns_cpi_fomc_payrolls_with_exact_dst_timestamps(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    _PROVIDERS.clear()
    client = TestClient(app)

    resp = client.get("/events")
    assert resp.status_code == 200, resp.text
    body = resp.json()

    assert set(body["types"]) == {"cpi", "fomc", "payrolls"}
    assert body["counts"]["cpi"] >= 36
    assert body["counts"]["payrolls"] >= 36
    assert body["counts"]["fomc"] >= 24
    assert body["total"] == sum(body["counts"].values())
    assert body["dateRange"]["from"].startswith("2024-")
    assert body["dateRange"]["to"].startswith("2027-")
    assert len(body["provenance"]) >= 3

    # Verify both historical (scheduled=False) and upcoming (scheduled=True) events exist
    assert any(not e["scheduled"] for e in body["events"])
    assert any(e["scheduled"] for e in body["events"])

    # Verify EVERY event is at the exact official release minute in America/New_York
    seen_est_cpi, seen_edt_cpi = False, False
    seen_est_nfp, seen_edt_nfp = False, False
    seen_est_fomc, seen_edt_fomc = False, False

    for ev in body["events"]:
        utc_dt = datetime.fromisoformat(ev["timestamp"].replace("Z", "+00:00"))
        et_dt = utc_dt.astimezone(ET)
        if ev["type"] == "cpi":
            assert (et_dt.hour, et_dt.minute) == (8, 30)
            if et_dt.tzname() == "EST":
                assert (utc_dt.hour, utc_dt.minute) == (13, 30)
                seen_est_cpi = True
            else:
                assert (utc_dt.hour, utc_dt.minute) == (12, 30)
                seen_edt_cpi = True
        elif ev["type"] == "payrolls":
            assert (et_dt.hour, et_dt.minute) == (8, 30)
            if et_dt.tzname() == "EST":
                assert (utc_dt.hour, utc_dt.minute) == (13, 30)
                seen_est_nfp = True
            else:
                assert (utc_dt.hour, utc_dt.minute) == (12, 30)
                seen_edt_nfp = True
        elif ev["type"] == "fomc":
            assert (et_dt.hour, et_dt.minute) == (14, 0)
            if et_dt.tzname() == "EST":
                assert (utc_dt.hour, utc_dt.minute) == (19, 0)
                seen_est_fomc = True
            else:
                assert (utc_dt.hour, utc_dt.minute) == (18, 0)
                seen_edt_fomc = True

    assert all((seen_est_cpi, seen_edt_cpi, seen_est_nfp, seen_edt_nfp, seen_est_fomc, seen_edt_fomc))


def test_events_filtering_and_snapshot_replay(tmp_path, monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    _PROVIDERS.clear()
    client = TestClient(app)

    fomc_2026 = client.get("/events", params={"types": "fomc", "from": "2026-01-01", "to": "2026-12-31"})
    assert fomc_2026.status_code == 200
    assert fomc_2026.json()["total"] == 8
    assert all(e["type"] == "fomc" for e in fomc_2026.json()["events"])

    bad = client.get("/events", params={"types": "unknown_event"})
    assert bad.status_code == 400
    assert bad.json()["error"]["code"] == "invalid_params"

    # Snapshot replay without network
    snap_path = tmp_path / "snapshot.json.gz"
    capture_snapshot(snap_path, recorded=True)
    monkeypatch.setenv("LATTICE_SNAPSHOT", "1")
    monkeypatch.setenv("LATTICE_FIXTURES", "0")
    monkeypatch.delenv("LATTICE_SNAPSHOT_PATH", raising=False)
    monkeypatch.setattr(snapshot, "SNAPSHOT_PATH", snap_path)
    _PROVIDERS.clear()
    _snapshot_provider.cache_clear()

    def deny_network(*args, **kwargs):
        raise AssertionError("Snapshot replay must not call live upstream network")

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", deny_network)
    snap_client = TestClient(app)
    snap_resp = snap_client.get("/events")
    assert snap_resp.status_code == 200, snap_resp.text
    assert snap_resp.json()["dataMode"] == "snapshot"
    assert snap_resp.json()["counts"]["cpi"] >= 36
    assert snap_resp.json()["counts"]["payrolls"] >= 36
    assert snap_resp.json()["counts"]["fomc"] >= 24


def test_only_first_release_dates_are_exposed(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    client = TestClient(app)
    calendar = client.get("/events").json()
    assert calendar["counts"] == {"cpi": 47, "payrolls": 47, "fomc": 31}
    entries = {row["id"]: row for row in calendar["events"]}
    assert entries["payrolls:2024-01-05"]["source"] == "FRED · Employment Situation"
    assert entries["payrolls:2024-01-05"]["sourceId"] == "fred:release/50"
    assert "payrolls:2024-01-10" not in entries
    assert "payrolls:2025-10-03" not in entries and "payrolls:2025-11-20" in entries
    assert "cpi:2025-10-15" not in entries and "cpi:2025-10-24" in entries
    assert "fomc:2027-11-17" in entries
    assert "fomc:2027-10-27" not in entries and "fomc:2027-12-15" not in entries


def test_event_study_uses_recorded_calendar_and_only_records_explicitly(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    client = TestClient(app)
    body = {"studyId": "event_study", "workspaceId": "qe22",
            "range": {"from": "2025-06-10", "to": "2026-12-11"}}
    for asset, resolution in (("btc", "daily"), ("nvdax", "hourly")):
        response = client.post("/studies/run", json={**body, "params": {"asset": asset}})
        assert response.status_code == 200, response.text
        result = response.json()
        assert result["params"]["window"] == resolution
        assert {"coingecko", "fred"} <= {item["source"] for item in result["provenance"]}
        assert result["payload"]["data"]["evidenceNote"]
    assert client.get("/ledger", params={"workspaceId": "qe22"}).json()["testCount"] == 0
    recorded = client.post("/studies/run", json={**body, "record": True})
    assert recorded.status_code == 200, recorded.text
    assert client.get("/ledger", params={"workspaceId": "qe22"}).json()["testCount"] == 1
    missing = client.post("/studies/run", json={**body, "params": {"asset": "btc", "window": "hourly"}})
    assert missing.status_code == 200 and missing.json()["refusal"]["observationCount"] == 0
