"""API resilience tests: 20 concurrent study requests with responsive /health, 503 backpressure, 504 timeout."""
from __future__ import annotations

import asyncio
import time

import httpx
import pytest
from fastapi.testclient import TestClient

from app import main as app_main
from app.main import app


@pytest.mark.anyio
async def test_health_stays_responsive_under_20_concurrent_slow_study_requests(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    monkeypatch.setenv("LATTICE_RATE_LIMIT_ENABLED", "0")
    monkeypatch.setenv("LATTICE_STUDY_WORKERS", "4")
    monkeypatch.setenv("LATTICE_STUDY_MAX_QUEUE", "20")
    monkeypatch.setenv("LATTICE_STUDY_TIMEOUT_SECONDS", "15")

    real_eval = app_main._evaluate_study_item

    def slow_eval(body):
        time.sleep(0.25)
        return real_eval(body)

    monkeypatch.setattr(app_main, "_evaluate_study_item", slow_eval)

    payload = {
        "studyId": "rolling_beta",
        "workspaceId": "resilience_test",
        "params": {"x": "us10y_real", "y": "btc", "window": "60D"},
        "range": {"from": "2026-06-01T00:00:00Z", "to": "2026-12-11T00:00:00Z"},
    }

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        study_tasks = [asyncio.create_task(client.post("/studies/run", json=payload)) for _ in range(20)]
        # Give study requests a moment to saturate the 4 study workers and fill the queue
        await asyncio.sleep(0.05)

        health_latencies: list[float] = []
        for _ in range(5):
            t0 = time.perf_counter()
            h = await client.get("/health")
            health_latencies.append(time.perf_counter() - t0)
            assert h.status_code == 200
            assert h.json()["ok"] is True
            await asyncio.sleep(0.05)

        study_responses = await asyncio.gather(*study_tasks)

    assert all(r.status_code == 200 for r in study_responses)
    # /health must never block behind the 20 queued study runs (~1.25s total queue drain)
    assert max(health_latencies) < 0.25


@pytest.mark.anyio
async def test_study_queue_backpressure_returns_503_with_retry_after(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    monkeypatch.setenv("LATTICE_RATE_LIMIT_ENABLED", "0")
    monkeypatch.setenv("LATTICE_STUDY_WORKERS", "1")
    monkeypatch.setenv("LATTICE_STUDY_MAX_QUEUE", "1")
    monkeypatch.setenv("LATTICE_STUDY_TIMEOUT_SECONDS", "10")

    real_eval = app_main._evaluate_study_item

    def slow_eval(body):
        time.sleep(0.35)
        return real_eval(body)

    monkeypatch.setattr(app_main, "_evaluate_study_item", slow_eval)

    payload = {
        "studyId": "rolling_beta",
        "workspaceId": "queue_test",
        "params": {"x": "us10y_real", "y": "btc", "window": "60D"},
        "range": {"from": "2026-06-01T00:00:00Z", "to": "2026-12-11T00:00:00Z"},
    }

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        responses = await asyncio.gather(*[client.post("/studies/run", json=payload) for _ in range(5)])

    rejected = [r for r in responses if r.status_code == 503]
    assert len(rejected) >= 2
    for r in rejected:
        assert int(r.headers["Retry-After"]) >= 1
        assert r.json()["error"]["code"] == "study_queue_full"
        assert r.json()["error"]["requestId"]


@pytest.mark.anyio
async def test_study_timeout_returns_504_with_retry_after(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    monkeypatch.setenv("LATTICE_RATE_LIMIT_ENABLED", "0")
    monkeypatch.setenv("LATTICE_STUDY_WORKERS", "2")
    monkeypatch.setenv("LATTICE_STUDY_MAX_QUEUE", "4")
    monkeypatch.setenv("LATTICE_STUDY_TIMEOUT_SECONDS", "0.15")

    def hung_eval(body):
        time.sleep(0.6)
        raise AssertionError("Should have timed out before returning")

    monkeypatch.setattr(app_main, "_evaluate_study_item", hung_eval)

    payload = {
        "studyId": "rolling_beta",
        "workspaceId": "timeout_test",
        "params": {"x": "us10y_real", "y": "btc", "window": "60D"},
        "range": {"from": "2026-06-01T00:00:00Z", "to": "2026-12-11T00:00:00Z"},
    }

    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as client:
        resp = await client.post("/studies/run", json=payload)

    assert resp.status_code == 504
    assert int(resp.headers["Retry-After"]) >= 1
    assert resp.json()["error"]["code"] == "study_timeout"
    assert resp.json()["error"]["requestId"]


def test_weekend_gap_study_output_states_1000_et_hourly_bar(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    client = TestClient(app)

    resp = client.post(
        "/studies/run",
        json={
            "studyId": "weekend_gap",
            "params": {"asset": "nvdax"},
            "range": {"from": "2025-06-01T00:00:00Z", "to": "2026-12-11T00:00:00Z"},
        },
    )
    assert resp.status_code == 200, resp.text
    assumptions = resp.json()["method"]["assumptions"]
    proxy = next(a for a in assumptions if a["name"] == "Monday open proxy")
    assert "10:00 ET hourly bar" in proxy["detail"]
    assert "30 minutes after the NYSE open" in proxy["detail"]
