"""Public, read-only Solana Actions for saved study and hypothesis results."""
from contextlib import closing
import hashlib
from html import escape
import json
import os
from pathlib import Path
import re
import sqlite3
from typing import Literal
from urllib.parse import quote, urlsplit

from fastapi import APIRouter, FastAPI, Request
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response
from lattice_contracts.models import HypothesisResult, ModelPayload, Provenance, Stat, StudyResult
from lattice_quant.hypothesis_runner import HypothesisEvidenceResult

from app.provider import ApiError


router = APIRouter()
API_ROOT = Path(__file__).resolve().parents[1]
RESULT_DB = API_ROOT.parents[1] / "data" / "shared-results.sqlite3"
DEFAULT_WEB_ORIGIN = "https://latticelab.vercel.app"
ACTION_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Accept-Action-Version, X-Accept-Blockchain-Ids",
    "Access-Control-Expose-Headers": "X-Action-Version, X-Blockchain-Ids",
    "X-Action-Version": "2.4",
    "X-Blockchain-Ids": "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
}


def mounted_app() -> FastAPI:
    """Bind both SQLite stores to the deployment volume before API startup."""
    from app import ledger
    from app.main import app

    global RESULT_DB
    directory = Path(os.environ["LATTICE_DATA_DIR"])
    RESULT_DB = directory / "shared-results.sqlite3"
    ledger.LEDGER_DB = directory / "research-ledger.sqlite3"
    return app


def is_action_path(path: str) -> bool:
    return path == "/actions.json" or path.startswith("/actions/")


def actions_router(app: FastAPI) -> APIRouter:
    # Handle public Blink preflights before the application's private origin policy.
    @app.middleware("http")
    async def action_preflight(request: Request, call_next):
        if request.method == "OPTIONS" and is_action_path(request.url.path):
            return Response(status_code=204, headers=ACTION_HEADERS)
        return await call_next(request)

    return router


def _save(result_id: str, body: str) -> None:
    RESULT_DB.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(RESULT_DB)) as conn, conn:
        conn.execute("CREATE TABLE IF NOT EXISTS results (id TEXT PRIMARY KEY, body TEXT NOT NULL)")
        conn.execute("INSERT OR REPLACE INTO results VALUES (?, ?)", (result_id, body))


def _load(result_id: str) -> str | None:
    if not RESULT_DB.is_file():
        return None
    with closing(sqlite3.connect(RESULT_DB)) as conn:
        # A concurrently created database may not yet contain its schema.
        if not conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='results'").fetchone():
            return None
        row = conn.execute("SELECT body FROM results WHERE id = ?", (result_id,)).fetchone()
    return row[0] if row else None


def save_result(result: HypothesisResult) -> None:
    _save(result.id, result.model_dump_json(by_alias=True))


def load_result(result_id: str) -> HypothesisResult | None:
    body = _load(result_id) if not result_id.startswith("study_") else None
    return HypothesisEvidenceResult.model_validate_json(body) if body is not None else None


def _load_study(result_id: str) -> StudyResult | None:
    body = _load(result_id) if result_id.startswith("study_") else None
    return StudyResult.model_validate_json(body) if body is not None else None


def blink_url(request: Request, result_id: str, *, kind: Literal["hypothesis", "study"] = "hypothesis") -> str:
    target = request.url_for("result_action", kind=kind, result_id=result_id)
    return f"https://dial.to/?action={quote(f'solana-action:{target}', safe='')}"


def _web_origin() -> str:
    origin = os.getenv("LATTICE_WEB_ORIGIN", DEFAULT_WEB_ORIGIN).strip().rstrip("/")
    parsed = urlsplit(origin)
    if parsed.scheme in {"http", "https"} and parsed.hostname and not (
        parsed.username or parsed.password or parsed.path or parsed.query or parsed.fragment
    ):
        return origin
    return DEFAULT_WEB_ORIGIN


def _study_result_url(result_id: str) -> str:
    return f"{_web_origin()}/study-results/{quote(result_id, safe='')}"


def _summary(verdict: str | None, key: Stat | None, sources: list[Provenance]) -> str:
    evidence = f"{key.name}: {key.value:.4g}." if key is not None else "No computed headline number."
    prefix = "Sample data. " if any(p.sample for p in sources) else ""
    verdict_label = (verdict or "unavailable").replace("_", " ")
    return f"{prefix}Verdict: {verdict_label}. {evidence} Data by CoinGecko API · FRED"


def _hypothesis_summary(result: HypothesisResult) -> str:
    key = next((test.stats[0] for test in result.tests if test.stats), None)
    snapshot = next((test.params.get("snapshotAt") for test in result.tests if test.params.get("snapshotAt")), None)
    prefix = f"Snapshot captured {snapshot}. " if snapshot else ""
    return prefix + _summary(result.overall, key, [p for test in result.tests for p in test.provenance])


def _study_label(result: StudyResult) -> str:
    label = result.params.get("label") or getattr(result.payload, "title", None)
    label = label or getattr(result.payload, "question", None)
    return str(label or result.study_id.replace("_", " ").capitalize())


def _study_summary(result: StudyResult) -> str:
    if isinstance(result.payload, ModelPayload):
        headline = Stat(name="R²", value=result.payload.fit.r2)
    else:
        headline = result.stats[0] if result.stats else None
    snapshot = result.params.get("snapshotAt")
    prefix = f"Snapshot captured {snapshot}. " if snapshot else ""
    return prefix + _summary(result.verdict, headline, result.provenance)


def _missing() -> JSONResponse:
    return JSONResponse({"message": "Lattice result not found"}, status_code=404)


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


@router.post("/studies/share", status_code=201)
def share_study(result: StudyResult, request: Request):
    from app.ledger import preserve_shared_preview

    try:
        body = json.dumps(result.model_dump(mode="json", by_alias=True), sort_keys=True, allow_nan=False)
    except ValueError as exc:
        raise ApiError(400, "invalid_params", "Study results to share must have finite numbers") from exc
    result_id = "study_" + hashlib.sha256(body.encode()).hexdigest()[:32]
    key = result.params.get("reproducibilityKey")
    if isinstance(key, str) and re.fullmatch(r"[0-9a-f]{64}", key):
        preserve_shared_preview(key)
    _save(result_id, body)
    return {"id": result_id, "blinkUrl": blink_url(request, result_id, kind="study")}


@router.get("/studies/shared/{result_id}", name="saved_study_json")
def get_saved_study(result_id: str):
    result = _load_study(result_id)
    return result.model_dump(mode="json", by_alias=True) if result is not None else _missing()


@router.get("/actions/{kind}/{result_id}", name="result_action")
def action_metadata(kind: Literal["hypothesis", "study"], result_id: str, request: Request):
    result = _load_study(result_id) if kind == "study" else load_result(result_id)
    if result is None:
        return _missing()
    if isinstance(result, StudyResult):
        title, summary = _study_label(result), _study_summary(result)
    else:
        title, summary = result.spec.claim, _hypothesis_summary(result)
    href = (_study_result_url(result_id) if kind == "study"
            else request.url_for("result_action", kind=kind, result_id=result_id).path)
    return JSONResponse({
        "type": "action", "title": title, "description": summary,
        "icon": str(request.url_for("action_icon")), "label": "Open in Lattice",
        "links": {"actions": [{"type": "external-link", "label": "Open in Lattice", "href": href}]},
    }, headers=ACTION_HEADERS)


@router.post("/actions/{kind}/{result_id}")
def open_action(kind: Literal["hypothesis", "study"], result_id: str, request: Request):
    result = _load_study(result_id) if kind == "study" else load_result(result_id)
    if result is None:
        return _missing()
    href = (_study_result_url(result_id) if kind == "study"
            else str(request.url_for("shared_lattice_result", result_id=result_id)))
    return JSONResponse({
        "type": "external-link", "externalLink": href,
    }, headers=ACTION_HEADERS)


def _result_page(title: str, summary: str, start: str, end: str, content: str) -> HTMLResponse:
    return HTMLResponse(
        f'<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">'
        f"<title>Lattice · Shared result</title><main><h1>{escape(title)}</h1>"
        f"<p>{escape(summary)}</p><p>{escape(start)} to {escape(end)}</p>{content}</main></html>",
        headers={"Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'"},
    )


@router.get("/study-results/{result_id}", response_class=HTMLResponse, name="shared_study_result")
def shared_study_result(result_id: str, request: Request):
    result = _load_study(result_id)
    if result is None:
        return _missing()
    stats = []
    for stat in result.stats:
        interval = f" (CI {stat.ci[0]:.4g} to {stat.ci[1]:.4g})" if stat.ci else ""
        stats.append(f"<li>{escape(stat.name)} {stat.value:.4g}{interval}</li>")
    href = escape(request.url_for("saved_study_json", result_id=result_id).path)
    links = f'<a href="{href}">View full study and provenance</a>'
    key = result.params.get("reproducibilityKey")
    if isinstance(key, str) and re.fullmatch(r"[0-9a-f]{64}", key):
        links += f' <a href="{escape(_web_origin())}/rerun?key={key}">Re-run in Lattice</a>'
    return _result_page(_study_label(result), _study_summary(result), result.range.from_, result.range.to,
                        f"<ul>{''.join(stats)}</ul>{links}")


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
    return _result_page(result.spec.claim, _hypothesis_summary(result), result.spec.sample.from_,
                        result.spec.sample.to, f"<ul>{tests}</ul>")
