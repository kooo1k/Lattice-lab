from datetime import timedelta
import json
import logging
from pathlib import Path
import threading
import tomllib

from fastapi.testclient import TestClient

from app import main
from app.demo import demo_requests, recorded_page_requests, snapshot_first_load_requests, snapshot_regime_detail_requests
from app.executor import study_max_queue, study_timeout_seconds, study_workers_count
from app.security import SlidingWindowRateLimiter, rate_limit_rule_for
from app.snapshot import open_snapshot
from app.studies import StudyEvaluator
from capture_demo_snapshot import capture_snapshot


def test_snapshot_startup_warms_first_load_and_preserves_response_bytes(tmp_path, monkeypatch, caplog):
    path = tmp_path / "snapshot.json.gz"
    capture_snapshot(path, recorded=True)
    provider = open_snapshot(path)
    evaluator = StudyEvaluator()
    warming = threading.Event()
    release_warmup = threading.Event()
    original_warm = main.warm_demo

    def warm(p, e):
        warming.set()
        assert release_warmup.wait(timeout=10)
        original_warm(p, e)

    monkeypatch.setenv("LATTICE_FIXTURES", "0")
    monkeypatch.setenv("LATTICE_SNAPSHOT", "1")
    monkeypatch.setattr(main, "get_provider", lambda: provider)
    monkeypatch.setattr(main, "get_study_evaluator", lambda: evaluator)
    monkeypatch.setattr(main, "warm_demo", warm)
    caplog.set_level(logging.INFO, logger="uvicorn.error.app.demo")

    day = provider.as_of().replace(hour=0, minute=0, second=0, microsecond=0)
    # The Workstation's first chart requests end at the current second. Fit and batch requests end at midnight.
    today = day + timedelta(days=2)
    year = {"from": (today - timedelta(days=365)).isoformat(), "to": today.isoformat()}
    clock = today + timedelta(seconds=7231)
    charts = {"from": (clock - timedelta(days=365)).isoformat(), "to": clock.isoformat()}
    annual = ("btc", "us10y_real", "reserves", "usd_broad")
    launch = {"from": "2025-06-01T00:00:00Z", "to": clock.isoformat()}
    # This JSON representation is what modelRequest emits before the first instrument labels arrive.
    weekend_variant = {
        "studyId": "model_fit", "params": {
            "y": "nvdax_monday_gap", "estimator": "HAC", "hacLags": 3, "regime": "stressed",
            "terms": json.dumps([{"id": "weekend", "source": "nvdax_weekend_move", "label": "nvdax weekend move"}]),
        }, "range": launch,
    }
    rolling = {"studyId": "rolling_beta", "params": {"x": "us10y_real", "y": "btc", "window": "60D"}, "range": charts}
    batch = {"items": [
        {"studyId": study, "params": {"y": "btc", "transform": transform}, "range": year}
        for transform in ("level", "change") for study in ("adf", "kpss")
    ]}
    recorded = recorded_page_requests(provider, demo_requests(provider))
    first = snapshot_first_load_requests(provider, recorded)
    macro = [req for name, req in first.items() if name.startswith(("macro:", "macroChart:", "workbench:"))]
    assert len(macro) == 29
    assert sum(req["studyId"] in {"adf", "kpss"} for req in macro) == 4 * len(annual)

    with TestClient(main.app) as client:
        try:
            assert warming.wait(timeout=10)
            response = client.get("/health")
            assert response.status_code == 200
            assert response.json()["dataMode"] == "snapshot"
            assert not main.app.state.demo_ready.is_set()
        finally:
            release_warmup.set()
        client.portal.call(main.app.state.demo_ready.wait)
        assert "Snapshot warmup cached" in caplog.text
        assert "unique study keys in" in caplog.text

        def unexpected_compute(body):
            raise AssertionError(f"Warmed browser request reached the executor: {body}")

        compass = {
            "studyId": "compass", "params": {"driver": "us10y_real"},
            "range": {"from": (day - timedelta(days=729)).isoformat(), "to": (day + timedelta(days=1)).isoformat()},
        }
        pool = recorded["poolDepth"]["params"]["pool"]
        pool_range = {"from": (today - timedelta(days=7)).date().isoformat(), "to": today.date().isoformat()}
        default_pages = [
            {"studyId": "weekend_gap", "params": {"asset": "nvdax"}, "range": launch},
            {"studyId": "signal_backtest",
             "params": {"y": "nvdax_monday_gap", "x": "nvdax_weekend_move", "pool": pool},
             "range": {**launch, "to": today.isoformat()}},
            {"studyId": "pool_depth", "params": {"pool": pool}, "range": pool_range},
            {"studyId": "exit_liquidity",
             "params": {"maxImpactPct": 2, "holdings": [{"asset": "nvdax", "amount": 100, "pool": pool}]},
             "range": pool_range},
            compass,
        ]
        key, _ = evaluator.snapshot_request(provider, compass["studyId"], compass["params"], compass["range"])
        assert key is not None
        details = snapshot_regime_detail_requests(provider, evaluator.cached_snapshot(key))
        assert "regime:heatmap:compass" in details
        assert "regime:selectedBeta" in details

        with monkeypatch.context() as hot:
            hot.setattr(main, "_evaluate_study_item", unexpected_compute)
            # Includes both macro label keys, all child stationarity keys and the hidden starter studies.
            for body in macro + [weekend_variant] + default_pages + list(details.values()):
                response = client.post("/studies/run", json=body)
                assert response.status_code == 200, response.text
            hot_single = client.post("/studies/run", json=rolling)
            hot_batch = client.post("/studies/run-batch", json=batch)
            hot_model = client.post("/studies/run", json=weekend_variant)
            assert hot_single.status_code == hot_batch.status_code == 200

        evaluator.clear_cache()
        assert client.post("/studies/run", json=rolling).content == hot_single.content
        evaluator.clear_cache()
        assert client.post("/studies/run-batch", json=batch).content == hot_batch.content
        evaluator.clear_cache()
        assert client.post("/studies/run", json=weekend_variant).content == hot_model.content


def test_fly_study_limit_and_cold_queue_guard(monkeypatch):
    fly = Path(__file__).resolve().parents[3] / "fly.toml"
    config = tomllib.loads(fly.read_text(encoding="utf-8"))["env"]
    for key, value in config.items():
        monkeypatch.setenv(key, value)

    assert rate_limit_rule_for("POST", "/studies/run") == ("studies", 240, 60)
    assert rate_limit_rule_for("POST", "/studies/run-batch") == ("studies", 240, 60)
    limiter = SlidingWindowRateLimiter()
    for _ in range(240):
        assert limiter.check("studies", "192.0.2.1", limit=240, window_seconds=60) is None
    assert 1 <= limiter.check("studies", "192.0.2.1", limit=240, window_seconds=60) <= 60
    # The cold snapshot measurement did not pass the requested gate for increasing the queue.
    assert (study_workers_count(), study_max_queue(), study_timeout_seconds()) == (2, 6, 45)
