"""FastAPI server (owned by the data and API agent).

Starts in fixture mode (LATTICE_FIXTURES=1): every route answers from contracts/fixtures,
so the frontend can be built before real adapters and models exist. Replace each route's
fixture branch with the real implementation as tasks complete; keep the response shape.
"""
from __future__ import annotations

import json
import os
from pathlib import Path

from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware

FIX = Path(__file__).resolve().parents[3] / "contracts" / "fixtures"
FIXTURES = os.getenv("LATTICE_FIXTURES", "1") == "1"

app = FastAPI(title="Lattice API", version="0.1.0")
app.add_middleware(CORSMiddleware, allow_origins=os.getenv("CORS_ORIGINS", "http://localhost:3000").split(","),
                   allow_methods=["*"], allow_headers=["*"])


def fixture(name: str):
    path = FIX / f"{name}.json"
    if not path.exists():
        raise HTTPException(404, detail={"code": "no_fixture", "message": name})
    return json.loads(path.read_text())


@app.get("/health")
def health():
    return {"ok": True, "version": app.version, "fixtures": FIXTURES}


@app.get("/instruments")
def instruments():
    return fixture("instruments")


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
