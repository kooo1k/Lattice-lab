"""FastAPI server (owned by the data and API agent).

Supports fixture mode (LATTICE_FIXTURES=1) backed by recorded API responses in
services/data/fixtures/ (and contracts/fixtures/ for routes not yet migrated),
and live mode (LATTICE_FIXTURES=0) backed by live source adapters.
"""
from __future__ import annotations

import json
import os
from pathlib import Path

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.provider import ApiError, get_provider, is_fixture_mode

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
    return fixture("studies")


@app.post("/studies/run")
def run_study(body: dict):
    return fixture(f"study_{body.get('studyId', '')}")


@app.post("/studies/run-batch")
def run_batch(body: dict):
    return [fixture(f"study_{item.get('studyId', '')}") for item in body.get("items", [])]


@app.post("/hypothesis/parse")
def parse(body: dict):
    return fixture("hypothesis_spec")


@app.post("/hypothesis/run")
def run_hypothesis(body: dict):
    return fixture("hypothesis_result")


@app.get("/sources")
def sources():
    return fixture("sources")


__all__ = ["HTTPException", "app"]
