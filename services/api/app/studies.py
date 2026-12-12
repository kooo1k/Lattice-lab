"""Study catalogue and evaluation service (BL-03).

Loads input series via DataProvider (DuckDB/Parquet storage + adapters), aligns
observations causally onto a shared UTC index without look-ahead or synthetic
interpolation, transforms levels/yields into stationary period changes, invokes
models registered in `lattice_quant.registry`, and caches StudyResults by
(mode, study_id, params, range).
"""
from __future__ import annotations

import json
import threading
from concurrent.futures import Future
from datetime import datetime, timedelta
from typing import Any

import lattice_quant  # noqa: F401 - registers implemented quant studies on import
import numpy as np
import pandas as pd
from lattice_contracts.models import (
    CleaningStep,
    Instrument,
    Provenance,
    Series,
    StudyDef,
    StudyInput,
    StudyResult,
)
from lattice_data.cleaning import causal_utc_day, winsorize_innovations
from lattice_data.coingecko_client import format_iso_utc
from lattice_data.storage import default_field_for_instrument
from lattice_quant.registry import Model, ModelContext, catalogue
from lattice_quant.registry import get as get_registered_model

from app.provider import ApiError, DataProvider, parse_query_timestamp
from app.model_inputs import build_model_context
from app.compass_inputs import build_compass_context, normalize_compass

_DEFAULT_INSTRUMENT_BY_INPUT: dict[str, str] = {
    "x": "us10y_real",
    "y": "btc",
    "asset": "nvdax",
}


def _is_yield_rate(inst: Instrument) -> bool:
    return inst.asset_class == "rate" and inst.ids.fred in ("DFII10", "DGS10", "DGS2")


def catalogue_definitions() -> list[StudyDef]:
    """Return StudyDefs from lattice_quant.registry with Workstation input defaults filled."""
    defs: list[StudyDef] = []
    for raw_def in catalogue():
        copied = raw_def.model_copy(deep=True)
        enriched_inputs: list[StudyInput] = []
        for inp in copied.inputs:
            if inp.kind == "instrument" and inp.default is None:
                fallback = _DEFAULT_INSTRUMENT_BY_INPUT.get(inp.name)
                if fallback is not None:
                    inp = inp.model_copy(update={"default": fallback})
            enriched_inputs.append(inp)
        copied.inputs = enriched_inputs
        defs.append(copied)
    return defs


class StudyEvaluator:
    """Evaluates quant registry studies against aligned series and caches results."""

    def __init__(self, max_cache_entries: int = 256) -> None:
        self._max_cache_entries = max(1, max_cache_entries)
        self._lock = threading.Lock()
        self._cache: dict[str, StudyResult] = {}
        self._compass_pending: dict[str, Future[StudyResult]] = {}

    def clear_cache(self) -> None:
        with self._lock:
            self._cache.clear()

    def registered_ids(self) -> set[str]:
        return {d.id for d in catalogue()}

    def run(
        self,
        provider: DataProvider,
        *,
        study_id: str,
        raw_params: dict[str, Any] | None,
        raw_range: dict[str, Any] | None,
    ) -> StudyResult:
        if not study_id:
            raise ApiError(400, "invalid_params", "Field 'studyId' is required")

        try:
            model = get_registered_model(study_id)
        except KeyError as exc:
            raise ApiError(404, "unknown_study", f"Unknown study id: {study_id}") from exc

        if not isinstance(raw_range, dict):
            raise ApiError(400, "invalid_range", "Field 'range' must be an object with 'from' and 'to'")

        from_str = raw_range.get("from")
        to_str = raw_range.get("to")
        if not isinstance(from_str, str) or not from_str.strip():
            raise ApiError(400, "invalid_range", "Field 'range.from' is required")
        if not isinstance(to_str, str) or not to_str.strip():
            raise ApiError(400, "invalid_range", "Field 'range.to' is required")

        start_dt = parse_query_timestamp(from_str, is_end=False)
        end_dt = parse_query_timestamp(to_str, is_end=True)
        assert start_dt is not None and end_dt is not None
        if start_dt > end_dt:
            raise ApiError(
                400,
                "invalid_range",
                f"range.from ({start_dt.isoformat()}) must be <= range.to ({end_dt.isoformat()})",
            )

        resolved_params = self._resolve_params(model, raw_params or {})
        compass = study_id == "compass"
        if compass:
            resolved_params = normalize_compass(provider, resolved_params)
            end_dt = end_dt.replace(hour=0, minute=0, second=0, microsecond=0)
            if start_dt > end_dt:
                raise ApiError(422, "insufficient_data", "Compass needs history before the UTC snapshot date")
        range_from_iso = format_iso_utc(start_dt)
        range_to_iso = format_iso_utc(end_dt)

        cache_key = json.dumps(
            {
                "fixture": provider.fixture_mode,
                "studyId": study_id,
                "params": resolved_params,
                "from": range_from_iso,
                "to": range_to_iso,
                "provider": id(provider) if compass else None,
            },
            sort_keys=True,
        )
        pending = None
        owner = True
        with self._lock:
            cached = self._cache.get(cache_key)
            if cached is not None:
                return cached.model_copy(deep=True)
            if compass:
                pending = self._compass_pending.get(cache_key)
                owner = pending is None
                if owner:
                    pending = Future()
                    self._compass_pending[cache_key] = pending
        if not owner:
            return pending.result().model_copy(deep=True)

        try:
            ctx = self._build_context(
                provider, model=model, params=resolved_params, start_dt=start_dt, end_dt=end_dt,
                range_from_iso=range_from_iso, range_to_iso=range_to_iso,
            )
            result = self._run_model(model, ctx)
        except BaseException as exc:
            if pending is not None:
                with self._lock:
                    pending.set_exception(exc)
                    del self._compass_pending[cache_key]
            raise
        with self._lock:
            if len(self._cache) >= self._max_cache_entries:
                oldest_key = next(iter(self._cache))
                self._cache.pop(oldest_key, None)
            copy = result.model_copy(deep=True)
            self._cache[cache_key] = copy
            if pending is not None:
                pending.set_result(copy)
                del self._compass_pending[cache_key]
        return result

    @staticmethod
    def _run_model(model: Model, ctx: ModelContext) -> StudyResult:
        try:
            return model.run(ctx)
        except ValueError as exc:
            msg = str(exc)
            if "insufficient_data" in msg:
                raise ApiError(
                    422,
                    "insufficient_data",
                    f"{msg} (minimum sample size: {model.min_obs})",
                ) from exc
            raise ApiError(400, "invalid_params", msg) from exc
        except TypeError as exc:
            raise ApiError(400, "invalid_params", str(exc)) from exc

    def _resolve_params(
        self,
        model: Model,
        raw_params: dict[str, Any],
    ) -> dict[str, Any]:
        if not isinstance(raw_params, dict):
            raise ApiError(400, "invalid_params", "Field 'params' must be an object")

        resolved: dict[str, Any] = dict(raw_params)
        for inp in model.definition.inputs:
            if inp.name not in resolved or resolved[inp.name] is None or resolved[inp.name] == "":
                if inp.default is not None:
                    resolved[inp.name] = inp.default
                elif inp.kind == "instrument" and inp.name in _DEFAULT_INSTRUMENT_BY_INPUT:
                    resolved[inp.name] = _DEFAULT_INSTRUMENT_BY_INPUT[inp.name]
                else:
                    raise ApiError(
                        400,
                        "invalid_params",
                        f"Missing required parameter {inp.name!r} for study {model.definition.id!r}",
                    )
        return resolved

    def _build_context(
        self,
        provider: DataProvider,
        *,
        model: Model,
        params: dict[str, Any],
        start_dt: datetime,
        end_dt: datetime,
        range_from_iso: str,
        range_to_iso: str,
    ) -> ModelContext:
        if model.definition.id == "compass":
            return build_compass_context(provider, params, start_dt, end_dt, range_from_iso, range_to_iso)

        if model.definition.id == "model_fit":
            return build_model_context(provider, params, start_dt, end_dt, range_from_iso, range_to_iso)

        if model.definition.id == "weekend_gap":
            asset = str(params["asset"]).strip()
            instrument, _ = provider.resolve_instrument(asset)
            if instrument.asset_class != "tokenized_stock":
                raise ApiError(400, "invalid_params", "Weekend gap requires a tokenized stock")
            series = provider.load_or_fetch_series(
                instrument.id, field="price", freq="1h", start=start_dt, end=end_dt, fill_gaps=False,
            )
            if len(series.points) < 3:
                raise ApiError(422, "insufficient_data", "Weekend gap requires at least 12 complete weekends")
            # DA-28 extracts the close, pre-open and opening proxy from observed intraday prices.
            index = pd.to_datetime([stamp for stamp, _ in series.points], utc=True)
            prices = pd.Series([value for _, value in series.points], index=index, dtype=float)
            return ModelContext(
                inputs={instrument.id: prices}, params={**params, "asset": instrument.id},
                range_from=range_from_iso, range_to=range_to_iso, provenance=[series.provenance],
            )

        instrument_inputs = [inp for inp in model.definition.inputs if inp.kind == "instrument"]
        requested_inst_ids: list[str] = []
        for inp in instrument_inputs:
            inst_id = str(params[inp.name]).strip()
            if not inst_id:
                raise ApiError(400, "invalid_params", f"Empty instrument id for {inp.name!r}")
            if inst_id not in requested_inst_ids:
                requested_inst_ids.append(inst_id)

        # Load a modest pad before start_dt so the first in-range point has a prior level for diff/return
        pad_start = start_dt - timedelta(days=45)
        raw_by_id: dict[str, tuple[Instrument, Series, pd.Series]] = {}
        for inst_id in requested_inst_ids:
            inst, _ = provider.resolve_instrument(inst_id)
            primary_field = default_field_for_instrument(inst)
            series = provider.load_or_fetch_series(
                inst_id,
                field=primary_field,
                freq="1d",
                start=pad_start,
                end=end_dt,
                fill_gaps=False,
            )
            by_day: dict[pd.Timestamp, float] = {}
            for ts_iso, val in series.points:
                if np.isfinite(val):
                    by_day[causal_utc_day(ts_iso)] = float(val)
            if not by_day:
                raise ApiError(
                    422,
                    "insufficient_data",
                    f"Instrument '{inst_id}' has 0 observations in requested range "
                    f"(minimum sample size: {model.min_obs})",
                )
            ordered_days = sorted(by_day.items(), key=lambda pair: pair[0])
            idx = pd.DatetimeIndex([d for d, _ in ordered_days], tz="UTC")
            vals = pd.Series([v for _, v in ordered_days], index=idx, dtype=float)
            raw_by_id[inst_id] = (inst, series, vals)

        common_index: pd.DatetimeIndex | None = None
        for _, _, pd_series in raw_by_id.values():
            common_index = (
                pd_series.index
                if common_index is None
                else common_index.intersection(pd_series.index)
            )

        if common_index is None or len(common_index) < 2:
            raise ApiError(
                422,
                "insufficient_data",
                f"Study '{model.definition.id}' requires at least {model.min_obs} aligned "
                f"observations in range (got 0).",
            )

        common_index = common_index.sort_values()
        transformed: dict[str, pd.Series] = {}
        innovation_caps: dict[str, int] = {}
        for inst_id, (inst, _, pd_series) in raw_by_id.items():
            aligned_levels = pd_series.reindex(common_index)
            if _is_yield_rate(inst):
                change = aligned_levels.diff()
            else:
                change = aligned_levels.pct_change()
            clean_change, capped_n = winsorize_innovations(change)
            transformed[inst_id] = clean_change
            innovation_caps[inst_id] = capped_n

        frame = pd.DataFrame(transformed).replace([np.inf, -np.inf], np.nan).dropna()
        ts_start = pd.Timestamp(start_dt)
        ts_end = pd.Timestamp(end_dt)
        frame = frame.loc[ts_start:ts_end]

        if len(frame) < model.min_obs:
            raise ApiError(
                422,
                "insufficient_data",
                f"Study '{model.definition.id}' requires at least {model.min_obs} aligned "
                f"observations in range (got {len(frame)}).",
            )

        provenance_list: list[Provenance] = []
        for inst_id in requested_inst_ids:
            inst, orig_series, orig_pd = raw_by_id[inst_id]
            prov = orig_series.provenance.model_copy(deep=True)
            if innovation_caps[inst_id] > 0:
                prov.cleaning.append(
                    CleaningStep(
                        kind="outlier_cap",
                        count=innovation_caps[inst_id],
                        detail=(
                            f"Winsorized {innovation_caps[inst_id]} extreme daily innovation(s) "
                            f"on {inst.symbol} exceeding 5.0 trailing MADs."
                        ),
                    )
                )
            in_range_orig = int(((orig_pd.index >= ts_start) & (orig_pd.index <= ts_end)).sum())
            dropped_days = max(0, in_range_orig - len(frame))
            align_count = dropped_days if dropped_days > 0 else len(frame)
            transform_desc = "first differences (dy)" if _is_yield_rate(inst) else "simple returns"
            align_detail = (
                f"Excluded {dropped_days} non-overlapping weekend/holiday session(s) on {inst.symbol} "
                f"to match paired calendar ({len(frame)} shared UTC dates; {transform_desc})."
                if dropped_days > 0
                else (
                    f"Aligned {inst.symbol} onto {len(frame)} shared causal UTC dates "
                    f"and computed {transform_desc}."
                )
            )
            prov.cleaning.append(
                CleaningStep(
                    kind="calendar_align",
                    count=align_count,
                    detail=align_detail,
                )
            )
            prov.as_of = format_iso_utc(frame.index[-1].to_pydatetime())
            provenance_list.append(prov)

        inputs_map = {col: frame[col] for col in frame.columns}
        return ModelContext(
            inputs=inputs_map,
            params=params,
            range_from=range_from_iso,
            range_to=range_to_iso,
            provenance=provenance_list,
        )


_EVALUATOR = StudyEvaluator()


def get_study_evaluator() -> StudyEvaluator:
    return _EVALUATOR

