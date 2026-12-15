import json
import gzip
from hashlib import sha256

import httpx
from fastapi.testclient import TestClient
from lattice_data.recorded_fixtures import RECORDED_AS_OF
from lattice_data.wallets import RECORDED_FIXTURE_WALLET

from app import snapshot
from app.main import app
from app.provider import get_provider
from app.studies import get_study_evaluator
from capture_demo_snapshot import capture_snapshot
import check_demo_snapshot


def test_demo_snapshot_replays_public_market_data_without_network(tmp_path, monkeypatch):
    path = tmp_path / "snapshot.json.gz"
    assert capture_snapshot(path, recorded=True) == RECORDED_AS_OF
    original = path.read_bytes()
    monkeypatch.setenv("LATTICE_SNAPSHOT", "1")
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.setattr(snapshot, "SNAPSHOT_PATH", path)

    def deny_network(*args, **kwargs):
        raise AssertionError("Snapshot replay must not call a live transport")

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", deny_network)
    client = TestClient(app)
    captured = RECORDED_AS_OF.isoformat()
    assert client.get("/sources/calls").json() == []
    catalogue = client.get("/sources/catalogue").json()
    assert catalogue["snapshotAt"] == captured
    assert catalogue["countBasis"] == "capture_calls"
    counts = {(group["source"], row["endpoint"]): row["count"]
              for group in catalogue["groups"] for row in group["endpoints"]}
    assert counts["coingecko", "/coins/{id}/market_chart/range"] > 0
    assert counts["fred", "/fred/series/observations"] > 0
    assert counts["solana", "solana:getAccountInfo"] > 0
    assert counts["coingecko", "/onchain/wallets/{address}/pnl"] == 0
    health = {row["source"]: row for row in client.get("/sources").json()}
    for source in ("nyfed", "treasury"):
        assert health[source]["status"] == "snapshot"
        assert health[source]["capturedAt"] == captured
    assert client.get("/sources/calls").json() == []
    with gzip.open(path, "rt", encoding="utf-8") as saved:
        archive = json.load(saved)
    assert sum(counts.values()) == sum(archive["recordedCallCounts"].values())
    series = client.get("/series", params={"ids": "nvdax", "freq": "1h"})
    assert series.status_code == 200, series.text
    assert series.headers["X-Lattice-Data-Mode"] == "snapshot"
    assert series.headers["X-Lattice-Snapshot-At"] == captured
    for reply in (series, client.get("/series", params={"ids": "btc,sol"}),
                  client.get("/series", params={"ids": "us10y_real", "field": "yield"}),
                  client.get("/series", params={"ids": "reserves", "field": "level", "freq": "1w"})):
        assert reply.status_code == 200, reply.text
        assert all(item["points"] and not item["provenance"]["sample"] for item in reply.json())
    pools = client.get("/onchain/screen")
    assert pools.status_code == 200, pools.text
    assert pools.json()["params"]["snapshotAt"] == captured
    assert pools.json()["provenance"][0]["sample"] is False
    depth = client.post("/studies/run", json={"studyId": "pool_depth",
                        "params": {"pool": "49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6"},
                        "range": {"from": "2026-12-04", "to": "2026-12-11"}})
    assert depth.status_code == 200, depth.text
    assert depth.json()["refusal"]["observationCount"] == 0
    assert "active tick ranges" in depth.json()["refusal"]["reason"]
    assert depth.json()["params"]["snapshotAt"] == captured
    macro = client.get("/series", params={"ids": "sofr,reverse_repo,standing_repo,treasury_cash",
                                         "field": "level", "freq": "1d"})
    assert macro.status_code == 200, macro.text
    assert {row["instrumentId"]: row["provenance"]["source"] for row in macro.json()} == {
        "sofr": "nyfed", "reverse_repo": "nyfed", "standing_repo": "nyfed", "treasury_cash": "treasury",
    }
    assert all(len(row["points"]) > 400 and not row["provenance"]["sample"] for row in macro.json())
    capture_only_holdings = get_provider().coingecko_adapter().fetch_portfolio(RECORDED_FIXTURE_WALLET)
    assert capture_only_holdings.holdings
    assert client.get("/health").json()["fixtures"] is False
    assert client.get("/health").json()["snapshotAt"] == captured
    calls = client.get("/sources/calls").json()
    assert any(row["status"] == "snapshot" for row in calls)
    assert all(row["status"] in ("snapshot", 404) and row["lastAt"] == captured for row in calls)
    assert path.read_bytes() == original
    assert client.get("/sources/catalogue").json() == catalogue


def test_missing_snapshot_reports_unavailability(tmp_path, monkeypatch):
    monkeypatch.setenv("LATTICE_SNAPSHOT", "1")
    monkeypatch.setattr(snapshot, "SNAPSHOT_PATH", tmp_path / "missing.json.gz")
    response = TestClient(app).get("/health")
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "snapshot_unavailable"


def test_request_key_omits_private_credentials():
    request = httpx.Request("GET", "https://example.test/fred/series/observations",
                            params={"api_key": "placeholder-secret", "series_id": "WRESBAL"})
    _, params = json.loads(snapshot.request_key(request))
    assert params == {"series_id": "WRESBAL"}


def test_snapshot_coverage_lists_missing_inputs_and_replays_ohlc(tmp_path, monkeypatch):
    path = tmp_path / "coverage.json.gz"
    capture_snapshot(path, recorded=True)
    provider = snapshot.open_snapshot(path)
    requests = check_demo_snapshot.page_studies(provider)
    assert {"adf:sofr:level", "events:btc", "forecast:btc:gjr", "commonFactors"} <= requests.keys()
    candle = next(request for name, request in requests.items() if name.startswith("candles:"))
    monkeypatch.setattr(check_demo_snapshot, "page_studies", lambda _: {
        "pool with candles": candle,
        "missing study": {**candle, "studyId": "missing"},
        "missing instrument": {**candle, "params": {"asset": "missing"}},
    })
    report = check_demo_snapshot.check_snapshot(provider)
    assert report["series"] == {}
    assert report["limited"] == {}
    assert set(report["studies"]) == {"missing study", "missing instrument"}


def test_snapshot_default_requests_hit_cache_before_worker_admission(tmp_path, monkeypatch):
    path = tmp_path / "snapshot.json.gz"
    capture_snapshot(path, recorded=True)
    monkeypatch.setenv("LATTICE_SNAPSHOT", "1")
    monkeypatch.setenv("LATTICE_SNAPSHOT_PATH", str(path))
    provider = get_provider()
    evaluator = get_study_evaluator()
    warm_range = {"from": "2025-06-01T00:00:00Z", "to": "2026-12-11T00:00:00Z"}
    page_range = {**warm_range, "to": "2026-12-13T16:29:17Z"}
    params = {"asset": "nvdax"}
    result = evaluator.run(provider, study_id="weekend_gap", raw_params=params, raw_range=warm_range)
    key, _ = evaluator.snapshot_request(provider, "weekend_gap", params, warm_range)
    assert evaluator.snapshot_request(provider, "weekend_gap", params, page_range)[0] == key

    async def reject_submission(*args, **kwargs):
        raise AssertionError("A warmed browse request must not enter the study queue")

    monkeypatch.setattr("app.main.STUDY_EXECUTOR.run", reject_submission)
    client = TestClient(app)
    for workspace in ("first", "second"):
        response = client.post("/studies/run", json={"studyId": "weekend_gap", "params": params,
                               "range": page_range, "workspaceId": workspace})
        assert response.status_code == 200, response.text
        assert response.json()["stats"] == result.model_dump(by_alias=True, mode="json")["stats"]
        assert client.get("/ledger", params={"workspaceId": workspace}).json()["correctionTestCount"] == 0
    monkeypatch.setattr(provider, "snapshot_hash", sha256(b"different archive content").hexdigest())
    assert evaluator.snapshot_request(provider, "weekend_gap", params, warm_range)[0] != key


def test_snapshot_path_default_and_custom_env_override(tmp_path, monkeypatch):
    monkeypatch.delenv("LATTICE_SNAPSHOT_PATH", raising=False)
    assert snapshot.snapshot_path() == snapshot.SNAPSHOT_PATH

    custom_path = tmp_path / "mounted_volume" / "demo-snapshot.json.gz"
    assert capture_snapshot(custom_path, recorded=True) == RECORDED_AS_OF

    monkeypatch.setenv("LATTICE_SNAPSHOT", "1")
    monkeypatch.setenv("LATTICE_FIXTURES", "0")
    monkeypatch.setenv("LATTICE_SNAPSHOT_PATH", str(custom_path))
    assert snapshot.snapshot_path() == custom_path

    def deny_network(*args, **kwargs):
        raise AssertionError("Custom-path snapshot replay must not call a live transport")

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", deny_network)
    client = TestClient(app)
    health = client.get("/health")
    assert health.status_code == 200, health.text
    assert health.json()["snapshotAt"] == RECORDED_AS_OF.isoformat()
    assert health.headers["X-Lattice-Data-Mode"] == "snapshot"
    assert health.headers["X-Lattice-Snapshot-At"] == RECORDED_AS_OF.isoformat()

    series = client.get("/series", params={"ids": "nvdax", "freq": "1h"})
    assert series.status_code == 200, series.text
    assert series.json()[0]["points"]

    # Missing custom path surfaces 503 snapshot_unavailable
    monkeypatch.setenv("LATTICE_SNAPSHOT_PATH", str(tmp_path / "missing-volume.json.gz"))
    missing = client.get("/health")
    assert missing.status_code == 503
    assert missing.json()["error"]["code"] == "snapshot_unavailable"


def test_demo_snapshot_fits_both_execution_cost_pools_with_fees_and_derivatives(tmp_path, monkeypatch):
    path = tmp_path / "snapshot.json.gz"
    assert capture_snapshot(path, recorded=True) == RECORDED_AS_OF
    monkeypatch.setenv("LATTICE_SNAPSHOT", "1")
    monkeypatch.setenv("LATTICE_FIXTURES", "0")
    monkeypatch.delenv("LATTICE_SNAPSHOT_PATH", raising=False)
    monkeypatch.setattr(snapshot, "SNAPSHOT_PATH", path)

    def deny_network(*args, **kwargs):
        raise AssertionError("Snapshot replay must not call a live transport")

    monkeypatch.setattr(httpx.HTTPTransport, "handle_request", deny_network)
    client = TestClient(app)

    expected = [
        ("49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6", 10.0, "solana:getAccountInfo/DrdecJVzkaRsf1TQu1g7iFncaokikVTHqpzPjenjRySY"),
        ("Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE", 4.0, "solana:getAccountInfo/Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE"),
    ]
    for pool_addr, expected_fee_bps, expected_endpoint in expected:
        resp = client.post(
            "/studies/run",
            json={
                "studyId": "execution_cost",
                "params": {"pool": pool_addr, "notionalUsd": 1000},
                "range": {"from": "2026-11-11T00:00:00Z", "to": "2026-12-11T00:00:00Z"},
            },
        )
        assert resp.status_code == 200, f"{pool_addr}: {resp.text}"
        body = resp.json()
        data = body["payload"]["data"]
        assert data["feeKnown"] is True
        assert data["feeBps"] == expected_fee_bps
        assert data["feeSource"] == expected_endpoint
        assert data["trades"] >= 21
        cal = data.get("calibration") or {}
        assert cal.get("feeBps") == expected_fee_bps
        assert any(
            p["source"] == "solana" and p["endpoint"] == expected_endpoint and p["sample"] is False
            for p in body["provenance"]
        )

    deriv = client.get("/derivatives/snapshot")
    assert deriv.status_code == 200, deriv.text
    dbody = deriv.json()
    assert dbody["snapshot"] is True
    assert dbody["snapshotKind"] == "point_in_time"
    assert dbody["dataMode"] == "snapshot"
    assert dbody["snapshotAt"] == RECORDED_AS_OF.isoformat()
    assert dbody["provenance"]["sample"] is False
    assert [a["asset"] for a in dbody["assets"]] == ["BTC", "ETH", "SOL"]
    for asset in dbody["assets"]:
        assert asset["openInterestUsd"] > 0
        assert asset["fundingRate"] is not None
        assert asset["basis"] is not None
        assert len(asset["venuesUsed"]) >= 1
