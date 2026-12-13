"""Persist research runs and correct primary p-values within each workspace."""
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
from typing import Any

import pandas as pd
from fastapi import APIRouter, Query
from lattice_contracts.models import Stat, StudyResult
from lattice_quant.registry import ModelContext
from lattice_quant.signal_backtest import apply_deflation
from lattice_quant.verdicts import adjust_fdr
from pydantic import BaseModel, Field

from app.provider import ApiError, PROJECT_ROOT

router = APIRouter()
LEDGER_DB = PROJECT_ROOT / "data" / "research-ledger.sqlite3"
DEFAULT_WORKSPACE = "default"
MAX_HYPOTHESIS_CHARS = 500
_CONTROL_CHARS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")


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


def workspace_id(value: object = None) -> str:
    if value is None:
        return DEFAULT_WORKSPACE
    if isinstance(value, str) and re.fullmatch(r"[\w.-]{1,100}", value, flags=re.ASCII):
        return value
    raise ApiError(400, "invalid_workspace", "Use a workspace ID with 1–100 letters, numbers, dots, dashes or underscores")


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


def _connect() -> sqlite3.Connection:
    LEDGER_DB.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(LEDGER_DB, timeout=15)
    conn.row_factory = sqlite3.Row
    conn.executescript("""
        CREATE TABLE IF NOT EXISTS runs (
            id INTEGER PRIMARY KEY, workspace TEXT NOT NULL, study TEXT NOT NULL,
            parameters TEXT NOT NULL, variant TEXT NOT NULL, trial TEXT NOT NULL,
            data_hash TEXT NOT NULL, version TEXT NOT NULL, timestamp TEXT NOT NULL,
            primary_stat TEXT, p REAL, q REAL, verdict TEXT, hypothesis TEXT
        );
        CREATE INDEX IF NOT EXISTS runs_workspace ON runs (workspace, id);
        CREATE INDEX IF NOT EXISTS runs_trial ON runs (workspace, trial, id);
        CREATE TABLE IF NOT EXISTS reproducible_results (key TEXT PRIMARY KEY, body TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS run_results (run_id INTEGER PRIMARY KEY, key TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS run_replays (run_id INTEGER PRIMARY KEY, count INTEGER NOT NULL);
    """)
    cols = {row["name"] for row in conn.execute("PRAGMA table_info(runs)").fetchall()}
    if "hypothesis" not in cols:
        conn.execute("ALTER TABLE runs ADD COLUMN hypothesis TEXT")
    return conn


def _primary(result: StudyResult) -> Stat | None:
    return next((stat for stat in result.stats
                 if stat.name != "Intercept" and stat.p is not None and isfinite(stat.p) and 0 <= stat.p <= 1), None)


def _family(conn: sqlite3.Connection, workspace: str) -> dict[str, float]:
    rows = conn.execute("""
        SELECT trial, p FROM runs WHERE id IN (
            SELECT MAX(id) FROM runs WHERE workspace=? GROUP BY trial
        ) AND p IS NOT NULL ORDER BY id
    """, (workspace,)).fetchall()
    corrected = adjust_fdr([row["p"] for row in rows])
    return {row["trial"]: float(q) for row, q in zip(rows, corrected, strict=True)}


def record_results(
    workspace: str,
    runs: list[tuple[StudyResult, dict | None]],
    *,
    hypothesis: str | None = None,
) -> None:
    """Record every completed request, then annotate copies with the current family."""
    if not runs:
        return
    version = code_version()
    trials = []
    with closing(_connect()) as conn, conn:
        conn.execute("BEGIN IMMEDIATE")
        for result, raw_params in runs:
            params = request_params(raw_params)
            data_hash = result.params.get("dataHash") or digest(result.payload.model_dump(mode="json", by_alias=True))
            variant = variant_key(result.study_id, params, result.range.from_, result.range.to,
                                  parameter_hash=result.params.get("parameterHash"))
            trial = digest([variant, data_hash, version])
            if result.study_id == "signal_backtest":
                apply_deflation(result, _count_variants(conn, workspace, result.study_id, including=variant))
            primary = _primary(result)
            written = conn.execute("""
                INSERT INTO runs (workspace,study,parameters,variant,trial,data_hash,version,timestamp,primary_stat,p,q,verdict,hypothesis)
                VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
            """, (workspace, result.study_id, canonical(params), variant, trial, data_hash, version,
                  datetime.now(UTC).isoformat(), primary.name if primary else None, primary.p if primary else None,
                  primary.q if primary else None, result.verdict, hypothesis))
            trials.append((written.lastrowid, trial))
            result.params.update(dataHash=data_hash, codeVersion=version, workspaceId=workspace)
        family = _family(conn, workspace)
        for (result, _), (run_id, trial) in zip(runs, trials, strict=True):
            params = result.params
            params["workspaceTestCount"] = float(len(family))
            params["workspaceQ"] = family.get(trial, "unavailable")
            variants = result.payload.data["variantCount"] if result.study_id == "signal_backtest" else None
            # Workspace inference is an effective calculation parameter. Keep earlier results immutable.
            key = digest([trial, workspace, params["workspaceTestCount"], params["workspaceQ"], variants])
            params["reproducibilityKey"] = key
            conn.execute("INSERT OR IGNORE INTO reproducible_results VALUES (?, ?)",
                         (key, result.model_dump_json(by_alias=True)))
            conn.execute("INSERT INTO run_results VALUES (?, ?)", (run_id, key))


def count_variants(workspace: str, study_id: str, *, including: str | None = None) -> int:
    with closing(_connect()) as conn:
        return _count_variants(conn, workspace, study_id, including=including)


def _count_variants(conn: sqlite3.Connection, workspace: str, study_id: str, *, including: str | None) -> int:
    variants = {row[0] for row in conn.execute("SELECT DISTINCT variant FROM runs WHERE workspace=? AND study=?",
                                               (workspace, study_id))}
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
        rows = conn.execute("""SELECT runs.*, run_results.key AS result_key, COALESCE(run_replays.count, 0) AS rerun_count
                            FROM runs
                            LEFT JOIN run_results ON run_results.run_id = runs.id
                            LEFT JOIN run_replays ON run_replays.run_id = runs.id
                            WHERE workspace=? AND (? IS NULL OR id < ?) ORDER BY id DESC LIMIT ?""",
                            (workspace, before, before, limit)).fetchall()
    return {"workspaceId": workspace, "testCount": len(family), "runs": [
        {"id": row["id"], "studyId": row["study"], "params": json.loads(row["parameters"]),
         "dataHash": row["data_hash"], "codeVersion": row["version"], "timestamp": row["timestamp"],
         "statistic": row["primary_stat"], "p": row["p"], "q": row["q"], "verdict": row["verdict"],
         "workspaceQ": family.get(row["trial"]), "reproducibilityKey": row["result_key"],
         "rerunCount": row["rerun_count"], "hypothesis": row["hypothesis"]} for row in rows]}


class RerunRequest(BaseModel):
    reproducibilityKey: str = Field(pattern=r"^[0-9a-f]{64}$")


@router.post("/studies/rerun")
def rerun(body: RerunRequest):
    with closing(_connect()) as conn, conn:
        row = conn.execute("SELECT body FROM reproducible_results WHERE key = ?", (body.reproducibilityKey,)).fetchone()
        if row is None:
            raise ApiError(404, "unknown_reproducibility_key", "No saved run matches that reproducibility key")
        conn.execute("""INSERT INTO run_replays (run_id, count)
                        SELECT run_id, 1 FROM run_results WHERE key = ? ORDER BY run_id LIMIT 1
                        ON CONFLICT(run_id) DO UPDATE SET count = count + 1""", (body.reproducibilityKey,))
    return json.loads(row["body"])
