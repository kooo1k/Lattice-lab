"""QA-06 Locust load test simulating a realistic hackathon judge session.

Designed for 20 concurrent users over 5 minutes against any configurable target URL:
    locust -f services/api/loadtest/locustfile.py --host https://<your-api> -u 20 -r 4 -t 5m --headless

Browse requests omit `record`, so they do not alter the research ledger.
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
import os
import random

from locust import HttpUser, between, task

DEFAULT_TARGET_URL = os.getenv("LATTICE_LOADTEST_URL", "http://127.0.0.1:8000").rstrip("/")
LOADTEST_WORKSPACE = os.getenv("LATTICE_LOADTEST_WORKSPACE", "loadtest").strip() or "loadtest"

WEEKEND_ASSETS = ("nvdax", "tslax", "aaplx", "spyx")
ASSET_SYMBOLS = {"nvdax": "NVDAx", "tslax": "TSLAx", "aaplx": "AAPLx", "spyx": "SPYx"}
EXECUTION_POOLS = (
    "49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6",  # NVDAx / USDC
    "Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE",  # SOL / USDC
)


def _utc_day_range(days: int) -> dict[str, str]:
    now = datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    start = now - timedelta(days=days)
    return {
        "from": start.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "to": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
    }


def _weekend_full_range() -> dict[str, str]:
    now = datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    return {
        "from": "2025-06-01T00:00:00Z",
        "to": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
    }


class JudgeSessionUser(HttpUser):
    """Simulates a judge opening workspaces, switching assets, running studies, and inspecting the ledger."""

    host = DEFAULT_TARGET_URL
    wait_time = between(1.5, 4.0)

    def on_start(self) -> None:
        self._last_repro_key: str | None = None
        self.client.get("/health", name="GET /health")
        self.client.get("/instruments", name="GET /instruments")
        self.client.get("/studies", name="GET /studies")
        self.open_weekend_gap_and_switch_asset()
        self.open_macro_liquidity_workspace()
        self.open_regime_map()
        self.open_onchain_derivatives_and_events()
        self.open_backtest_and_execution_costs()
        self.open_ledger_and_copy_as_python()
        self.open_sources_and_lab()

    @task(4)
    def open_weekend_gap_and_switch_asset(self) -> None:
        self.client.get("/weekend/assets", name="GET /weekend/assets")
        asset = random.choice(WEEKEND_ASSETS)
        rng = _weekend_full_range()
        with self.client.post(
            "/studies/run",
            json={
                "studyId": "weekend_gap",
                "workspaceId": LOADTEST_WORKSPACE,
                "params": {"asset": asset},
                "range": rng,
            },
            name="POST /studies/run [weekend_gap]",
            catch_response=True,
        ) as resp:
            if resp.status_code == 200:
                key = (resp.json().get("params") or {}).get("reproducibilityKey")
                if isinstance(key, str) and len(key) == 64:
                    self._last_repro_key = key
                resp.success()
            else:
                resp.failure(f"weekend_gap ({asset}) returned {resp.status_code}")

        self.client.post(
            "/studies/run",
            json={
                "studyId": "model_fit",
                "workspaceId": LOADTEST_WORKSPACE,
                "params": {
                    "y": f"{asset}_monday_gap",
                    "estimator": "HAC",
                    "hacLags": 3,
                    "regime": "all",
                    "terms": [
                        {
                            "id": "weekend",
                            "source": f"{asset}_weekend_move",
                            "label": f"{ASSET_SYMBOLS[asset]} weekend move",
                        }
                    ],
                },
                "range": rng,
            },
            name="POST /studies/run [weekend model_fit]",
        )

    @task(3)
    def open_macro_liquidity_workspace(self) -> None:
        rng = _utc_day_range(365)
        self.client.get(
            "/series",
            params={"ids": "btc,us10y_real,reserves", "field": "price", "freq": "1d"},
            name="GET /series [macro]",
        )
        self.client.post(
            "/studies/run",
            json={
                "studyId": "rolling_beta",
                "workspaceId": LOADTEST_WORKSPACE,
                "params": {"x": "us10y_real", "y": "btc", "window": "60D"},
                "range": rng,
            },
            name="POST /studies/run [rolling_beta]",
        )
        self.client.post(
            "/studies/run", json={"studyId": "model_fit", "params": {"y": "btc", "estimator": "HAC",
                "hacLags": 5, "regime": "all", "rollingWindow": 60,
                "terms": [{"id": key} for key in ("us10y_real", "reserves", "usd_broad")]}, "range": rng},
            name="POST /studies/run [macro model_fit]",
        )

    @task(2)
    def open_regime_map(self) -> None:
        self.client.post(
            "/studies/run",
            json={
                "studyId": "compass",
                "workspaceId": LOADTEST_WORKSPACE,
                "params": {"driver": "us10y_real"},
                "range": _utc_day_range(730),
            },
            name="POST /studies/run [compass]",
        )
        self.client.post("/studies/run", json={"studyId": "regime_shading", "params": {"y": "btc"},
                         "range": _utc_day_range(365)}, name="POST /studies/run [regime_shading]")

    @task(2)
    def open_onchain_derivatives_and_events(self) -> None:
        self.client.get("/onchain/screen", params={"minLiquidityUsd": 10000}, name="GET /onchain/screen")
        self.client.get("/derivatives/snapshot", name="GET /derivatives/snapshot")
        self.client.get("/events", name="GET /events")
        day = datetime.now(UTC).date()
        rng = {"from": (day - timedelta(days=7)).isoformat(), "to": day.isoformat()}
        with self.client.post("/studies/run", json={"studyId": "pool_depth", "params": {"pool": EXECUTION_POOLS[0]},
                              "range": rng}, name="POST /studies/run [pool_depth]", catch_response=True) as response:
            if response.status_code == 422 and response.json().get("error", {}).get("code") == "insufficient_data":
                # The captured CLMM lacks active tick ranges; the page shows the API's explanation.
                response.success()
        self.client.post("/studies/run", json={"studyId": "exit_liquidity", "params": {
            "holdings": [{"asset": "nvdax", "amount": 100, "pool": EXECUTION_POOLS[0]}], "maxImpactPct": 2},
            "range": rng}, name="POST /studies/run [exit_liquidity]")

    @task(2)
    def open_backtest_and_execution_costs(self) -> None:
        self.client.post("/studies/run", json={
            "studyId": "signal_backtest",
            "params": {"x": "nvdax_weekend_move", "y": "nvdax_monday_gap", "pool": EXECUTION_POOLS[0]},
            "range": _weekend_full_range(),
        }, name="POST /studies/run [signal_backtest]")
        pool = random.choice(EXECUTION_POOLS)
        self.client.post(
            "/studies/run",
            json={
                "studyId": "execution_cost",
                "workspaceId": LOADTEST_WORKSPACE,
                "params": {"pool": pool, "notionalUsd": 1000},
                "range": _utc_day_range(30),
            },
            name="POST /studies/run [execution_cost]",
        )

    @task(2)
    def open_ledger_and_copy_as_python(self) -> None:
        self.client.get(
            "/ledger",
            params={"workspaceId": LOADTEST_WORKSPACE, "limit": 50},
            name="GET /ledger [loadtest]",
        )
        if self._last_repro_key:
            self.client.get(
                f"/studies/code/{self._last_repro_key}",
                name="GET /studies/code/{key}",
            )

    @task(1)
    def open_sources_and_lab(self) -> None:
        self.client.get("/health", name="GET /health")
        self.client.get("/sources", name="GET /sources")
        self.client.get("/sources/calls", name="GET /sources/calls")
        self.client.post("/hypothesis/parse", json={"claim": "Does NVDAx weekend trading predict the Monday open?"},
                         name="POST /hypothesis/parse")
