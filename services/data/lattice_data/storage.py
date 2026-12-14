"""DuckDB + Parquet time-series storage with per-value provenance (DA-11, DA-14).

Stores every observation in Parquet files under `data/*.parquet` and indexes
coverage and point-level provenance in DuckDB (`data/*.duckdb`), matching the
repository's .gitignore patterns without requiring a database server.
"""
from __future__ import annotations

import json
import os
import threading
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from pathlib import Path

import duckdb
import pyarrow as pa
from lattice_contracts.models import (
    CleaningStep,
    FieldName,
    Freq,
    Instrument,
    Point,
    Provenance,
    Series,
)

from lattice_data.adapters.base import Adapter
from lattice_data.cleaning import CleaningConfig, clean_series
from lattice_data.coingecko_client import format_iso_utc

DEFAULT_DATA_DIR = Path(__file__).resolve().parents[3] / "data"


def _to_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def _parse_iso_utc(ts: str) -> datetime:
    if ts.endswith("Z"):
        ts = ts[:-1] + "+00:00"
    return datetime.fromisoformat(ts).astimezone(UTC)


@dataclass(frozen=True)
class StoredObservation:
    """Single stored value paired with its full point-level Provenance (DA-14)."""

    instrument_id: str
    field: FieldName
    freq: Freq
    ts: str
    value: float
    provenance: Provenance


@dataclass(frozen=True)
class BackfillReport:
    """Summary returned by SeriesStore.backfill (DA-11)."""

    stored_series: int
    total_points: int
    parquet_files: list[Path]


def default_field_for_instrument(instrument: Instrument) -> FieldName:
    """Choose the canonical primary field when backfilling an instrument."""
    from lattice_data.adapters.public_macro import PUBLIC_MACRO_FIELDS

    if instrument.id in PUBLIC_MACRO_FIELDS:
        return PUBLIC_MACRO_FIELDS[instrument.id]
    if instrument.asset_class == "rate" and instrument.ids.fred in ("DFII10", "DGS10", "DGS2"):
        return "yield"
    if instrument.ids.fred:
        return "level"
    return "price"


class SeriesStore:
    """Thread-safe DuckDB + Parquet storage preserving Provenance on every value."""

    def __init__(
        self,
        data_dir: Path | str | None = None,
        *,
        prefix: str = "",
        db_filename: str | None = None,
    ) -> None:
        env_dir = os.getenv("LATTICE_DATA_DIR")
        base_dir = Path(data_dir) if data_dir is not None else (Path(env_dir) if env_dir else DEFAULT_DATA_DIR)
        self._data_dir = base_dir
        self._data_dir.mkdir(parents=True, exist_ok=True)
        self._prefix = prefix
        default_db = f"{prefix.rstrip('_') or 'lattice'}.duckdb" if prefix else "lattice.duckdb"
        self._db_path = self._data_dir / (db_filename or default_db)
        self._lock = threading.Lock()
        self._init_schema()

    @property
    def data_dir(self) -> Path:
        return self._data_dir

    @property
    def db_path(self) -> Path:
        return self._db_path

    def parquet_path(self, instrument_id: str, field: str, freq: str) -> Path:
        safe_inst = instrument_id.replace("/", "_")
        name = f"{self._prefix}{safe_inst}__{field}__{freq}.parquet"
        return self._data_dir / name

    def put_series(
        self,
        series: Series,
        *,
        requested_start: datetime | None = None,
        requested_end: datetime | None = None,
    ) -> Path:
        """Upsert a Series into DuckDB and export its Parquet file with per-row provenance."""
        pq_path = self.parquet_path(series.instrument_id, series.field, series.freq)
        prov = series.provenance
        cleaning_json = json.dumps([step.model_dump(by_alias=True) for step in prov.cleaning])

        rows = [
            (
                series.instrument_id,
                series.field,
                series.freq,
                _parse_iso_utc(ts_iso),
                ts_iso,
                float(val),
                prov.source,
                prov.endpoint,
                prov.fetched_at,
                prov.as_of,
                cleaning_json,
                bool(prov.sample),
            )
            for ts_iso, val in series.points
        ]

        cov_start: datetime | None = _to_utc(requested_start) if requested_start else None
        cov_end: datetime | None = _to_utc(requested_end) if requested_end else None
        if series.points:
            first_pt = _parse_iso_utc(series.points[0][0])
            last_pt = _parse_iso_utc(series.points[-1][0])
            cov_start = min(cov_start, first_pt) if cov_start is not None else first_pt
            cov_end = max(cov_end, last_pt) if cov_end is not None else last_pt

        now_utc = datetime.now(UTC)

        with self._lock, duckdb.connect(str(self._db_path)) as con:
            if rows:
                arrow_batch = pa.Table.from_pydict(
                    {
                        "instrument_id": [r[0] for r in rows],
                        "field": [r[1] for r in rows],
                        "freq": [r[2] for r in rows],
                        "ts_utc": pa.array([r[3] for r in rows], type=pa.timestamp("us", tz="UTC")),
                        "ts_iso": [r[4] for r in rows],
                        "value": pa.array([r[5] for r in rows], type=pa.float64()),
                        "source": [r[6] for r in rows],
                        "endpoint": [r[7] for r in rows],
                        "fetched_at": [r[8] for r in rows],
                        "as_of": [r[9] for r in rows],
                        "cleaning_json": [r[10] for r in rows],
                        "sample": pa.array([r[11] for r in rows], type=pa.bool_()),
                    }
                )
                con.register("incoming_batch", arrow_batch)
                try:
                    con.execute("INSERT OR REPLACE INTO observations SELECT * FROM incoming_batch")
                finally:
                    con.unregister("incoming_batch")

            if cov_start is not None and cov_end is not None:
                existing_cov = con.execute(
                    """
                    SELECT covered_start, covered_end
                    FROM series_coverage
                    WHERE instrument_id = ? AND field = ? AND freq = ?
                    """,
                    [series.instrument_id, series.field, series.freq],
                ).fetchone()
                if existing_cov is not None:
                    prev_start = _to_utc(existing_cov[0])
                    prev_end = _to_utc(existing_cov[1])
                    cov_start = min(cov_start, prev_start)
                    cov_end = max(cov_end, prev_end)
                con.execute(
                    """
                    INSERT OR REPLACE INTO series_coverage (
                        instrument_id, field, freq, covered_start, covered_end, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    [series.instrument_id, series.field, series.freq, cov_start, cov_end, now_utc],
                )

            tmp_pq = pq_path.with_suffix(".tmp.parquet")
            escaped_tmp = str(tmp_pq).replace("'", "''")
            con.execute(
                f"""
                COPY (
                    SELECT
                        instrument_id, field, freq, ts_utc, ts_iso, value,
                        source, endpoint, fetched_at, as_of, cleaning_json, sample
                    FROM observations
                    WHERE instrument_id = ? AND field = ? AND freq = ?
                    ORDER BY ts_utc ASC
                ) TO '{escaped_tmp}' (FORMAT PARQUET)
                """,
                [series.instrument_id, series.field, series.freq],
            )
            os.replace(tmp_pq, pq_path)

        return pq_path

    def covers_range(
        self,
        instrument_id: str,
        field: str,
        freq: str,
        start: datetime,
        end: datetime,
    ) -> bool:
        """Return True if stored Parquet/DuckDB data covers [start, end]."""
        pq_path = self.parquet_path(instrument_id, field, freq)
        if not pq_path.is_file():
            return False
        start_utc = _to_utc(start)
        end_utc = _to_utc(end)
        with self._lock, duckdb.connect(str(self._db_path)) as con:
            row = con.execute(
                """
                SELECT covered_start, covered_end
                FROM series_coverage
                WHERE instrument_id = ? AND field = ? AND freq = ?
                """,
                [instrument_id, field, freq],
            ).fetchone()
        if row is None:
            return False
        cov_start = _to_utc(row[0])
        cov_end = _to_utc(row[1])
        return cov_start <= start_utc and cov_end >= end_utc

    def load_series(
        self,
        instrument_id: str,
        field: FieldName,
        freq: Freq,
        start: datetime,
        end: datetime,
    ) -> Series | None:
        """Load a Series slice from its Parquet file via DuckDB, preserving Provenance."""
        pq_path = self.parquet_path(instrument_id, field, freq)
        if not pq_path.is_file():
            return None

        start_utc = _to_utc(start)
        end_utc = _to_utc(end)
        escaped_pq = str(pq_path).replace("'", "''")

        with self._lock, duckdb.connect(":memory:") as con:
            rows = con.execute(
                f"""
                SELECT ts_iso, value, source, endpoint, fetched_at, as_of, cleaning_json, sample
                FROM read_parquet('{escaped_pq}')
                WHERE ts_utc >= ? AND ts_utc <= ?
                ORDER BY ts_utc ASC
                """,
                [start_utc, end_utc],
            ).fetchall()

        if not rows:
            return None

        points: list[Point] = [(str(r[0]), float(r[1])) for r in rows]
        last = rows[-1]
        cleaning_raw = json.loads(str(last[6])) if last[6] else []
        cleaning = [CleaningStep.model_validate(item) for item in cleaning_raw]
        prov = Provenance(
            source=last[2],
            endpoint=str(last[3]),
            fetched_at=str(last[4]),
            as_of=str(last[5]) if last[5] else points[-1][0],
            cleaning=cleaning,
            sample=bool(last[7]),
        )
        return Series(
            instrument_id=instrument_id,
            field=field,
            freq=freq,
            points=points,
            provenance=prov,
        )

    def query_observations(
        self,
        instrument_id: str,
        field: FieldName,
        freq: Freq,
        *,
        start: datetime | None = None,
        end: datetime | None = None,
    ) -> list[StoredObservation]:
        """Inspect individual observations with their value-level Provenance from Parquet (DA-14)."""
        pq_path = self.parquet_path(instrument_id, field, freq)
        if not pq_path.is_file():
            return []

        escaped_pq = str(pq_path).replace("'", "''")
        clauses: list[str] = []
        params: list[object] = []
        if start is not None:
            clauses.append("ts_utc >= ?")
            params.append(_to_utc(start))
        if end is not None:
            clauses.append("ts_utc <= ?")
            params.append(_to_utc(end))
        where_sql = f"WHERE {' AND '.join(clauses)}" if clauses else ""

        with self._lock, duckdb.connect(":memory:") as con:
            rows = con.execute(
                f"""
                SELECT
                    instrument_id, field, freq, ts_iso, value,
                    source, endpoint, fetched_at, as_of, cleaning_json, sample
                FROM read_parquet('{escaped_pq}')
                {where_sql}
                ORDER BY ts_utc ASC
                """,
                params,
            ).fetchall()

        out: list[StoredObservation] = []
        for r in rows:
            cleaning_raw = json.loads(str(r[9])) if r[9] else []
            prov = Provenance(
                source=r[5],
                endpoint=str(r[6]),
                fetched_at=str(r[7]),
                as_of=str(r[8]),
                cleaning=[CleaningStep.model_validate(c) for c in cleaning_raw],
                sample=bool(r[10]),
            )
            out.append(
                StoredObservation(
                    instrument_id=str(r[0]),
                    field=r[1],
                    freq=r[2],
                    ts=str(r[3]),
                    value=float(r[4]),
                    provenance=prov,
                )
            )
        return out

    def backfill(
        self,
        adapters: Sequence[Adapter],
        *,
        start: datetime | None = None,
        end: datetime | None = None,
        freqs: Sequence[Freq] = ("1d",),
        instrument_ids: Sequence[str] | None = None,
        mark_sample: bool = False,
    ) -> BackfillReport:
        """Backfill instruments from adapters into DuckDB and Parquet files (DA-11)."""
        end_utc = _to_utc(end) if end is not None else datetime.now(UTC)
        wanted_ids = set(instrument_ids) if instrument_ids is not None else None

        stored_count = 0
        point_count = 0
        files: list[Path] = []

        for adapter in adapters:
            for inst in adapter.instruments():
                if wanted_ids is not None and inst.id not in wanted_ids:
                    continue
                primary_field = default_field_for_instrument(inst)
                for freq in freqs:
                    if freq == "1h" and adapter.source == "fred":
                        continue
                    lookback = timedelta(days=100 if freq == "1h" else 730)
                    start_utc = _to_utc(start) if start is not None else (end_utc - lookback)
                    series = adapter.fetch(
                        inst,
                        field=primary_field,
                        freq=freq,
                        start=start_utc,
                        end=end_utc,
                    )
                    series = clean_series(
                        series,
                        instrument=inst,
                        config=CleaningConfig(fill_gaps=False),
                    )
                    if mark_sample:
                        series = series.model_copy(deep=True)
                        series.provenance.sample = True
                    pq_file = self.put_series(
                        series,
                        requested_start=start_utc,
                        requested_end=end_utc,
                    )
                    stored_count += 1
                    point_count += len(series.points)
                    files.append(pq_file)

        return BackfillReport(
            stored_series=stored_count,
            total_points=point_count,
            parquet_files=files,
        )

    def backfill_xstocks_hourly(
        self,
        adapter: Adapter,
        *,
        start: datetime | None = None,
        end: datetime | None = None,
        instrument_ids: Sequence[str] | None = None,
        mark_sample: bool = False,
    ) -> BackfillReport:
        """Backfill full hourly xStocks price history from launch to `end` in 90-day chunks."""
        from lattice_data.adapters.coingecko import XSTOCKS_LAUNCH_START, CoinGeckoAdapter

        start_utc = _to_utc(start) if start is not None else XSTOCKS_LAUNCH_START
        end_utc = _to_utc(end) if end is not None else datetime.now(UTC)
        wanted = set(instrument_ids) if instrument_ids is not None else None

        if isinstance(adapter, CoinGeckoAdapter):
            candidates = adapter.xstock_instruments()
        else:
            candidates = [
                inst
                for inst in adapter.instruments()
                if inst.asset_class in ("tokenized_stock", "tokenized_commodity")
            ]

        stored_count = 0
        point_count = 0
        files: list[Path] = []
        for inst in candidates:
            if wanted is not None and inst.id not in wanted:
                continue
            raw_series = adapter.fetch(
                inst,
                field="price",
                freq="1h",
                start=start_utc,
                end=end_utc,
            )
            cleaned = clean_series(
                raw_series,
                instrument=inst,
                config=CleaningConfig(fill_gaps=False),
            )
            if mark_sample:
                cleaned = cleaned.model_copy(deep=True)
                cleaned.provenance.sample = True
            pq_file = self.put_series(
                cleaned,
                requested_start=start_utc,
                requested_end=end_utc,
            )
            stored_count += 1
            point_count += len(cleaned.points)
            files.append(pq_file)

        return BackfillReport(
            stored_series=stored_count,
            total_points=point_count,
            parquet_files=files,
        )

    def _init_schema(self) -> None:
        with self._lock, duckdb.connect(str(self._db_path)) as con:
            con.execute(
                """
                CREATE TABLE IF NOT EXISTS observations (
                    instrument_id VARCHAR NOT NULL,
                    field VARCHAR NOT NULL,
                    freq VARCHAR NOT NULL,
                    ts_utc TIMESTAMPTZ NOT NULL,
                    ts_iso VARCHAR NOT NULL,
                    value DOUBLE NOT NULL,
                    source VARCHAR NOT NULL,
                    endpoint VARCHAR NOT NULL,
                    fetched_at VARCHAR NOT NULL,
                    as_of VARCHAR NOT NULL,
                    cleaning_json VARCHAR NOT NULL,
                    sample BOOLEAN NOT NULL,
                    PRIMARY KEY (instrument_id, field, freq, ts_utc)
                )
                """
            )
            con.execute(
                """
                CREATE TABLE IF NOT EXISTS series_coverage (
                    instrument_id VARCHAR NOT NULL,
                    field VARCHAR NOT NULL,
                    freq VARCHAR NOT NULL,
                    covered_start TIMESTAMPTZ NOT NULL,
                    covered_end TIMESTAMPTZ NOT NULL,
                    updated_at TIMESTAMPTZ NOT NULL,
                    PRIMARY KEY (instrument_id, field, freq)
                )
                """
            )


def _main() -> None:
    import argparse

    from lattice_data.adapters.coingecko import CoinGeckoAdapter
    from lattice_data.adapters.fred import FredAdapter
    from lattice_data.coingecko_client import load_dotenv
    from lattice_data.recorded_fixtures import (
        RECORDED_AS_OF,
        make_recorded_coingecko_adapter,
        make_recorded_fred_adapter,
    )

    parser = argparse.ArgumentParser(description="Backfill Lattice series into DuckDB + Parquet.")
    parser.add_argument("--fixtures", action="store_true", help="Backfill from recorded fixtures.")
    parser.add_argument(
        "--xstocks-hourly",
        action="store_true",
        help="Backfill full launch-to-today hourly history for all xStocks in 90-day chunks.",
    )
    parser.add_argument("--ids", default="", help="Optional comma-separated instrument ids.")
    args = parser.parse_args()

    ids = [s.strip() for s in args.ids.split(",") if s.strip()] or None
    if args.fixtures:
        store = SeriesStore(prefix="fixture__")
        cg_fix = make_recorded_coingecko_adapter()
        if args.xstocks_hourly:
            report = store.backfill_xstocks_hourly(
                cg_fix,
                end=RECORDED_AS_OF,
                instrument_ids=ids,
                mark_sample=True,
            )
        else:
            report = store.backfill(
                [cg_fix, make_recorded_fred_adapter()],
                end=RECORDED_AS_OF,
                instrument_ids=ids,
                mark_sample=True,
            )
    else:
        load_dotenv()
        store = SeriesStore()
        cg_live = CoinGeckoAdapter()
        if args.xstocks_hourly:
            report = store.backfill_xstocks_hourly(cg_live, instrument_ids=ids)
        else:
            report = store.backfill([cg_live, FredAdapter()], instrument_ids=ids)
    print(
        f"Backfilled {report.stored_series} series ({report.total_points} points) "
        f"into {store.data_dir}"
    )


if __name__ == "__main__":
    _main()


__all__ = [
    "DEFAULT_DATA_DIR",
    "BackfillReport",
    "SeriesStore",
    "StoredObservation",
    "default_field_for_instrument",
    "format_iso_utc",
]
