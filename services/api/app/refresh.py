"""Scheduled background refresh for live demo series and studies (DO-03).

Runs only in live mode (LATTICE_FIXTURES=0, LATTICE_SNAPSHOT!=1).
Disabled in fixture and snapshot modes. Interval is configured via
LATTICE_REFRESH_SECONDS (default 900 seconds = 15 minutes; <= 0 disables).
"""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
import logging
import os
import threading
import time

from lattice_data.adapters.coingecko import CoinGeckoAdapter
from lattice_data.adapters.fred import FredAdapter

from app.demo import demo_requests
from app.executor import STUDY_EXECUTOR, StudyQueueFullError
from app.provider import ApiError, DataProvider
from app.source_calls import source_feed
from app.studies import StudyEvaluator

logger = logging.getLogger(__name__)

DEFAULT_REFRESH_SECONDS = 900.0
DEFAULT_PACE_SECONDS = 0.15
_COMPASS_ASSET_CLASSES = {"crypto", "solana_token", "tokenized_stock", "tokenized_commodity"}
_REFRESH_LOCK = threading.Lock()


@dataclass(frozen=True)
class RefreshReport:
    """Summary of one completed scheduled refresh cycle."""

    refreshed_series: int
    refreshed_studies: int
    errors: list[str]
    started_at: str
    finished_at: str
    skipped: bool = False


def refresh_interval_seconds() -> float:
    """Return configured refresh interval in seconds (0 disables scheduled refresh)."""
    raw = os.getenv("LATTICE_REFRESH_SECONDS", "").strip()
    if not raw:
        return DEFAULT_REFRESH_SECONDS
    try:
        value = float(raw)
    except ValueError:
        logger.warning(
            "Invalid LATTICE_REFRESH_SECONDS=%r; falling back to %.0fs",
            raw,
            DEFAULT_REFRESH_SECONDS,
        )
        return DEFAULT_REFRESH_SECONDS
    return max(0.0, value)


def should_enable_refresh(provider: DataProvider) -> bool:
    """Return True only in live mode with a positive configured refresh interval."""
    if provider.fixture_mode or provider.snapshot_at is not None:
        return False
    return refresh_interval_seconds() > 0.0


def _clear_upstream_caches(provider: DataProvider) -> None:
    for adapter in provider.adapters:
        if isinstance(adapter, (CoinGeckoAdapter, FredAdapter)):
            adapter.client.clear_cache()


def refresh_demo_cache(
    provider: DataProvider,
    evaluator: StudyEvaluator,
    *,
    pace_seconds: float = DEFAULT_PACE_SECONDS,
) -> RefreshReport:
    """Refresh live demo series and studies in the background, logging into /sources/calls."""
    started = datetime.now(UTC)
    if provider.fixture_mode or provider.snapshot_at is not None:
        iso = started.isoformat()
        return RefreshReport(0, 0, [], iso, iso, skipped=True)

    if not _REFRESH_LOCK.acquire(blocking=False):
        iso = started.isoformat()
        return RefreshReport(0, 0, [], iso, iso, skipped=True)

    refreshed_series = 0
    refreshed_studies = 0
    errors: list[str] = []
    try:
        _clear_upstream_caches(provider)
        as_of = provider.as_of().astimezone(UTC)
        end_of_day = as_of.replace(hour=23, minute=59, second=59, microsecond=0)

        # 1. Core demo series: xStocks hourly (NVDAx, TSLAx, AAPLx, SPYx), BTC/SOL hourly, US10Y_real, reserves
        core_targets = [
            ("nvdax", "price", "1h", as_of - timedelta(days=100), as_of, False, "NVDAx hourly"),
            ("tslax", "price", "1h", as_of - timedelta(days=100), as_of, False, "TSLAx hourly"),
            ("aaplx", "price", "1h", as_of - timedelta(days=100), as_of, False, "AAPLx hourly"),
            ("spyx", "price", "1h", as_of - timedelta(days=100), as_of, False, "SPYx hourly"),
            ("btc", "price", "1h", as_of - timedelta(days=30), as_of, False, "BTC hourly"),
            ("sol", "price", "1h", as_of - timedelta(days=30), as_of, False, "SOL hourly"),
            ("us10y_real", "yield", "1d", as_of - timedelta(days=780), as_of, True, "US 10Y real"),
            ("reserves", "level", "1w", as_of - timedelta(days=780), as_of, True, "Fed reserves"),
        ]
        for inst_id, field, freq, start_dt, end_dt, fill_gaps, label in core_targets:
            try:
                with source_feed("workstation", f"Scheduled refresh: {label}"):
                    provider.load_or_fetch_series(
                        inst_id,
                        field=field,  # type: ignore[arg-type]
                        freq=freq,  # type: ignore[arg-type]
                        start=start_dt,
                        end=end_dt,
                        fill_gaps=fill_gaps,
                        force_refresh=True,
                    )
                refreshed_series += 1
            except ApiError as exc:
                errors.append(f"{inst_id}: {exc.code}: {exc.message}")
                logger.warning("Scheduled refresh failed for %s (%s): %s", inst_id, exc.code, exc.message)
            if pace_seconds > 0.0:
                time.sleep(pace_seconds)

        # 2. Compass universe daily prices (rate-limit paced, updates startup/in-memory cache)
        compass_start = (as_of - timedelta(days=30)).replace(hour=0, minute=0, second=0, microsecond=0)
        compass_ids = [
            inst.id
            for inst in provider.instruments()
            if inst.asset_class in _COMPASS_ASSET_CLASSES
        ]
        for inst_id in compass_ids:
            try:
                with source_feed("workstation", "Scheduled refresh: compass universe"):
                    provider.load_or_fetch_series(
                        inst_id,
                        field="price",
                        freq="1d",
                        start=compass_start,
                        end=end_of_day,
                        fill_gaps=True,
                        force_refresh=True,
                    )
                refreshed_series += 1
            except ApiError as exc:
                errors.append(f"{inst_id}: {exc.code}: {exc.message}")
                logger.warning("Scheduled compass refresh failed for %s (%s): %s", inst_id, exc.code, exc.message)
            if pace_seconds > 0.0:
                time.sleep(pace_seconds)

        # 3. Recompute cached demo studies against refreshed upstream data
        evaluator.clear_cache()
        requests = demo_requests(provider)
        compass_req = requests["compass"]
        requests["compassAllWindows"] = {**compass_req, "params": {"driver": "us10y_real"}}
        weekend_req = requests["weekendModel"]
        stress_terms = weekend_req["params"]["terms"] + [
            {
                "id": "stress_weekend",
                "role": "interaction",
                "inputs": ["regime:stressed", "weekend"],
                "label": "Stress × weekend",
            }
        ]
        requests["weekendStressModel"] = {
            **weekend_req,
            "params": {**weekend_req["params"], "terms": stress_terms},
        }
        for name, item in requests.items():
            try:
                with source_feed("workstation", f"Scheduled refresh: {name}"):
                    evaluator.run(
                        provider,
                        study_id=item["studyId"],
                        raw_params=item["params"],
                        raw_range=item["range"],
                    )
                refreshed_studies += 1
            except ApiError as exc:
                errors.append(f"{name}: {exc.code}: {exc.message}")
                logger.warning("Scheduled study refresh %s failed (%s): %s", name, exc.code, exc.message)

        finished = datetime.now(UTC)
        logger.info(
            "Scheduled refresh completed in %.2fs (%d series, %d studies, %d errors)",
            (finished - started).total_seconds(),
            refreshed_series,
            refreshed_studies,
            len(errors),
        )
        return RefreshReport(
            refreshed_series=refreshed_series,
            refreshed_studies=refreshed_studies,
            errors=errors,
            started_at=started.isoformat(),
            finished_at=finished.isoformat(),
        )
    finally:
        _REFRESH_LOCK.release()


async def run_refresh_loop(
    provider: DataProvider,
    evaluator: StudyEvaluator,
    *,
    interval_seconds: float,
    pace_seconds: float = DEFAULT_PACE_SECONDS,
) -> None:
    """Periodically refresh live demo series and studies until cancelled."""
    if interval_seconds <= 0.0 or not should_enable_refresh(provider):
        return
    try:
        while True:
            await asyncio.sleep(interval_seconds)
            try:
                await STUDY_EXECUTOR.run(lambda: refresh_demo_cache(provider, evaluator, pace_seconds=pace_seconds),
                                         enforce_timeout=False)
            except StudyQueueFullError:
                logger.info("Skipped scheduled refresh while the study queue is full")
            except Exception:
                logger.exception("Unexpected error during scheduled demo refresh")
    except asyncio.CancelledError:
        return
