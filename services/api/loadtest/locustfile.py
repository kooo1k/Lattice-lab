"""QA-06 Locust load test simulating a realistic hackathon judge session.

Designed for 20 concurrent users over 5 minutes against any configurable target URL:
    locust -f services/api/loadtest/locustfile.py --host https://<your-api> -u 20 -r 4 -t 5m --headless

Always uses a dedicated workspaceId ("loadtest" by default) so load-test runs never
pollute the production research ledgers ("weekend", "macro", "default").
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
import os
import random

from locust import HttpUser, between, task

DEFAULT_TARGET_URL = os.getenv("LATTICE_LOADTEST_URL", "http://127.0.0.1:8000").rstrip("/")
LOADTEST_WORKSPACE = os.getenv("LATTICE_LOADTEST_WORKSPACE", "loadtest").strip() or "loadtest"

WEEKEND_ASSETS = ("nvdax", "tslax", "aaplx", "spyx")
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
                    "terms": [
                        {
                            "id": "weekend",
                            "source": f"{asset}_weekend_move",
                            "label": f"{asset.upper()} weekend move",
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
            "/studies/run",
            json={
                "studyId": "compass",
                "workspaceId": LOADTEST_WORKSPACE,
                "params": {"driver": "us10y_real", "window": 60},
                "range": _utc_day_range(730),
            },
            name="POST /studies/run [compass]",
        )

    @task(2)
    def open_onchain_derivatives_and_events(self) -> None:
        self.client.get("/onchain/screen", name="GET /onchain/screen")
        self.client.get("/derivatives/snapshot", name="GET /derivatives/snapshot")
        self.client.get("/events", name="GET /events")

    @task(2)
    def open_backtest_and_execution_costs(self) -> None:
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
