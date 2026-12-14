"""API resilience tests: 20 concurrent study requests with responsive /health, 503 backpressure, 504 timeout."""
from __future__ import annotations

import asyncio
from collections import Counter
from statistics import median
from threading import Event
import time

import httpx
import pytest
from fastapi.testclient import TestClient

from app import main as app_main
from app.executor import BoundedStudyExecutor, StudyQueueFullError, StudyTimeoutError
from app.main import app


@pytest.mark.parametrize(("status", "failure"), [
    (400, app_main.ApiError(400, "invalid_params", "Bad study parameters")),
    (429, None),
    (503, StudyQueueFullError()),
    (504, StudyTimeoutError(1)),
    (500, RuntimeError("unexpected failure")),
])
def test_browser_can_read_api_errors(monkeypatch, status, failure):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    monkeypatch.setenv("LATTICE_RATE_LIMIT_ENABLED", "1")
    monkeypatch.setattr(app_main.RATE_LIMITER, "check", lambda *a, **kw: 5 if status == 429 else None)

    async def fail(*args):
        raise failure

    monkeypatch.setattr(app_main.STUDY_EXECUTOR, "run", fail)
    client = TestClient(app, raise_server_exceptions=False)
    origin = {"Origin": "http://localhost:3000"}
    success = client.get("/health", headers=origin)
    response = client.post("/studies/run", json={"studyId": "model_fit"}, headers=origin)
    assert response.status_code == status, response.text
    for name in ("Access-Control-Allow-Origin", "Access-Control-Expose-Headers", "Vary"):
        assert response.headers[name] == success.headers[name]
    assert response.json()["error"]["requestId"]
    if status in (429, 503, 504):
        assert int(response.headers["Retry-After"]) > 0
    denied = client.post("/studies/run", json={}, headers={"Origin": "https://untrusted.example"})
    assert "Access-Control-Allow-Origin" not in denied.headers


@pytest.mark.anyio
async def test_deployed_limits_keep_health_fast_under_cpu_load(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    monkeypatch.setenv("LATTICE_RATE_LIMIT_ENABLED", "0")
    monkeypatch.setenv("LATTICE_STUDY_WORKERS", "2")
    monkeypatch.setenv("LATTICE_STUDY_MAX_QUEUE", "6")
    monkeypatch.setenv("LATTICE_STUDY_TIMEOUT_SECONDS", "45")
    executor = BoundedStudyExecutor()
    monkeypatch.setattr(app_main, "STUDY_EXECUTOR", executor)
    original = app_main._evaluate_study_item
    started = Event()

    def cpu_bound(body):
        started.set()
        end = time.perf_counter() + .3
        while time.perf_counter() < end:
            sum(i * i for i in range(500))
        return original(body)

    monkeypatch.setattr(app_main, "_evaluate_study_item", cpu_bound)
    payload = {"studyId": "rolling_beta", "params": {"x": "us10y_real", "y": "btc", "window": "60D"},
               "range": {"from": "2026-06-01T00:00:00Z", "to": "2026-12-11T00:00:00Z"}}
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
        studies = [asyncio.create_task(client.post("/studies/run", json=payload)) for _ in range(20)]
        assert await asyncio.to_thread(started.wait, 2)
        health = []
        for _ in range(8):
            tick = time.perf_counter()
            response = await client.get("/health")
            health.append(time.perf_counter() - tick)
            assert response.status_code == 200 and response.json()["ok"]
            await asyncio.sleep(.03)
        responses = await asyncio.gather(*studies)
    executor.shutdown()
    outcomes = Counter(response.status_code for response in responses)
    print(f"20 study requests: {dict(outcomes)}; /health median={median(health):.4f}s max={max(health):.4f}s")
    assert max(health) < 1
    assert outcomes[200] and outcomes[503] and not outcomes[504]
    assert all(response.headers.get("Retry-After") == "5" for response in responses if response.status_code == 503)


@pytest.mark.anyio
async def test_expired_jobs_do_not_free_slots_early_or_execute_when_dequeued(monkeypatch):
    monkeypatch.setenv("LATTICE_STUDY_WORKERS", "1")
    monkeypatch.setenv("LATTICE_STUDY_MAX_QUEUE", "1")
    monkeypatch.setenv("LATTICE_STUDY_TIMEOUT_SECONDS", ".08")
    executor = BoundedStudyExecutor()
    monkeypatch.setattr(app_main, "STUDY_EXECUTOR", executor)
    worker_started, release = Event(), Event()
    ran = []

    def run(body):
        ran.append(body["studyId"])
        worker_started.set()
        release.wait(5)
        raise ValueError("Test worker finished")

    monkeypatch.setattr(app_main, "_evaluate_study_item", run)
    try:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            running = asyncio.create_task(client.post("/studies/run", json={"studyId": "running"}))
            assert await asyncio.to_thread(worker_started.wait, 2)
            queued = await client.post("/studies/run", json={"studyId": "queued"})
            assert queued.status_code == (await running).status_code == 504
            assert queued.headers["Retry-After"] == "10"
            overflow = await client.post("/studies/run", json={"studyId": "overflow"})
            assert overflow.status_code == 503
            release.set()
            for _ in range(100):
                if executor._in_flight == 0:
                    break
                await asyncio.sleep(.01)
            assert executor._in_flight == 0 and ran == ["running"]
    finally:
        release.set()
        executor.shutdown()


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
    assert max(health_latencies) < 1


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
