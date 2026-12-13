"""Bounded off-thread study executor with backpressure and per-request timeout.

Keeps CPU-heavy statistical studies off the asyncio event loop and isolated from
Starlette's default threadpool so lightweight routes like GET /health remain
responsive even when many slow study requests stack up concurrently.
"""
from __future__ import annotations

import asyncio
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context
import os
import threading
from typing import TypeVar

T = TypeVar("T")

DEFAULT_STUDY_WORKERS = 4
DEFAULT_STUDY_MAX_QUEUE = 20
DEFAULT_STUDY_TIMEOUT_SECONDS = 45.0


class StudyQueueFullError(Exception):
    """Raised when active + queued study requests exceed bounded capacity (HTTP 503)."""

    def __init__(self, retry_after: int = 5) -> None:
        super().__init__("Study worker queue is full; please retry shortly.")
        self.retry_after = max(1, int(retry_after))


class StudyTimeoutError(Exception):
    """Raised when a study execution exceeds the per-request time limit (HTTP 504)."""

    def __init__(self, timeout_seconds: float, retry_after: int = 10) -> None:
        super().__init__(f"Study execution exceeded the {timeout_seconds:g}s time limit.")
        self.timeout_seconds = timeout_seconds
        self.retry_after = max(1, int(retry_after))


def study_workers_count() -> int:
    raw = os.getenv("LATTICE_STUDY_WORKERS", "").strip()
    if raw:
        try:
            return max(1, min(int(raw), 16))
        except ValueError:
            pass
    return DEFAULT_STUDY_WORKERS


def study_max_queue() -> int:
    raw = os.getenv("LATTICE_STUDY_MAX_QUEUE", "").strip()
    if raw:
        try:
            return max(0, min(int(raw), 200))
        except ValueError:
            pass
    return DEFAULT_STUDY_MAX_QUEUE


def study_timeout_seconds() -> float:
    raw = os.getenv("LATTICE_STUDY_TIMEOUT_SECONDS", "").strip()
    if raw:
        try:
            val = float(raw)
            if val > 0.0:
                return val
        except ValueError:
            pass
    return DEFAULT_STUDY_TIMEOUT_SECONDS


class BoundedStudyExecutor:
    """Thread-pool executor with a strict cap on active + queued study jobs."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._executor: ThreadPoolExecutor | None = None
        self._executor_workers: int = 0
        self._in_flight: int = 0

    def _get_pool(self, workers: int) -> ThreadPoolExecutor:
        with self._lock:
            if self._executor is None or self._executor_workers != workers:
                if self._executor is not None:
                    self._executor.shutdown(wait=False, cancel_futures=False)
                self._executor = ThreadPoolExecutor(
                    max_workers=workers,
                    thread_name_prefix="lattice-study",
                )
                self._executor_workers = workers
            return self._executor

    def shutdown(self) -> None:
        with self._lock:
            if self._executor is not None:
                self._executor.shutdown(wait=False, cancel_futures=True)
                self._executor = None
                self._executor_workers = 0

    async def run(self, fn: Callable[[], T]) -> T:
        workers = study_workers_count()
        capacity = workers + study_max_queue()
        timeout = study_timeout_seconds()

        with self._lock:
            if self._in_flight >= capacity:
                raise StudyQueueFullError(retry_after=5)
            self._in_flight += 1

        pool = self._get_pool(workers)
        ctx = copy_context()
        loop = asyncio.get_running_loop()
        try:
            fut = loop.run_in_executor(pool, ctx.run, fn)
            return await asyncio.wait_for(fut, timeout=timeout)
        except TimeoutError as exc:
            raise StudyTimeoutError(timeout_seconds=timeout, retry_after=10) from exc
        finally:
            with self._lock:
                self._in_flight = max(0, self._in_flight - 1)


STUDY_EXECUTOR = BoundedStudyExecutor()
