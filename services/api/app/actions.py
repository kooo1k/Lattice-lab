"""Public, read-only Solana Actions for saved hypothesis results."""
from contextlib import closing
from html import escape
from pathlib import Path
import sqlite3
from urllib.parse import quote

from fastapi import APIRouter, FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from lattice_contracts.models import HypothesisResult


router = APIRouter()
API_ROOT = Path(__file__).resolve().parents[1]
RESULT_DB = API_ROOT.parents[1] / "data" / "shared-results.sqlite3"
ACTION_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Accept-Action-Version, X-Accept-Blockchain-Ids",
    "Access-Control-Expose-Headers": "X-Action-Version, X-Blockchain-Ids",
    "X-Action-Version": "2.4",
    "X-Blockchain-Ids": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
}


def actions_router(app: FastAPI) -> APIRouter:
    # Handle public Blink preflights before the application's private origin policy.
    @app.middleware("http")
    async def action_preflight(request: Request, call_next):
        path = request.url.path
        if request.method == "OPTIONS" and (path == "/actions.json" or path.startswith("/actions/hypothesis/")):
            return Response(status_code=204, headers=ACTION_HEADERS)
        return await call_next(request)

    return router


def save_result(result: HypothesisResult) -> None:
    RESULT_DB.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(RESULT_DB)) as conn, conn:
        conn.execute("CREATE TABLE IF NOT EXISTS results (id TEXT PRIMARY KEY, body TEXT NOT NULL)")
        conn.execute("INSERT OR REPLACE INTO results VALUES (?, ?)",
                     (result.id, result.model_dump_json(by_alias=True)))


def load_result(result_id: str) -> HypothesisResult | None:
    if not RESULT_DB.is_file():
        return None
    with closing(sqlite3.connect(RESULT_DB)) as conn:
        # A concurrently created database may not yet contain its schema.
        if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='results'").fetchone():
            return None
        row = conn.execute("SELECT body FROM results WHERE id = ?", (result_id,)).fetchone()
    return HypothesisResult.model_validate_json(row[0]) if row else None


def blink_url(request: Request, result_id: str) -> str:
    target = request.url_for("hypothesis_action", result_id=result_id)
    return f"https://dial.to/?action={quote(f'solana-action:{target}', safe='')}"


def _summary(result: HypothesisResult) -> str:
    key = next((test.stats[0] for test in result.tests if test.stats), None)
    evidence = f"{key.name}: {key.value:.4g}." if key is not None else "No computed test statistic."
    sample = any(p.sample for test in result.tests for p in test.provenance)
    sources = {p.source for test in result.tests for p in test.provenance}
    attribution = " Data by CoinGecko API." if "coingecko" in sources else ""
    prefix = "Sample data. " if sample else ""
    return f"{prefix}Verdict: {result.overall.replace('_', ' ')}. {evidence}{attribution}"


def _missing() -> JSONResponse:
    return JSONResponse({"message": "Lattice result not found"}, status_code=404, headers=ACTION_HEADERS)


@router.get("/actions.json")
def actions_config():
    return FileResponse(API_ROOT / "actions.json", media_type="application/json", headers=ACTION_HEADERS)


@router.get("/actions/icon.svg", name="action_icon")
def action_icon():
    return Response(
        '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">'
        '<rect width="128" height="128" rx="20" fill="#12161c"/>'
        '<path d="M29 85V39h12v34h51v12z" fill="#5aa9ff"/></svg>',
        media_type="image/svg+xml", headers=ACTION_HEADERS,
    )


@router.get("/actions/hypothesis/{result_id}", name="hypothesis_action")
def action_metadata(result_id: str, request: Request):
    result = load_result(result_id)
    if result is None:
        return _missing()
    href = request.url_for("hypothesis_action", result_id=result.id).path
    return JSONResponse({
        "type": "action", "title": result.spec.claim, "description": _summary(result),
        "icon": str(request.url_for("action_icon")), "label": "Open in Lattice",
        "links": {"actions": [{"type": "external-link", "label": "Open in Lattice", "href": href}]},
    }, headers=ACTION_HEADERS)


@router.post("/actions/hypothesis/{result_id}")
def open_action(result_id: str, request: Request):
    result = load_result(result_id)
    if result is None:
        return _missing()
    return JSONResponse({
        "type": "external-link", "externalLink": str(request.url_for("shared_lattice_result", result_id=result.id)),
    }, headers=ACTION_HEADERS)


@router.get("/results/{result_id}", response_class=HTMLResponse, name="shared_lattice_result")
def shared_lattice_result(result_id: str):
    result = load_result(result_id)
    if result is None:
        return _missing()
    tests = "".join(
        f"<li>{escape(str(test.params.get('label', test.study_id)))}: "
        f"{escape(str(test.verdict or 'unavailable').replace('_', ' '))}"
        + (f" · {escape(test.stats[0].name)} {test.stats[0].value:.4g}" if test.stats else "")
        + "</li>" for test in result.tests
    )
    return HTMLResponse(
        f'<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
        f"<title>Lattice · Shared result</title><main><h1>{escape(result.spec.claim)}</h1>"
        f"<p>{escape(_summary(result))}</p><p>{escape(result.spec.sample.from_)} to "
        f"{escape(result.spec.sample.to)}</p><ul>{tests}</ul></main></html>",
        headers={"Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'"},
    )
