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
from math import isfinite
import os
import threading
from typing import TypeVar

T = TypeVar("T")

DEFAULT_STUDY_WORKERS = 2
DEFAULT_STUDY_MAX_QUEUE = 6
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
            if isfinite(val) and val > 0.0:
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
            pool, self._executor = self._executor, None
            self._executor_workers = 0
        if pool is not None:
            pool.shutdown(wait=False, cancel_futures=True)

    async def run(self, fn: Callable[[], T], *, enforce_timeout: bool = True) -> T:
        workers = study_workers_count()
        capacity = workers + study_max_queue()
        timeout = study_timeout_seconds()

        with self._lock:
            if self._in_flight >= capacity:
                raise StudyQueueFullError(retry_after=5)
            self._in_flight += 1

        ctx = copy_context()
        abandoned = threading.Event()

        def work() -> T:
            if abandoned.is_set():
                raise StudyTimeoutError(timeout_seconds=timeout)
            return ctx.run(fn)

        def release() -> None:
            with self._lock:
                self._in_flight -= 1

        try:
            job = self._get_pool(workers).submit(work)
        except BaseException:
            release()
            raise
        # A timed-out running thread still occupies a slot. A timed-out queued job
        # occupies its slot until dequeued, then skips execution without doing work.
        job.add_done_callback(lambda _: release())
        wrapped = asyncio.wrap_future(job)
        wrapped.add_done_callback(lambda future: None if future.cancelled() else future.exception())
        try:
            done, _ = await asyncio.wait({wrapped}, timeout=timeout if enforce_timeout else None)
            if not done:
                abandoned.set()
                raise StudyTimeoutError(timeout_seconds=timeout)
            return wrapped.result()
        except asyncio.CancelledError:
            abandoned.set()
            raise


STUDY_EXECUTOR = BoundedStudyExecutor()
