from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from threading import Barrier, Lock
from time import perf_counter

from fastapi.testclient import TestClient
from lattice_contracts.models import StudyResult
from lattice_data.recorded_fixtures import make_recorded_coingecko_adapter, make_recorded_fred_adapter
from lattice_data.storage import SeriesStore

from app.main import app
from app.provider import ApiError, DataProvider, set_provider_for_tests
from app.studies import get_study_evaluator


RECORDED_UNIVERSE = "btc,eth,sol,bnb,xrp,doge,ada,avax,link,sui,nvdax,tslax,aaplx,msftx,spyx,qqqx,gold"


def _rows(payload):
    return [dict(zip(payload.data["columns"], row, strict=True)) for row in payload.data["rows"]]


def test_compass_single_call_for_17_assets_and_daily_cache(monkeypatch, tmp_path):
    provider = DataProvider([make_recorded_coingecko_adapter(), make_recorded_fred_adapter()],
                            fixture_mode=True, store=SeriesStore(data_dir=tmp_path, prefix="compass__"))
    evaluator = get_study_evaluator()
    evaluator.clear_cache()
    load_calls = Counter()
    quant_calls = []
    original_load = provider.load_or_fetch_series
    original_run = evaluator._run_model
    lock = Lock()

    def track_load(key, **kwargs):
        with lock:
            load_calls[key] += 1
        return original_load(key, **kwargs)

    def track_run(model, ctx):
        quant_calls.append(model.definition.id)
        return original_run(model, ctx)

    monkeypatch.setattr(provider, "load_or_fetch_series", track_load)
    monkeypatch.setattr(evaluator, "_run_model", track_run)
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    set_provider_for_tests(provider, fixture_mode=True)
    request = {
        "studyId": "compass", "params": {"driver": "us10y_real", "window": 60, "series": RECORDED_UNIVERSE},
        "range": {"from": "2025-12-12", "to": "2026-12-11"},
    }
    try:
        client = TestClient(app)
        started = perf_counter()
        response = client.post("/studies/run", json=request)
        elapsed = perf_counter() - started
        print(f"Cold 17-asset HTTP request: {elapsed:.3f}s")
        assert response.status_code == 200, response.text
        # Cold API requests include first-time DuckDB writes, which have taken over five seconds on shared runners.
        assert elapsed < 7, f"Cold 17-asset HTTP request took {elapsed:.3f}s"
        result = StudyResult.model_validate(response.json())
        rows = _rows(result.payload)
        assert len(rows) == 51
        assert {row["asset"] for row in rows} == set(RECORDED_UNIVERSE.split(","))
        assert {row["offsetDays"] for row in rows} == {0, 15, 30}
        absent = [(row["asset"], row["offsetDays"]) for row in rows if row["betaLo"] is None or row["betaQ"] is None]
        assert len(absent) <= 3, absent
        assert all(row["volatilityPercentile"] is not None for row in rows)
        assert len(load_calls) == 17 and all(n == 1 for n in load_calls.values())
        assert len(result.provenance) == 18
        assert quant_calls == ["compass"]

        same_day = {**request, "params": {**request["params"], "window": "60D"},
                    "range": {**request["range"], "to": "2026-12-11T17:00:00Z"}}
        assert client.post("/studies/run", json=same_day).json() == response.json()
        assert quant_calls == ["compass"]

        # Concurrent requests on a different date share one new computation.
        next_day = {**request, "range": {**request["range"], "to": "2026-12-10"}}
        barrier = Barrier(2)

        def post_together(_):
            barrier.wait(timeout=5)
            return client.post("/studies/run", json=next_day)

        with ThreadPoolExecutor(2) as pool:
            first, second = list(pool.map(post_together, range(2)))
        assert first.status_code == second.status_code == 200
        assert first.json() == second.json()
        assert first.json() != response.json()
        assert quant_calls == ["compass", "compass"]
        assert all(n == 2 for n in load_calls.values())
    finally:
        set_provider_for_tests(None, fixture_mode=True)
        evaluator.clear_cache()


def test_default_compass_keeps_whole_provider_universe(monkeypatch):
    provider = DataProvider([make_recorded_coingecko_adapter(), make_recorded_fred_adapter()], fixture_mode=True)
    evaluator = get_study_evaluator()
    evaluator.clear_cache()
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    load = provider.load_or_fetch_series

    def one_unavailable(key, **kwargs):
        if key == "xaut":
            raise ApiError(404, "upstream_error", "No recorded response")
        return load(key, **kwargs)

    monkeypatch.setattr(provider, "load_or_fetch_series", one_unavailable)
    set_provider_for_tests(provider, fixture_mode=True)
    try:
        response = TestClient(app).post("/studies/run", json={
            "studyId": "compass", "params": {"window": "30", "driver": "usd_broad"},
            "range": {"from": "2025-12-12", "to": "2026-12-11"},
        })
        assert response.status_code == 200, response.text
        rows = _rows(StudyResult.model_validate(response.json()).payload)
        names = {inst.id for inst in provider.instruments()
                 if inst.asset_class in ("crypto", "solana_token", "tokenized_stock", "tokenized_commodity")}
        assert {row["asset"] for row in rows} == names
        assert all(row["beta"] is None for row in rows if row["asset"] == "xaut")
        assert any(row["beta"] is not None for row in rows)
    finally:
        set_provider_for_tests(None, fixture_mode=True)
        evaluator.clear_cache()
