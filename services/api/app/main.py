"""FastAPI server (owned by the data and API agent).

Supports fixture mode (LATTICE_FIXTURES=1) backed by recorded API responses in
services/data/fixtures/ (and contracts/fixtures/ for routes not yet migrated),
and live mode (LATTICE_FIXTURES=0) backed by live source adapters.
"""
from __future__ import annotations

import asyncio
from contextlib import asynccontextmanager, suppress
import json
import logging
import os
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse
from lattice_contracts.models import StudyResult
from lattice_quant.registry import identify_result
from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from app.provider import ApiError, get_provider, is_fixture_mode, is_snapshot_mode
from app.auth import router as auth_router
from app.demo import demo_requests, warm_demo
from app.executor import STUDY_EXECUTOR, StudyQueueFullError, StudyTimeoutError, study_timeout_seconds
from app.hypotheses import router as hypotheses_router
from app.ledger import (
    InvalidWorkspace,
    archive_preview, record_requested, record_results, router as ledger_router, sanitize_hypothesis, workspace_id,
)
from app.refresh import refresh_interval_seconds, run_refresh_loop, should_enable_refresh
from app.reproduce_python import generate_reproduction_script
from app.security import (
    RATE_LIMITER,
    client_ip,
    error_response,
    max_body_bytes,
    new_request_id,
    parse_allowed_origins,
    rate_limit_enabled,
    rate_limit_rule_for,
    redact_sensitive,
)
from app.source_calls import source_feed
from app.source_catalogue import catalogue_rows
from app.studies import StudyEvaluator, catalogue_definitions, get_study_evaluator

FIX = Path(__file__).resolve().parents[3] / "contracts" / "fixtures"
_SNAPSHOT_PENDING: dict[tuple[asyncio.AbstractEventLoop, str], asyncio.Task[StudyResult]] = {}


@asynccontextmanager
async def lifespan(server: FastAPI):
    server.state.demo_ready = asyncio.Event()
    server.state.fixture_cache = is_fixture_mode()

    async def prepare_demo() -> None:
        try:
            provider = await run_in_threadpool(get_provider)
            live_keys = all(os.getenv(key) for key in ("COINGECKO_API_KEY", "FRED_API_KEY"))
            evaluator = get_study_evaluator()
            if provider.fixture_mode or provider.snapshot_at or live_keys:
                await STUDY_EXECUTOR.run(lambda: warm_demo(provider, evaluator), enforce_timeout=False)
        except Exception as exc:
            logging.getLogger(__name__).warning("Demo warmup unavailable: %s", redact_sensitive(str(exc)))
            return
        finally:
            server.state.demo_ready.set()
        if should_enable_refresh(provider) and live_keys:
            await run_refresh_loop(provider, evaluator, interval_seconds=refresh_interval_seconds())

    background = asyncio.create_task(prepare_demo())
    try:
        yield
    finally:
        background.cancel()
        with suppress(asyncio.CancelledError):
            await background
        server.state.demo_ready.set()
        server.state.fixture_cache = False
        STUDY_EXECUTOR.shutdown()


class LatticeAPI(FastAPI):
    def build_middleware_stack(self) -> ASGIApp:
        from app.actions import ACTION_HEADERS, is_action_path

        core = super().build_middleware_stack()
        # Wrap ServerErrorMiddleware as well as the rate limiter and route handlers.
        cors = CORSMiddleware(
            core, allow_origins=parse_allowed_origins(), allow_methods=["GET", "POST", "OPTIONS"],
            allow_headers=["Content-Type", "Authorization", "X-Request-Id",
                           "X-Accept-Action-Version", "X-Accept-Blockchain-Ids"],
            expose_headers=["X-Lattice-Data-Mode", "X-Lattice-Snapshot-At", "X-Request-Id", "Retry-After"],
        )

        async def with_cors(scope: Scope, receive: Receive, send: Send) -> None:
            if scope["type"] != "http" or not is_action_path(scope["path"]):
                await cors(scope, receive, send)
                return

            async def send_action(message: Message) -> None:
                if message["type"] == "http.response.start":
                    headers = MutableHeaders(scope=message)
                    for name, value in ACTION_HEADERS.items():
                        headers.setdefault(name, value)
                await send(message)

            await core(scope, receive, send_action)

        return with_cors


app = LatticeAPI(title="Lattice API", version="0.1.0", lifespan=lifespan)
app.include_router(__import__("app.actions", fromlist=["actions_router"]).actions_router(app))
app.include_router(auth_router)
app.include_router(hypotheses_router)
app.include_router(ledger_router)


@app.exception_handler(ApiError)
def handle_api_error(request: Request, exc: ApiError) -> JSONResponse:
    req_id = new_request_id(request)
    return error_response(exc.status_code, exc.code, exc.message, request_id=req_id)


@app.exception_handler(InvalidWorkspace)
def handle_invalid_workspace(request: Request, exc: InvalidWorkspace) -> JSONResponse:
    return JSONResponse({"refusal": {"reason": str(exc), "code": "invalid_workspace"}})


@app.exception_handler(StudyQueueFullError)
def handle_study_queue_full(request: Request, exc: StudyQueueFullError) -> JSONResponse:
    req_id = new_request_id(request)
    return error_response(
        503,
        "study_queue_full",
        str(exc),
        request_id=req_id,
        headers={"Retry-After": str(exc.retry_after)},
    )


@app.exception_handler(StudyTimeoutError)
def handle_study_timeout(request: Request, exc: StudyTimeoutError) -> JSONResponse:
    req_id = new_request_id(request)
    return error_response(
        504,
        "study_timeout",
        str(exc),
        request_id=req_id,
        headers={"Retry-After": str(exc.retry_after)},
    )


@app.exception_handler(Exception)
def handle_unexpected_error(request: Request, exc: Exception) -> JSONResponse:
    req_id = new_request_id(request)
    logging.getLogger(__name__).error(
        "Unhandled API error request_id=%s path=%s type=%s detail=%s",
        req_id,
        request.url.path,
        type(exc).__name__,
        redact_sensitive(str(exc)),
    )
    return error_response(
        500,
        "internal_error",
        "An unexpected error occurred.",
        request_id=req_id,
    )


@app.middleware("http")
async def security_and_snapshot_middleware(request: Request, call_next):
    req_id = new_request_id(request)
    request.state.request_id = req_id

    # 1. Request body size limit on all POST routes
    if request.method == "POST":
        limit = max_body_bytes()
        content_len = (request.headers.get("content-length") or "").strip()
        if content_len:
            try:
                if int(content_len) > limit:
                    return error_response(
                        413,
                        "payload_too_large",
                        f"Request body exceeds maximum allowed size of {limit} bytes.",
                        request_id=req_id,
                    )
            except ValueError:
                return error_response(
                    400,
                    "invalid_request",
                    "Invalid Content-Length header.",
                    request_id=req_id,
                )
        body_chunks: list[bytes] = []
        total_bytes = 0
        async for chunk in request.stream():
            total_bytes += len(chunk)
            if total_bytes > limit:
                return error_response(
                    413,
                    "payload_too_large",
                    f"Request body exceeds maximum allowed size of {limit} bytes.",
                    request_id=req_id,
                )
            body_chunks.append(chunk)
        request._body = b"".join(body_chunks)

    # 2. In-memory per-IP rate limiting on protected POST routes
    if rate_limit_enabled():
        rule = rate_limit_rule_for(request.method, request.url.path)
        if rule is not None:
            bucket, cap, window = rule
            retry_after = RATE_LIMITER.check(bucket, client_ip(request), limit=cap, window_seconds=window)
            if retry_after is not None:
                return error_response(
                    429,
                    "rate_limited",
                    "Too many requests. Please retry later.",
                    request_id=req_id,
                    headers={"Retry-After": str(retry_after)},
                )

    # 3. Snapshot mode headers (when enabled)
    tags: dict[str, str] | None = None
    if is_snapshot_mode():
        try:
            tags = await run_in_threadpool(lambda: get_provider().snapshot_tags())
        except ApiError as exc:
            return handle_api_error(request, exc)
    request.state.snapshot_tags = tags

    response = await call_next(request)
    response.headers["X-Request-Id"] = req_id
    if tags and "X-Lattice-Data-Mode" not in response.headers:
        response.headers["X-Lattice-Data-Mode"] = tags["dataMode"]
        response.headers["X-Lattice-Snapshot-At"] = tags["snapshotAt"]
    return response


def fixture(name: str):
    path = FIX / f"{name}.json"
    if not path.exists():
        raise ApiError(404, "no_fixture", name)
    return json.loads(path.read_text(encoding="utf-8"))


def _evaluate_study_item(body: dict[str, Any], *, evaluator: StudyEvaluator | None = None) -> StudyResult:
    if not isinstance(body, dict):
        raise ApiError(400, "invalid_params", "Request body must be a JSON object")
    study_id = str(body.get("studyId", "")).strip()
    if not study_id:
        raise ApiError(400, "invalid_params", "Field 'studyId' is required")

    if evaluator is None:
        evaluator = get_study_evaluator()
    if study_id in evaluator.registered_ids():
        provider = get_provider()
        with source_feed("workstation", study_id):
            result = evaluator.run(
                provider,
                study_id=study_id,
                raw_params=body.get("params"),
                raw_range=body.get("range"),
                use_fixture_cache=getattr(app.state, "fixture_cache", False),
            )
        if result.params.get("dataMode") != "live":
            result.params.update(provider.snapshot_tags())
        return result

    if is_fixture_mode() and (FIX / f"study_{study_id}.json").is_file():
        return identify_result(StudyResult.model_validate(fixture(f"study_{study_id}")))

    raise ApiError(404, "unknown_study", f"Unknown study id: {study_id}")


@app.get("/health")
async def health(request: Request):
    status = {"ok": True, "version": app.version, "fixtures": is_fixture_mode()}
    if request.state.snapshot_tags:
        status.update(request.state.snapshot_tags)
    return status


@app.get("/instruments")
def instruments():
    items = get_provider().instruments()
    return [inst.model_dump(by_alias=True, mode="json") for inst in items]


@app.get("/series")
def series(
    ids: str = Query(default=""),
    field: str = Query(default="price"),
    freq: str = Query(default="1d"),
    from_raw: str | None = Query(default=None, alias="from"),
    to_raw: str | None = Query(default=None, alias="to"),
):
    with source_feed("workstation", "Chart series"):
        items = get_provider().get_series(
            ids_raw=ids, field_raw=field, freq_raw=freq, from_raw=from_raw, to_raw=to_raw,
        )
    return [item.model_dump(by_alias=True, mode="json") for item in items]


@app.get("/studies")
def studies():
    defs = catalogue_definitions(fixture_mode=is_fixture_mode(), fixtures_dir=FIX)
    return [d.model_dump(by_alias=True, mode="json") for d in defs]


@app.get("/demo/studies")
def default_demo_studies():
    return demo_requests(get_provider())


@app.post("/studies/run")
async def run_study(body: dict[str, Any], response: Response):
    workspace = workspace_id(body.get("workspaceId"))
    hypothesis = sanitize_hypothesis(body.get("hypothesis"))
    if not record_requested(body.get("record", False)):
        result = await _browse_study(body)
        archive_preview(result, body.get("params"))
        if result.params.get("dataMode") == "live":
            response.headers["X-Lattice-Data-Mode"] = "live"
        return result.model_dump(by_alias=True, mode="json")

    def _compute() -> dict[str, Any]:
        result = _evaluate_study_item(body)
        record_results(workspace, [(result, body.get("params"))], hypothesis=hypothesis)
        return result.model_dump(by_alias=True, mode="json")

    payload = await STUDY_EXECUTOR.run(_compute)
    if payload["params"].get("dataMode") == "live":
        response.headers["X-Lattice-Data-Mode"] = "live"
    return payload


async def _browse_study(body: dict[str, Any]) -> StudyResult:
    if not (is_snapshot_mode() or getattr(app.state, "fixture_cache", False)):
        return await STUDY_EXECUTOR.run(lambda: _evaluate_study_item(body))
    timeout = study_timeout_seconds()
    try:
        async with asyncio.timeout(timeout):
            return await _browse_snapshot(body)
    except TimeoutError as exc:
        raise StudyTimeoutError(timeout) from exc


async def _browse_snapshot(body: dict[str, Any]) -> StudyResult:
    provider = await run_in_threadpool(get_provider)
    evaluator = get_study_evaluator()
    key, _ = evaluator.snapshot_request(provider, str(body.get("studyId", "")).strip(),
                                        body.get("params"), body.get("range"),
                                        use_fixture_cache=getattr(app.state, "fixture_cache", False))
    if key is None:
        return await STUDY_EXECUTOR.run(lambda: _evaluate_study_item(body))
    cached = evaluator.cached_snapshot(key)
    ready = getattr(app.state, "demo_ready", None)
    while cached is None and ready is not None and not ready.is_set():
        # Each default can serve as soon as its own warm-up finishes.
        await asyncio.sleep(.05)
        cached = evaluator.cached_snapshot(key)
    if cached is not None:
        cached.params.update(provider.snapshot_tags())
        return cached
    identity = (asyncio.get_running_loop(), key)

    async def evaluate() -> StudyResult:
        try:
            return await STUDY_EXECUTOR.run(lambda: _evaluate_study_item(body))
        finally:
            _SNAPSHOT_PENDING.pop(identity, None)

    task = _SNAPSHOT_PENDING.get(identity)
    if task is None:
        task = _SNAPSHOT_PENDING[identity] = asyncio.create_task(evaluate())
        task.add_done_callback(lambda completed: None if completed.cancelled() else completed.exception())
    return (await asyncio.shield(task)).model_copy(deep=True)


@app.post("/studies/run-batch")
async def run_batch(body: dict[str, Any], response: Response):
    raw_items = body.get("items", [])
    if not isinstance(raw_items, list):
        raise ApiError(400, "invalid_params", "Field 'items' must be a list")
    workspace = workspace_id(body.get("workspaceId"))
    hypothesis = sanitize_hypothesis(body.get("hypothesis"))
    default_record = record_requested(body.get("record", False))
    if not all(isinstance(item, dict) for item in raw_items):
        raise ApiError(400, "invalid_params", "Request body must be a JSON object")
    workspaces = [workspace_id(item.get("workspaceId", workspace)) for item in raw_items]
    recordings = [record_requested(item.get("record", default_record)) for item in raw_items]
    if (is_snapshot_mode() or getattr(app.state, "fixture_cache", False)) and not any(recordings):
        results = await asyncio.gather(*(_browse_study(item) for item in raw_items))
        for result, item in zip(results, raw_items, strict=True):
            archive_preview(result, item.get("params"))
        if results and all(result.params.get("dataMode") == "live" for result in results):
            response.headers["X-Lattice-Data-Mode"] = "live"
        return [result.model_dump(by_alias=True, mode="json") for result in results]

    def _compute() -> list[dict[str, Any]]:
        runs = []
        groups = {}
        try:
            for item, record, item_workspace in zip(raw_items, recordings, workspaces, strict=True):
                run = (_evaluate_study_item(item), item.get("params"))
                runs.append(run)
                if record:
                    groups.setdefault(item_workspace, []).append(run)
                else:
                    archive_preview(*run)
        finally:
            for item_workspace, group in groups.items():
                record_results(item_workspace, group, hypothesis=hypothesis)
        return [result.model_dump(by_alias=True, mode="json") for result, _ in runs]

    payload = await STUDY_EXECUTOR.run(_compute)
    if payload and all(item["params"].get("dataMode") == "live" for item in payload):
        response.headers["X-Lattice-Data-Mode"] = "live"
    return payload


@app.get("/studies/code/{reproducibility_key}")
def study_reproduction_code(
    reproducibility_key: str,
    format: str = Query(default="json"),
):
    """Return a self-contained Python script reproducing an archived ledger run (QE-31)."""
    payload = generate_reproduction_script(reproducibility_key)
    if format.strip().lower() == "text":
        return PlainTextResponse(
            payload["code"],
            media_type="text/x-python",
            headers={"Content-Disposition": f'inline; filename="{payload["filename"]}"'},
        )
    return payload


@app.get("/portfolio/{wallet}")
def portfolio(wallet: str, response: Response):
    provider = get_provider()
    with source_feed("workstation", "Portfolio holdings"):
        result = provider.get_portfolio(wallet)
    if provider.snapshot_at is not None:
        response.headers["X-Lattice-Data-Mode"] = "live"
    return result.model_dump(by_alias=True, mode="json")


def _parse_optional_nonneg_float(raw: str | None, name: str) -> float | None:
    if raw is None or not raw.strip():
        return None
    try:
        val = float(raw.strip())
    except ValueError as exc:
        raise ApiError(400, "invalid_params", f"Query parameter {name!r} must be numeric") from exc
    if val < 0.0:
        raise ApiError(400, "invalid_params", f"Query parameter {name!r} must be >= 0")
    return val


@app.get("/onchain/screen")
def onchain_screen(
    min_liquidity_usd: str | None = Query(default=None, alias="minLiquidityUsd"),
    min_age_hours: str | None = Query(default=None, alias="minAgeHours"),
    max_top10_pct: str | None = Query(default=None, alias="maxTop10Pct"),
    exclude_honeypots: bool = Query(default=True, alias="excludeHoneypots"),
    quote_token_preset: str | None = Query(default=None, alias="quoteTokenPreset"),
    workspace: str | None = Query(default=None, alias="workspaceId"),
    record: bool = False,
):
    workspace = workspace_id(workspace)
    min_liq = _parse_optional_nonneg_float(min_liquidity_usd, "minLiquidityUsd")
    min_age = _parse_optional_nonneg_float(min_age_hours, "minAgeHours")
    max_t10 = _parse_optional_nonneg_float(max_top10_pct, "maxTop10Pct")
    preset = quote_token_preset.strip() if quote_token_preset and quote_token_preset.strip() else None

    with source_feed("workstation", "On-chain screen"):
        provider = get_provider()
        params = {"minLiquidityUsd": min_liq, "minAgeHours": min_age, "maxTop10Pct": max_t10,
                  "excludeHoneypots": exclude_honeypots, "quoteTokenPreset": preset}
        if provider.snapshot_at:
            result = get_study_evaluator().run(provider, study_id="onchain_screen", raw_params=params, raw_range=None)
        else:
            result = provider.screen_onchain(
                min_liquidity_usd=min_liq if min_liq is not None else (0.0 if preset else 10_000.0),
                min_age_hours=min_age, max_top10_pct=max_t10, exclude_honeypots=exclude_honeypots,
                quote_token_preset=preset,
            )
    result.params.update(provider.snapshot_tags())
    if record:
        record_results(workspace, [(result, params)])
    else:
        archive_preview(result, params)
    return result.model_dump(by_alias=True, mode="json")


@app.get("/derivatives/snapshot")
def derivatives_snapshot(
    top_venues: int | None = Query(default=None, ge=0, le=50, alias="topVenues"),
):
    """Point-in-time perpetual derivatives snapshot (BTC, ETH, SOL) from CoinGecko /derivatives."""
    with source_feed("workstation", "Derivatives snapshot"):
        provider = get_provider()
        payload = provider.get_derivatives_snapshot(top_venues=top_venues)
    tags = provider.snapshot_tags()
    if tags:
        payload.update(tags)
    return payload


@app.get("/weekend/assets")
def weekend_assets():
    """List tokenized stocks with weekend counts, liquidity checks, and eligibility."""
    with source_feed("workstation", "Weekend eligible assets"):
        provider = get_provider()
        payload = provider.get_weekend_assets()
    tags = provider.snapshot_tags()
    if tags:
        payload.update(tags)
    return payload


@app.get("/events")
def events(
    types: str | None = Query(default=None),
    from_raw: str | None = Query(default=None, alias="from"),
    to_raw: str | None = Query(default=None, alias="to"),
):
    """US macro release calendar (CPI, FOMC decisions, nonfarm payrolls) with exact UTC timestamps."""
    with source_feed("workstation", "Macro event calendar"):
        provider = get_provider()
        payload = provider.get_events(types_raw=types, from_raw=from_raw, to_raw=to_raw)
    tags = provider.snapshot_tags()
    if tags:
        payload.update(tags)
    return payload


@app.get("/sources")
def sources():
    provider = get_provider()
    captured = provider.snapshot_at if is_snapshot_mode() else None
    if captured is not None:
        age = max(0, (datetime.now(UTC) - captured).total_seconds())
        recorded = {source for (source, _), count in provider.snapshot_endpoint_counts.items() if count > 0}
        rows = [{
            "source": source, "status": "snapshot" if source in recorded else "not_in_snapshot",
            "capturedAt": captured.isoformat() if source in recorded else None,
            "lastSuccess": captured.isoformat() if source in recorded else None,
            "freshnessSeconds": age if source in recorded else None, "usagePct": None, "feeds": feeds,
        } for source, feeds in (("coingecko", ["Snapshot prices and pool screen"]),
                                 ("fred", ["Snapshot US yields and reserves"]),
                                 ("solana", ["Pool swap fees"]))]
    else:
        rows = fixture("sources")
    calls = [row for row in provider.source_calls.recent(None) if row["source"] == "solana"]
    recent = calls[0] if calls else None
    successes = [call["time"] for row in calls for call in row["calls"] if call["status"] in ("ok", "snapshot")]
    last = max(successes, default=None)
    solana = next((row for row in rows if row["source"] == "solana"), None)
    feeds = [*(solana["feeds"] if solana else []), "Pool swap fees"]
    if captured is not None:
        solana["calls"] = calls
    else:
        rows = [row for row in rows if row["source"] != "solana"]
        rows.append({"source": "solana", "status": ("not_connected" if recent is None else
                     "live" if recent["status"] == "ok" and not provider.fixture_mode else "degraded"),
                     "lastSuccess": last,
                     "freshnessSeconds": max(0, (datetime.now(UTC) - datetime.fromisoformat(last)).total_seconds())
                     if last else None, "usagePct": None, "feeds": feeds, "calls": calls})
    for adapter in provider.adapters:
        if adapter.source not in {"nyfed", "treasury"}:
            continue
        source_health = adapter.health().model_dump(by_alias=True, mode="json", exclude={"captured_at"})
        if captured is not None and adapter.source in recorded:
            source_health.update(status="snapshot", capturedAt=captured.isoformat(),
                                 lastSuccess=captured.isoformat(), freshnessSeconds=age)
        elif source_health["status"] == "live" and (provider.fixture_mode or provider.snapshot_at):
            source_health["status"] = "degraded"
        rows.append(source_health)
    return rows


@app.get("/sources/calls")
def source_calls(screen: str | None = None):
    return get_provider().source_calls.recent(screen)


@app.get("/sources/catalogue")
def source_catalogue():
    provider = get_provider()
    if provider.snapshot_at is not None:
        return {"countBasis": provider.snapshot_count_basis or "archive_responses",
                "snapshotAt": provider.snapshot_at.isoformat(),
                "groups": catalogue_rows(provider.snapshot_endpoint_counts)}
    counts = {(row["source"], row["endpoint"]): row["count"] for row in provider.source_calls.recent(None)}
    return {"countBasis": "recent_calls", "snapshotAt": None, "groups": catalogue_rows(counts)}


__all__ = ["HTTPException", "app"]
