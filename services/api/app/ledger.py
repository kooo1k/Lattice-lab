"""Persist research runs and correct primary p-values within each workspace."""
from collections import OrderedDict
from contextlib import closing
from datetime import UTC, datetime
from functools import lru_cache
import hashlib
from html import escape as html_escape
import json
from math import isfinite
from pathlib import Path
import re
import sqlite3
from threading import Lock
from typing import Any

import pandas as pd
from fastapi import APIRouter, Query
from lattice_contracts.models import HypothesisSpec, LensPayload, Stat, StudyResult
from lattice_quant.registry import ModelContext
from lattice_quant.signal_backtest import apply_deflation
from lattice_quant.verdicts import adjust_fdr
from pydantic import BaseModel, Field

from app.executor import STUDY_EXECUTOR
from app.provider import ApiError, PROJECT_ROOT

router = APIRouter()
LEDGER_DB = PROJECT_ROOT / "data" / "research-ledger.sqlite3"
DEFAULT_WORKSPACE = "unassigned"
MAX_HYPOTHESIS_CHARS = 500
_CONTROL_CHARS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_PREVIEWS: OrderedDict[str, tuple[str, str]] = OrderedDict()
_PREVIEW_LOCK = Lock()
_MAX_PREVIEWS = 256


def sanitize_hypothesis(value: object = None) -> str | None:
    """Validate and HTML-escape an optional plain-text hypothesis note (max 500 chars)."""
    if value is None:
        return None
    if not isinstance(value, str):
        raise ApiError(400, "invalid_params", "Field 'hypothesis' must be a plain-text string")
    cleaned = _CONTROL_CHARS.sub("", value).replace("\r\n", "\n").replace("\r", "\n").strip()
    if not cleaned:
        return None
    if len(cleaned) > MAX_HYPOTHESIS_CHARS:
        raise ApiError(
            400,
            "invalid_params",
            f"Field 'hypothesis' must be at most {MAX_HYPOTHESIS_CHARS} characters",
        )
    return html_escape(cleaned, quote=True)


class InvalidWorkspace(ValueError):
    """A workspace ID was supplied in an unsupported format."""


def workspace_id(value: object = None) -> str:
    if value is None:
        return DEFAULT_WORKSPACE
    if isinstance(value, str) and (
        re.fullmatch(r"[\w-]{1,100}", value, flags=re.ASCII)
        or re.fullmatch(r"[a-z0-9_-]{1,40}\.[0-9a-f-]{36}", value)
    ):
        return value
    raise InvalidWorkspace("Use a legacy workspace ID or a workspace followed by a 36-character visitor ID.")


def canonical(value: Any) -> str:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, default=str, allow_nan=False)


def digest(value: Any) -> str:
    return hashlib.sha256(canonical(value).encode()).hexdigest()


@lru_cache(maxsize=1)
def code_version() -> str:
    code = hashlib.sha256()
    for folder in ("services/quant/lattice_quant", "services/api/app", "services/data/lattice_data",
                   "contracts/python/lattice_contracts"):
        for path in sorted((PROJECT_ROOT / folder).rglob("*.py")):
            name = Path(path).relative_to(PROJECT_ROOT).as_posix()
            code.update(name.encode() + b"\0" + path.read_bytes().replace(b"\r\n", b"\n") + b"\0")
    return code.hexdigest()


def input_hash(ctx: ModelContext) -> str:
    columns = {}
    for name, series in ctx.inputs.items():
        rows = pd.util.hash_pandas_object(series, index=True).to_numpy(dtype="<u8")
        columns[name] = hashlib.sha256(rows.tobytes()).hexdigest()
    snapshots = {key: ctx.params[key] for key in ("pool", "holdings", "executionCost") if key in ctx.params}
    return digest([columns, snapshots])


def request_params(params: dict | None) -> dict:
    normalized = dict(params or {})
    if isinstance(normalized.get("terms"), str):
        try:
            normalized["terms"] = json.loads(normalized["terms"])
        except ValueError:
            pass
    return normalized


def variant_key(study_id: str, params: dict, start: str, end: str, *, parameter_hash=None) -> str:
    return digest([study_id, parameter_hash or digest(request_params(params)), start, end])


def research_question(study_id: str, params: dict) -> str:
    terms = params.get("terms")
    driver = params.get("x") or params.get("driver")
    outcome = params.get("y") or params.get("asset")
    if isinstance(terms, list):
        drivers = {term if isinstance(term, str) else term.get("source", term.get("id"))
                   for term in terms if isinstance(term, str) or isinstance(term, dict)
                   and term.get("role", "regressor") == "regressor"}
        driver = ",".join(sorted(str(item).casefold() for item in drivers if item)) or driver
    if study_id.startswith("weekend_"):
        asset = params.get("asset") or params.get("x") or params.get("y") or "nvdax"
        outcome, driver = f"{asset}_monday_gap", f"{asset}_weekend_move"
    if driver is None and isinstance(params.get("cause"), dict):
        driver = params["cause"].get("instrumentId")
    if outcome is None and isinstance(params.get("effect"), dict):
        outcome = params["effect"].get("instrumentId")
    return canonical([str(outcome or "").strip().casefold(), str(driver or "").strip().casefold(), study_id])


def record_requested(value: object) -> bool:
    if not isinstance(value, bool):
        raise ApiError(400, "invalid_params", "Field 'record' must be a boolean")
    return value


def archive_preview(result: StudyResult, raw_params: dict | None) -> None:
    """Enable reproduction while browsing without inserting a test or touching workspace inference."""
    if result.refusal is not None:
        return
    version = code_version()
    data_hash = result.params.get("dataHash") or digest(result.payload.model_dump(mode="json", by_alias=True))
    variant = variant_key(result.study_id, raw_params, result.range.from_, result.range.to,
                          parameter_hash=result.params.get("parameterHash"))
    key = digest(["preview", variant, data_hash, version, result.params.get("snapshotAt")])
    result.params.update(dataHash=data_hash, codeVersion=version, reproducibilityKey=key)
    with _PREVIEW_LOCK:
        if key not in _PREVIEWS:
            _PREVIEWS[key] = result.model_dump_json(by_alias=True), canonical(request_params(raw_params))
            if len(_PREVIEWS) > _MAX_PREVIEWS:
                _PREVIEWS.popitem(last=False)
        _PREVIEWS.move_to_end(key)


def preview_body(key: str) -> str | None:
    with _PREVIEW_LOCK:
        preview = _PREVIEWS.get(key)
    return preview[0] if preview is not None else None


def preserve_shared_preview(key: str) -> None:
    """Keep the request behind a shared preview across restarts without adding a ledger test."""
    with _PREVIEW_LOCK:
        preview = _PREVIEWS.get(key)
    if preview is None:
        return
    body, parameters = preview
    with closing(_connect()) as conn, conn:
        conn.execute("INSERT OR IGNORE INTO reproducible_results VALUES (?, ?)", (key, body))
        conn.execute("INSERT OR IGNORE INTO shared_preview_specs VALUES (?, ?)", (key, parameters))


def _connect() -> sqlite3.Connection:
    LEDGER_DB.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(LEDGER_DB, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS runs (
            id INTEGER PRIMARY KEY, workspace TEXT NOT NULL, study TEXT NOT NULL,
            parameters TEXT NOT NULL, variant TEXT NOT NULL, trial TEXT NOT NULL,
            data_hash TEXT NOT NULL, version TEXT NOT NULL, timestamp TEXT NOT NULL,
            primary_stat TEXT, p REAL, q REAL, verdict TEXT, hypothesis TEXT, latest_hypothesis TEXT, question TEXT
        );
        CREATE INDEX IF NOT EXISTS runs_workspace ON runs (workspace, id);
        CREATE INDEX IF NOT EXISTS runs_trial ON runs (workspace, trial, id);
        CREATE INDEX IF NOT EXISTS runs_identity ON runs (workspace, variant, data_hash, id);
        CREATE TABLE IF NOT EXISTS reproducible_results (key TEXT PRIMARY KEY, body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS shared_preview_specs (key TEXT PRIMARY KEY, parameters TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS run_results (run_id INTEGER PRIMARY KEY, key TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS run_replays (run_id INTEGER PRIMARY KEY, count INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS replay_keys (key TEXT PRIMARY KEY, run_id INTEGER NOT NULL);
    """)
    cols = {row["name"] for row in conn.execute("PRAGMA table_info(runs)")}
    if not {"hypothesis", "latest_hypothesis", "question"} <= cols:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            cols = {row["name"] for row in conn.execute("PRAGMA table_info(runs)")}
            if "hypothesis" not in cols:
                conn.execute("ALTER TABLE runs ADD COLUMN hypothesis TEXT")
            if "latest_hypothesis" not in cols:
                conn.execute("ALTER TABLE runs ADD COLUMN latest_hypothesis TEXT")
            if "question" not in cols:
                conn.execute("ALTER TABLE runs ADD COLUMN question TEXT")
    return conn


def _primary(result: StudyResult) -> Stat | None:
    return next((stat for stat in result.stats
                 if stat.name != "Intercept" and stat.p is not None and isfinite(stat.p) and 0 <= stat.p <= 1), None)


def _family(conn: sqlite3.Connection, workspace: str) -> dict[tuple[str, str], float]:
    if workspace == DEFAULT_WORKSPACE:
        return {}
    rows = conn.execute("""
        SELECT variant, data_hash, p FROM runs WHERE id IN (
            SELECT MAX(id) FROM runs WHERE workspace=? GROUP BY variant, data_hash
        ) AND p IS NOT NULL ORDER BY id
    """, (workspace,)).fetchall()
    corrected = adjust_fdr([row["p"] for row in rows])
    return {(row["variant"], row["data_hash"]): float(q) for row, q in zip(rows, corrected, strict=True)}


def _count_replay(conn: sqlite3.Connection, run_id: int) -> None:
    conn.execute("""INSERT INTO run_replays (run_id, count) VALUES (?, 1)
                    ON CONFLICT(run_id) DO UPDATE SET count = count + 1""", (run_id,))


def record_results(
    workspace: str,
    runs: list[tuple[StudyResult, dict | None]],
    *,
    hypothesis: str | None = None,
) -> None:
    """Record each distinct test and count subsequent executions as re-runs."""
    for result, _ in runs:
        if result.refusal is not None:
            result.params["workspaceId"] = workspace
    runs = [(result, params) for result, params in runs if result.refusal is None]
    if not runs:
        return
    version = code_version()
    trials = []
    with closing(_connect()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        for result, raw_params in runs:
            params = request_params(raw_params)
            question = research_question(result.study_id, {**result.params, **params})
            data_hash = result.params.get("dataHash") or digest(result.payload.model_dump(mode="json", by_alias=True))
            variant = variant_key(result.study_id, params, result.range.from_, result.range.to,
                                  parameter_hash=result.params.get("parameterHash"))
            trial = digest([variant, data_hash, version])
            if result.study_id == "signal_backtest":
                apply_deflation(result, _count_variants(conn, workspace, result.study_id, including=variant,
                                                       question=question))
            primary = _primary(result)
            stats = (primary.name if primary else None, primary.p if primary else None,
                     primary.q if primary else None, result.verdict)
            existing = conn.execute("""SELECT id FROM runs WHERE workspace=? AND variant=? AND data_hash=?
                                       ORDER BY id DESC LIMIT 1""", (workspace, variant, data_hash)).fetchone()
            if existing is None:
                written = conn.execute("""
                    INSERT INTO runs (workspace,study,parameters,variant,trial,data_hash,version,timestamp,
                                      primary_stat,p,q,verdict,hypothesis,question)
                    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                """, (workspace, result.study_id, canonical(params), variant, trial, data_hash, version,
                      datetime.now(UTC).isoformat(), *stats, hypothesis, question))
                run_id = written.lastrowid
            else:
                run_id = existing["id"]
                _count_replay(conn, run_id)
                conn.execute("""UPDATE runs SET trial=?, version=?, primary_stat=?, p=?, q=?, verdict=?,
                                    latest_hypothesis=COALESCE(?, latest_hypothesis), question=? WHERE id=?""",
                             (trial, version, *stats, hypothesis, question, run_id))
            trials.append((run_id, trial, (variant, data_hash)))
            result.params.update(dataHash=data_hash, codeVersion=version, workspaceId=workspace, question=question)
        family = _family(conn, workspace)
        for (result, _), (run_id, trial, identity) in zip(runs, trials, strict=True):
            params = result.params
            params["workspaceTestCount"] = float(len(family))
            params["workspaceQ"] = family.get(identity, "unavailable")
            variants = result.payload.data["variantCount"] if result.study_id == "signal_backtest" else None
            # Workspace inference is an effective calculation parameter. Keep earlier results immutable.
            key = digest([trial, workspace, params["workspaceTestCount"], params["workspaceQ"], variants])
            params["reproducibilityKey"] = key
            conn.execute("INSERT OR IGNORE INTO reproducible_results VALUES (?, ?)",
                         (key, result.model_dump_json(by_alias=True)))
            conn.execute("INSERT OR IGNORE INTO replay_keys SELECT key, run_id FROM run_results WHERE run_id=?", (run_id,))
            conn.execute("INSERT OR IGNORE INTO replay_keys VALUES (?, ?)", (key, run_id))
            conn.execute("""INSERT INTO run_results VALUES (?, ?)
                            ON CONFLICT(run_id) DO UPDATE SET key=excluded.key""", (run_id, key))


def count_variants(workspace: str, study_id: str, *, including: str | None = None) -> int:
    with closing(_connect()) as conn:
        return _count_variants(conn, workspace, study_id, including=including)


def _count_variants(conn: sqlite3.Connection, workspace: str, study_id: str, *, including: str | None,
                    question: str | None = None) -> int:
    if workspace == DEFAULT_WORKSPACE:
        return int(including is not None)
    rows = conn.execute("SELECT DISTINCT variant, question, parameters FROM runs WHERE workspace=? AND study=?",
                        (workspace, study_id))
    variants = {row["variant"] for row in rows if question is None or question == (
        row["question"] or research_question(study_id, json.loads(row["parameters"])))}
    if including:
        variants.add(including)
    return len(variants)


@router.get("/ledger")
def list_runs(workspaceId: str | None = None, limit: int = Query(100, ge=1, le=1000),
              before: int | None = Query(None, ge=1)):
    workspace = workspace_id(workspaceId)
    with closing(_connect()) as conn, conn:
        conn.execute("BEGIN")
        family = _family(conn, workspace)
        rows = conn.execute("""WITH tests AS (
                                SELECT MAX(runs.id) AS id, MIN(runs.id) AS original_id,
                                       COUNT(*) - 1 + SUM(COALESCE(run_replays.count, 0)) AS rerun_count
                                FROM runs LEFT JOIN run_replays ON run_replays.run_id = runs.id
                                WHERE workspace=? GROUP BY variant, data_hash
                            )
                            SELECT runs.*, run_results.key AS result_key, tests.rerun_count,
                                   json_extract(reproducible_results.body, '$.range') AS sample_range,
                                   original.hypothesis AS original_hypothesis FROM tests
                            JOIN runs ON runs.id = tests.id
                            JOIN runs AS original ON original.id = tests.original_id
                            LEFT JOIN run_results ON run_results.run_id = tests.id
                            LEFT JOIN reproducible_results ON reproducible_results.key = run_results.key
                            WHERE (? IS NULL OR tests.id < ?) ORDER BY tests.id DESC LIMIT ?""",
                            (workspace, before, before, limit)).fetchall()
    return {"workspaceId": workspace, "testCount": len(family), "distinctTestCount": len(family),
            "correctionTestCount": len(family),
            "survivorCount": sum(q < .05 for q in family.values()), "runs": [
        {"id": row["id"], "studyId": row["study"], "params": json.loads(row["parameters"]),
         "question": row["question"] or research_question(row["study"], json.loads(row["parameters"])),
         "dataHash": row["data_hash"], "codeVersion": row["version"], "timestamp": row["timestamp"],
         "statistic": row["primary_stat"], "p": row["p"], "q": row["q"], "verdict": row["verdict"],
         "workspaceQ": family.get((row["variant"], row["data_hash"])), "reproducibilityKey": row["result_key"],
         "range": json.loads(row["sample_range"]) if row["sample_range"] else None,
         "rerunCount": row["rerun_count"], "originalHypothesis": row["original_hypothesis"],
         "hypothesis": row["latest_hypothesis"] or row["hypothesis"] or row["original_hypothesis"]} for row in rows]}


class RerunRequest(BaseModel):
    reproducibilityKey: str = Field(pattern=r"^[0-9a-f]{64}$")
    workspaceId: Any = None


def _archived_run(key: str) -> tuple[StudyResult, dict[str, Any], int | None]:
    with _PREVIEW_LOCK:
        preview = _PREVIEWS.get(key)
    if preview is not None:
        return StudyResult.model_validate_json(preview[0]), json.loads(preview[1]), None
    with closing(_connect()) as conn:
        row = conn.execute("""SELECT a.body, r.id, COALESCE(r.parameters, s.parameters) AS parameters
                              FROM reproducible_results AS a
                              LEFT JOIN shared_preview_specs AS s ON s.key = a.key
                              LEFT JOIN runs AS r ON r.id = COALESCE(
                                  (SELECT run_id FROM replay_keys WHERE key = a.key),
                                  (SELECT run_id FROM run_results WHERE key = a.key LIMIT 1)
                              ) WHERE a.key = ?""", (key,)).fetchone()
    if row is None:
        raise ApiError(404, "unknown_reproducibility_key", "No saved run matches that reproducibility key")
    if row["parameters"] is None:
        raise ApiError(409, "missing_rerun_spec", "This saved result has no stored request to re-run")
    return StudyResult.model_validate_json(row["body"]), json.loads(row["parameters"]), row["id"]


def _output_matches(saved: dict[str, Any], computed: dict[str, Any]) -> list[dict[str, Any]]:
    checks: list[dict[str, Any]] = []
    missing = object()

    def compare(path: str, before: Any, after: Any) -> None:
        checks.append({"output": path, "matches": before == after})

    for name in ("studyId", "range", "verdict", "refusal", "method", "provenance"):
        compare(name, saved.get(name), computed.get(name))
    for name in dict.fromkeys(stat["name"] for result in (saved, computed) for stat in result["stats"]):
        archived_stats = [stat for stat in saved["stats"] if stat["name"] == name]
        recomputed_stats = [stat for stat in computed["stats"] if stat["name"] == name]
        compare(f"stats.{name}", archived_stats, recomputed_stats)
    old_payload, new_payload = saved["payload"], computed["payload"]
    for name in dict.fromkeys([*old_payload, *new_payload]):
        before, after = old_payload.get(name, missing), new_payload.get(name, missing)
        if name == "data" and isinstance(before, dict) and isinstance(after, dict):
            for field in dict.fromkeys([*before, *after]):
                compare(f"payload.data.{field}", before.get(field, missing), after.get(field, missing))
        else:
            compare(f"payload.{name}", before, after)
    return checks


def _rerun(key: str) -> dict[str, Any]:
    from app.hypotheses import evaluate_hypothesis
    from app.main import _evaluate_study_item
    from app.studies import StudyEvaluator

    saved, params, run_id = _archived_run(key)
    if saved.study_id == "portfolio_stress" and saved.params.get("dataMode") == "live":
        raise ApiError(409, "unavailable_rerun_data", "Live wallet balances cannot be re-run from the snapshot")
    if {"cause", "effect", "sample"} <= params.keys():
        battery = evaluate_hypothesis(HypothesisSpec.model_validate(params))
        computed = next((test for test in battery.tests if test.study_id == saved.study_id), None)
        if computed is None:
            raise ApiError(409, "unavailable_rerun_study", "The current hypothesis battery no longer includes that test")
    else:
        # A fresh evaluator has neither a warm snapshot result nor an inner study-cache entry.
        computed = _evaluate_study_item({"studyId": saved.study_id, "params": params,
                                         "range": saved.range.model_dump(by_alias=True)}, evaluator=StudyEvaluator())
    if run_id is not None and saved.study_id == "signal_backtest" and isinstance(saved.payload, LensPayload):
        variants = saved.payload.data.get("variantCount")
        if isinstance(variants, int) and computed.refusal is None:
            apply_deflation(computed, variants)

    current_hash = computed.params.get("dataHash") or digest(computed.payload.model_dump(mode="json", by_alias=True))
    current_version = code_version()
    computed.params.update(dataHash=current_hash, codeVersion=current_version, reproducibilityKey=key)
    # The archived correction context belongs to the original workspace, not the current family.
    for field in ("workspaceId", "workspaceQ", "workspaceTestCount", "question"):
        if field in saved.params:
            computed.params[field] = saved.params[field]
    result = computed.model_dump(mode="json", by_alias=True)
    result["rerunComparison"] = {
        "dataHashMatches": current_hash == saved.params.get("dataHash"),
        "codeVersionMatches": current_version == saved.params.get("codeVersion"),
        "savedDataHash": saved.params.get("dataHash"), "recomputedDataHash": current_hash,
        "savedCodeVersion": saved.params.get("codeVersion"), "recomputedCodeVersion": current_version,
        "outputs": _output_matches(saved.model_dump(mode="json", by_alias=True), result),
    }
    if run_id is not None:
        with closing(_connect()) as conn, conn:
            _count_replay(conn, run_id)
    return result


@router.post("/studies/rerun")
async def rerun(body: RerunRequest):
    workspace_id(body.workspaceId)
    return await STUDY_EXECUTOR.run(lambda: _rerun(body.reproducibilityKey))
