"""FastAPI server (owned by the data and API agent).

Supports fixture mode (LATTICE_FIXTURES=1) backed by recorded API responses in
services/data/fixtures/ (and contracts/fixtures/ for routes not yet migrated),
and live mode (LATTICE_FIXTURES=0) backed by live source adapters.
"""
from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.provider import ApiError, get_provider, is_fixture_mode
from app.studies import catalogue_definitions, get_study_evaluator

FIX = Path(__file__).resolve().parents[3] / "contracts" / "fixtures"

app = FastAPI(title="Lattice API", version="0.1.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=os.getenv("CORS_ORIGINS", "http://localhost:3000").split(","),
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(ApiError)
def handle_api_error(_: Request, exc: ApiError) -> JSONResponse:
    return JSONResponse(
        status_code=exc.status_code,
        content={"error": {"code": exc.code, "message": exc.message}},
    )


def fixture(name: str):
    path = FIX / f"{name}.json"
    if not path.exists():
        raise ApiError(404, "no_fixture", name)
    return json.loads(path.read_text(encoding="utf-8"))


def _evaluate_study_item(body: dict[str, Any]) -> dict[str, Any]:
    if not isinstance(body, dict):
        raise ApiError(400, "invalid_params", "Request body must be a JSON object")
    study_id = str(body.get("studyId", "")).strip()
    if not study_id:
        raise ApiError(400, "invalid_params", "Field 'studyId' is required")

    evaluator = get_study_evaluator()
    if study_id in evaluator.registered_ids():
        result = evaluator.run(
            get_provider(),
            study_id=study_id,
            raw_params=body.get("params"),
            raw_range=body.get("range"),
        )
        return result.model_dump(by_alias=True, mode="json")

    if is_fixture_mode() and (FIX / f"study_{study_id}.json").is_file():
        return fixture(f"study_{study_id}")

    raise ApiError(404, "unknown_study", f"Unknown study id: {study_id}")


@app.get("/health")
def health():
    return {"ok": True, "version": app.version, "fixtures": is_fixture_mode()}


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
    items = get_provider().get_series(
        ids_raw=ids,
        field_raw=field,
        freq_raw=freq,
        from_raw=from_raw,
        to_raw=to_raw,
    )
    return [item.model_dump(by_alias=True, mode="json") for item in items]


@app.get("/studies")
def studies():
    return [d.model_dump(by_alias=True, mode="json") for d in catalogue_definitions()]


@app.post("/studies/run")
def run_study(body: dict[str, Any]):
    return _evaluate_study_item(body)


@app.post("/studies/run-batch")
def run_batch(body: dict[str, Any]):
    raw_items = body.get("items", [])
    if not isinstance(raw_items, list):
        raise ApiError(400, "invalid_params", "Field 'items' must be a list")
    return [_evaluate_study_item(item) for item in raw_items]


@app.post("/hypothesis/parse")
def parse(body: dict[str, Any]):
    return fixture("hypothesis_spec")


@app.post("/hypothesis/run")
def run_hypothesis(body: dict[str, Any]):
    return fixture("hypothesis_result")


@app.get("/sources")
def sources():
    return fixture("sources")


__all__ = ["HTTPException", "app"]
