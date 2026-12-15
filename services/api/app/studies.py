"""Study catalogue and evaluation service (BL-03).

Loads input series via DataProvider (DuckDB/Parquet storage + adapters), aligns
inputs onto a shared UTC index, transforms levels/yields into period changes,
invokes models registered in `lattice_quant.registry`, and caches StudyResults
by (mode, study_id, params, range). Where cleaning fills a short gap, the
preceding observation supplies the value and the next timestamp determines
the gap length.
"""
from __future__ import annotations

import json
import threading
from concurrent.futures import Future
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import lattice_quant  # noqa: F401 - registers implemented quant studies on import
import numpy as np
import pandas as pd
from lattice_contracts.models import (
    CleaningStep,
    Instrument,
    LensPayload,
    MethodInfo,
    Provenance,
    Range,
    Series,
    StudyDef,
    StudyInput,
    StudyRefusal,
    StudyResult,
)
from lattice_data.cleaning import causal_utc_day, winsorize_innovations
from lattice_data.coingecko_client import format_iso_utc
from lattice_data.recorded_fixtures import (
    RECORDED_AS_OF,
    format_shift_offset,
    recorded_pool_trade_shift_seconds,
)
from lattice_data.solana_fees import DEFAULT_XSTOCK_POOLS
from lattice_data.adapters.coingecko import XSTOCKS_LAUNCH_START
from lattice_data.storage import default_field_for_instrument
from lattice_quant.registry import Model, ModelContext, catalogue
from lattice_quant.helpers import ObservationShortfall
from lattice_quant.registry import get as get_registered_model
from lattice_quant.registry import identify_result
from lattice_quant.series_units import change_description, change_unit, series_change

from app.provider import ApiError, DataProvider, parse_query_timestamp
from app.model_inputs import build_model_context, is_derived_input, load_derived_input
from app.backtest_inputs import build_backtest_context
from app.compass_inputs import build_compass_context, normalize_compass
from app.event_inputs import build_event_context
from app.formula_inputs import build_formula_context
from app.volatility_inputs import build_volatility_context
from app.pool_inputs import POOL_STUDIES, MissingActiveTicks, build_pool_context
from app.portfolio_stress_inputs import build_portfolio_stress_context
from app.ledger import digest, input_hash, request_params
from app.security import validate_date_range_bounds, validate_trade_size_usd

_DEFAULT_INSTRUMENT_BY_INPUT: dict[str, str] = {
    "x": "us10y_real",
    "y": "btc",
    "asset": "nvdax",
}

_UNIVERSE_STUDY_IDS: frozenset[str] = frozenset(
    {"corr_surface", "corr_heatmap", "eigen_spectrum", "pairwise_edges"}
)
_DEFAULT_UNIVERSE_MEMBERS: tuple[str, ...] = (
    "us10y_real",
    "btc",
    "eth",
    "sol",
    "us10y",
    "us2y",
)
_LEVEL_REGRESSION_STUDY_IDS: frozenset[str] = frozenset(
    {"adf_residuals", "cointegration"}
)
# Tail-risk studies measure the extreme days, so their returns are not winsorized.
_RAW_RETURN_STUDY_IDS: frozenset[str] = frozenset({"var_es", "stress_replay"})
_FACTOR_EXPOSURE_STUDY_IDS: frozenset[str] = frozenset(
    {"portfolio_exposure", "move_decomposition"}
)
_WEEKEND_HOURLY_STUDY_IDS: frozenset[str] = frozenset(
    {
        "weekend_gap",
        "weekend_sensitivity",
        "weekend_walk_forward",
        "weekend_placebo",
        "weekend_bootstrap",
    }
)
_DEFAULT_EXPOSURE_FACTORS: tuple[str, ...] = (
    "us10y_real",
    "us2y",
    "eth",
    "sol",
)

ONCHAIN_SCREEN_DEF = StudyDef(
    id="onchain_screen",
    name="On-chain Solana pool screen",
    category="onchain",
    placement="lens",
    question="Which Solana DEX pools pass liquidity, age, concentration and honeypot checks?",
    method="CoinGecko megafilter; SPL token info; 24h sell-flow verification",
    inputs=[
        StudyInput(name="minLiquidityUsd", kind="number", default=10000),
        StudyInput(name="minAgeHours", kind="number", default=0),
        StudyInput(name="maxTop10Pct", kind="number", default=0),
        StudyInput(
            name="excludeHoneypots",
            kind="choice",
            default="true",
            options=["true", "false"],
        ),
        StudyInput(
            name="quoteTokenPreset",
            kind="choice",
            default="any",
            options=["any", "rwa_stock"],
        ),
    ],
)

_API_SERVER_STUDY_DEFS: tuple[StudyDef, ...] = (ONCHAIN_SCREEN_DEF,)


def _enrich_study_def(raw_def: StudyDef) -> StudyDef:
    copied = raw_def.model_copy(deep=True)
    enriched_inputs: list[StudyInput] = []
    for inp in copied.inputs:
        if inp.kind == "instrument" and inp.default is None:
            fallback = (
                "nvdax"
                if copied.id in _WEEKEND_HOURLY_STUDY_IDS
                else _DEFAULT_INSTRUMENT_BY_INPUT.get(inp.name)
            )
            if fallback is not None:
                inp = inp.model_copy(update={"default": fallback})
        elif inp.kind == "choice" and inp.options is None and inp.default is not None:
            inp = inp.model_copy(update={"options": [str(inp.default)]})
        enriched_inputs.append(inp)
    copied.inputs = enriched_inputs
    return copied


def catalogue_definitions(
    *,
    extra_defs: list[StudyDef] | None = None,
    fixture_mode: bool = False,
    fixtures_dir: Path | None = None,
) -> list[StudyDef]:
    """Return every StudyDef that the registry and /studies/run can serve."""
    defs: list[StudyDef] = []
    seen: set[str] = set()

    for raw_def in catalogue():
        if raw_def.id in seen:
            continue
        seen.add(raw_def.id)
        defs.append(_enrich_study_def(raw_def))

    for srv_def in _API_SERVER_STUDY_DEFS:
        if srv_def.id in seen:
            continue
        seen.add(srv_def.id)
        defs.append(_enrich_study_def(srv_def))

    for extra in extra_defs or []:
        if extra.id in seen:
            continue
        seen.add(extra.id)
        defs.append(_enrich_study_def(extra))

    if fixture_mode and fixtures_dir is not None:
        studies_json = fixtures_dir / "studies.json"
        if studies_json.is_file():
            raw_list = json.loads(studies_json.read_text(encoding="utf-8"))
            if isinstance(raw_list, list):
                for item in raw_list:
                    parsed = StudyDef.model_validate(item)
                    if parsed.id not in seen and (fixtures_dir / f"study_{parsed.id}.json").is_file():
                        seen.add(parsed.id)
                        defs.append(_enrich_study_def(parsed))

    return defs


class StudyEvaluator:
    """Evaluates quant registry studies against aligned series and caches results."""

    def __init__(self, max_cache_entries: int = 256) -> None:
        self._max_cache_entries = max(1, max_cache_entries)
        self._lock = threading.Lock()
        self._cache: dict[str, StudyResult] = {}
        self._compass_pending: dict[str, Future[StudyResult]] = {}
        self._snapshot_results: dict[str, StudyResult | ApiError] = {}

    def clear_cache(self) -> None:
        with self._lock:
            self._cache.clear()
            self._snapshot_results.clear()

    def snapshot_request(self, provider, study_id, params, raw_range, *, use_fixture_cache: bool = False):
        """Canonical request identity before fetching or transforming series."""
        if study_id == "portfolio_stress":
            return None, raw_range
        fixed_fixture = use_fixture_cache and provider.fixture_mode
        if provider.snapshot_at is None and not fixed_fixture:
            return None, raw_range
        captured = provider.as_of()
        if isinstance(raw_range, dict) and all(isinstance(raw_range.get(k), str) for k in ("from", "to")):
            start = parse_query_timestamp(raw_range["from"], is_end=False)
            end = parse_query_timestamp(raw_range["to"], is_end=True)
            captured_day = captured.astimezone(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
            if start is None or end is None:
                return None, raw_range
            if start <= end and (end == captured_day or end >= captured):
                duration = end - start
                if duration in {timedelta(days=n) for n in (30, 60, 90, 180, 365, 730)}:
                    start = captured_day - duration
                    end = captured_day
                elif duration == timedelta(days=8, seconds=-1) and study_id in {"pool_depth", "exit_liquidity"}:
                    start = captured_day - timedelta(days=7)
                    end = captured_day.replace(hour=23, minute=59, second=59)
                elif start == XSTOCKS_LAUNCH_START and study_id in (
                    _WEEKEND_HOURLY_STUDY_IDS | {"model_fit", "signal_backtest", "execution_cost"}
                ):
                    end = captured_day
            raw_range = {"from": format_iso_utc(start), "to": format_iso_utc(end)}
        normalized = request_params(params) if isinstance(params, dict) else params
        if study_id == "onchain_screen" and isinstance(normalized, dict):
            if normalized.get("minLiquidityUsd") is None and not normalized.get("quoteTokenPreset"):
                normalized["minLiquidityUsd"] = 10_000.0
        version = ["fixture", id(provider)] if fixed_fixture else getattr(provider, "snapshot_hash", captured.isoformat())
        return digest([version, study_id, {} if normalized is None else normalized, raw_range]), raw_range

    def cached_snapshot(self, key: str) -> StudyResult | None:
        with self._lock:
            cached = self._snapshot_results.get(key)
        if isinstance(cached, ApiError):
            raise ApiError(cached.status_code, cached.code, cached.message)
        return cached.model_copy(deep=True) if cached is not None else None

    def _cache_snapshot(self, key: str, item: StudyResult | ApiError) -> None:
        with self._lock:
            if len(self._snapshot_results) >= self._max_cache_entries:
                self._snapshot_results.pop(next(iter(self._snapshot_results)))
            self._snapshot_results[key] = item

    def registered_ids(self) -> set[str]:
        return {d.id for d in catalogue()} | {d.id for d in _API_SERVER_STUDY_DEFS}

    def run(
        self,
        provider: DataProvider,
        *,
        study_id: str,
        raw_params: dict[str, Any] | None,
        raw_range: dict[str, Any] | None,
        use_fixture_cache: bool = False,
    ) -> StudyResult:
        key, raw_range = self.snapshot_request(provider, study_id, raw_params, raw_range,
                                               use_fixture_cache=use_fixture_cache)
        if key is not None:
            cached = self.cached_snapshot(key)
            if cached is not None:
                return cached
        live_wallet = study_id == "portfolio_stress" and provider.snapshot_at is not None
        if live_wallet:
            provider = provider.wallet_provider()
        try:
            result = self._run(provider, study_id=study_id, raw_params=raw_params, raw_range=raw_range)
        except ApiError as exc:
            if key is not None and exc.status_code == 422:
                self._cache_snapshot(key, ApiError(exc.status_code, exc.code, exc.message))
            raise
        identify_result(result)
        if live_wallet:
            result.params["dataMode"] = "live"
        if key is not None:
            self._cache_snapshot(key, result.model_copy(deep=True))
        return result

    def _run(
        self,
        provider: DataProvider,
        *,
        study_id: str,
        raw_params: dict[str, Any] | None,
        raw_range: dict[str, Any] | None,
    ) -> StudyResult:
        if not study_id:
            raise ApiError(400, "invalid_params", "Field 'studyId' is required")

        if study_id == "onchain_screen":
            return self._run_onchain_screen(
                provider,
                raw_params=raw_params,
                raw_range=raw_range,
            )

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
        # Match default browser lookbacks to the UTC cutoffs warmed at startup.
        duration = end_dt - start_dt
        default_days = {"weekend_gap": 365, "model_fit": 365, "compass": 730}.get(study_id)
        midnight = end_dt == end_dt.replace(hour=0, minute=0, second=0, microsecond=0)
        if default_days and duration == timedelta(days=default_days) and (midnight or study_id == "weekend_gap"):
            day = provider.as_of().astimezone(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
            today = datetime.now(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
            if end_dt.date() in {day.date(), today.date()}:
                start_dt, end_dt = day - duration, day
        start_dt, end_dt = provider.snapshot_range(start_dt, end_dt)
        bounds_err = validate_date_range_bounds(start_dt, end_dt, reference_now=provider.as_of())
        if bounds_err is not None:
            raise ApiError(400, bounds_err[0], bounds_err[1])

        resolved_params = self._resolve_params(model, raw_params or {})
        if study_id in {"adf", "kpss"} and resolved_params["transform"] not in {"level", "change"}:
            raise ApiError(400, "invalid_params", "Transform must be level or change")
        compass = study_id == "compass"
        if compass:
            resolved_params = normalize_compass(provider, resolved_params)
            end_dt = end_dt.replace(hour=0, minute=0, second=0, microsecond=0)
            if start_dt > end_dt:
                raise ApiError(422, "insufficient_data", "Compass needs history before the UTC snapshot date")
        range_from_iso = format_iso_utc(start_dt)
        range_to_iso = format_iso_utc(end_dt)
        if study_id == "portfolio_stress":
            # Wallet balances change independently of the selected history range.
            context = build_portfolio_stress_context(provider, resolved_params, start_dt, end_dt,
                                                     range_from_iso, range_to_iso)
            result = self._run_model(model, context)
            result.params["parameterHash"] = digest(resolved_params)
            return result
        if study_id in POOL_STUDIES:
            pool_end_dt = end_dt
            as_of_utc = provider.as_of().astimezone(UTC)
            if (
                pool_end_dt.hour == 0
                and pool_end_dt.minute == 0
                and pool_end_dt.second == 0
                and pool_end_dt.microsecond == 0
                and pool_end_dt.date() == as_of_utc.date()
            ):
                pool_end_dt = pool_end_dt.replace(hour=23, minute=59, second=59)

            pool_params = dict(resolved_params)
            fee_quote = None
            raw_pool = str(pool_params.get("pool") or "").strip()
            if raw_pool and "feeBps" not in pool_params and pool_params.get("poolState") is None:
                fee_quote = provider.resolve_pool_fee(raw_pool)
                if fee_quote.fee_known and fee_quote.fee_bps is not None:
                    pool_params["feeBps"] = fee_quote.fee_bps
                if study_id == "execution_cost":
                    pool_params.update(feeKnown=fee_quote.fee_known, feeReason=fee_quote.reason,
                                       feeAsOf=fee_quote.provenance.as_of if fee_quote.provenance else None)

            try:
                context = build_pool_context(
                    provider,
                    study_id,
                    pool_params,
                    start_dt,
                    pool_end_dt,
                    range_from_iso,
                    format_iso_utc(pool_end_dt),
                )
            except MissingActiveTicks as exc:
                return self._refusal(model, Range(from_=range_from_iso, to=range_to_iso), exc, [exc.provenance])
            result = self._run_model(model, context)
            data_obj = getattr(result.payload, "data", None)
            if provider.fixture_mode and raw_pool:
                shift_seconds = recorded_pool_trade_shift_seconds(raw_pool)
                if shift_seconds:
                    trade_count = (
                        int(data_obj.get("trades") or 0)
                        if isinstance(data_obj, dict)
                        else 0
                    )
                    shift_step = CleaningStep(
                        kind="calendar_align",
                        count=trade_count,
                        detail=(
                            f"Fixture pool trade timestamps were shifted by a constant offset of "
                            f"-{shift_seconds}s ({format_shift_offset(shift_seconds)}) to align "
                            f"with fixture date {format_iso_utc(RECORDED_AS_OF)}."
                        ),
                    )
                    attached = False
                    for prov in result.provenance:
                        if prov.source == "coingecko" and "/trades" in prov.endpoint:
                            prov.cleaning.append(shift_step)
                            attached = True
                            break
                    if not attached and result.provenance:
                        result.provenance[0].cleaning.append(shift_step)
            if fee_quote is not None:
                if fee_quote.fee_known and fee_quote.fee_bps is not None:
                    if fee_quote.provenance is not None:
                        result.provenance.append(fee_quote.provenance)
                    if isinstance(data_obj, dict):
                        data_obj["feeBps"] = fee_quote.fee_bps
                        data_obj["feeKnown"] = True
                        if fee_quote.provenance is not None:
                            data_obj["feeSource"] = fee_quote.provenance.endpoint
                            data_obj["feeFetchedAt"] = fee_quote.provenance.fetched_at
                        cal = data_obj.get("calibration")
                        if isinstance(cal, dict):
                            cal["feeBps"] = fee_quote.fee_bps
                            cal["feeKnown"] = True
                elif isinstance(data_obj, dict):
                    data_obj["feeBps"] = None
                    data_obj["feeKnown"] = False
                    if fee_quote.reason:
                        data_obj["feeReason"] = fee_quote.reason
                    cal = data_obj.get("calibration")
                    if isinstance(cal, dict):
                        cal["feeBps"] = None
                        cal["feeKnown"] = False
                        if fee_quote.reason:
                            cal["feeReason"] = fee_quote.reason
            result.params["parameterHash"] = digest(resolved_params)
            return result

        cache_key = json.dumps(
            {
                "fixture": provider.fixture_mode,
                "studyId": study_id,
                "params": resolved_params,
                "from": range_from_iso,
                "to": range_to_iso,
                "provider": id(provider) if compass or provider.snapshot_at else None,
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
            bt_fee_quote = None
            eval_params = resolved_params
            if study_id == "signal_backtest":
                bt_pool = str(resolved_params.get("pool") or "").strip()
                if bt_pool and "feeBps" not in resolved_params and resolved_params.get("historicalCost") is None:
                    bt_fee_quote = provider.resolve_pool_fee(bt_pool)
                    if bt_fee_quote.fee_known and bt_fee_quote.fee_bps is not None:
                        eval_params = {**resolved_params, "feeBps": bt_fee_quote.fee_bps}
            try:
                ctx = self._build_context(
                    provider, model=model, params=eval_params, start_dt=start_dt, end_dt=end_dt,
                    range_from_iso=range_from_iso, range_to_iso=range_to_iso,
                )
            except ObservationShortfall as exc:
                result = self._refusal(model, Range(from_=range_from_iso, to=range_to_iso), exc)
            else:
                result = self._run_model(model, ctx)
            if bt_fee_quote is not None and bt_fee_quote.fee_known and bt_fee_quote.provenance is not None:
                result.provenance.append(bt_fee_quote.provenance)
            result.params["parameterHash"] = digest(resolved_params)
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
    def _refusal(model: Model, range_: Range, exc: ObservationShortfall,
                 provenance: list[Provenance] | None = None) -> StudyResult:
        from lattice_quant.regression_warnings import REGRESSIONS, attach_warnings, short_sample_warning

        reason = str(exc).removeprefix("insufficient_data: ")
        result = StudyResult(study_id=model.definition.id, range=range_, verdict="conditional",
                           params={"label": model.definition.name, "methodName": model.definition.method},
                           method=MethodInfo(model=model.definition.id, version=model.version), provenance=provenance or [],
                           payload=LensPayload(lens="table", title="Insufficient observations",
                                               data={"columns": ["Reason"], "rows": [[reason]]}),
                           refusal=StudyRefusal(reason=reason, observation_count=exc.count, minimum_required=exc.minimum,
                                                regime=exc.regime, regime_counts=exc.regime_counts))
        if model.definition.id in REGRESSIONS:
            attach_warnings(result, [short_sample_warning(exc.count, exc.minimum, model.definition.name)])
        return result

    @staticmethod
    def _run_model(model: Model, ctx: ModelContext) -> StudyResult:
        try:
            result = model.run(ctx)
            result.params["dataHash"] = input_hash(ctx)
            return result
        except ObservationShortfall as exc:
            return StudyEvaluator._refusal(model, Range(from_=ctx.range_from, to=ctx.range_to), exc, ctx.provenance)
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

        study_id = model.definition.id
        allowed_keys = {inp.name for inp in model.definition.inputs}
        if study_id in POOL_STUDIES:
            allowed_keys.update(
                {"pool", "notionalUsd", "feeBps", "poolState", "poolKind", "as_of", "sizes", "impactBps", "y"}
            )
        elif study_id == "model_fit":
            allowed_keys.update({"y", "terms", "estimator", "hacLags", "rollingWindow", "lags", "regimeSource",
                                 "notionalUsd", "tradeSizeUsd", "accountSizeUsd", "capitalUsd", "startingCapitalUsd",
                                 "positionFraction", "feeBps", "costBps"})
        elif study_id == "signal_backtest":
            allowed_keys.update(
                {
                    "y",
                    "x",
                    "pool",
                    "notionalUsd",
                    "feeBps",
                    "fixedCostBps",
                    "costBps",
                    "trainWindow",
                    "minTrain",
                    "bootstrapPaths",
                    "poolState",
                    "poolKind",
                    "as_of",
                    "historicalCost",
                    "costProvenance",
                    "positionFraction",
                    "trainSize",
                    "lookAhead",
                    "walkForward",
                    "cadence",
                    "startingCapitalUsd",
                    "variantCount",
                }
            )
        elif study_id in _WEEKEND_HOURLY_STUDY_IDS:
            allowed_keys.update({"asset", "x", "y", "threshold", "hacLags", "bootstrapReps", "window"})
        elif study_id == "compass":
            allowed_keys.update({"driver", "window", "windows", "series", "assets"})
        elif study_id == "exposure_xray":
            allowed_keys.update({"weights", "groups", "factors"})
        elif study_id == "regime_comparison":
            allowed_keys.update({"pairs", "x", "y"})
        elif study_id in {"realized_volatility", "garch"}:
            allowed_keys.add("pool")

        unknown_keys = sorted(str(k) for k in raw_params if k not in allowed_keys)
        if unknown_keys:
            raise ApiError(
                400,
                "invalid_params",
                f"Unknown parameter(s) for study {study_id!r}: {', '.join(unknown_keys)}",
            )

        for size_field in ("notionalUsd", "tradeSizeUsd", "sizeUsd"):
            if size_field in raw_params and raw_params[size_field] is not None:
                size_err = validate_trade_size_usd(raw_params[size_field], field_name=size_field)
                if size_err is not None:
                    raise ApiError(400, size_err[0], size_err[1])
        if "sizes" in raw_params and raw_params["sizes"] is not None:
            raw_sizes = raw_params["sizes"]
            if not isinstance(raw_sizes, list) or not raw_sizes or len(raw_sizes) > 50:
                raise ApiError(400, "invalid_params", "Field 'sizes' must be a list of 1 to 50 positive numbers")
            for item in raw_sizes:
                size_err = validate_trade_size_usd(item, field_name="sizes")
                if size_err is not None:
                    raise ApiError(400, size_err[0], size_err[1])

        resolved: dict[str, Any] = dict(raw_params)
        if study_id == "regime_comparison":
            x = resolved.pop("x", _DEFAULT_INSTRUMENT_BY_INPUT["x"])
            y = resolved.pop("y", _DEFAULT_INSTRUMENT_BY_INPUT["y"])
            pairs = resolved.get("pairs", [{"x": x, "y": y}])
            if not isinstance(pairs, list) or not 1 <= len(pairs) <= 30:
                raise ApiError(400, "invalid_params", "Supply one to 30 pairs with x and y instrument IDs")
            unique = {}
            for pair in pairs:
                if not isinstance(pair, dict) or not all(
                    isinstance(pair.get(key), str) and pair[key].strip() for key in ("x", "y")
                ):
                    raise ApiError(400, "invalid_params", "Each pair needs x and y instrument IDs")
                x, y = pair["x"].strip().casefold(), pair["y"].strip().casefold()
                if x == y:
                    raise ApiError(400, "invalid_params", "A pair must contain two different instruments")
                identity = tuple(sorted((x, y))) if resolved.get("metric") == "correlation" else (x, y)
                unique.setdefault(identity, {"x": x, "y": y})
            resolved["pairs"] = list(unique.values())
        if model.definition.id == "model_fit" and isinstance(resolved.get("terms"), str):
            try:
                resolved["terms"] = json.loads(resolved["terms"])
            except ValueError as exc:
                raise ApiError(400, "invalid_params", "terms must be a JSON list") from exc
        if model.definition.id in _WEEKEND_HOURLY_STUDY_IDS and not resolved.get("asset"):
            resolved["asset"] = resolved.get("x") or resolved.get("y") or "nvdax"
        if model.definition.id == "signal_backtest" and not str(resolved.get("pool") or "").strip():
            y_val = str(resolved.get("y") or "").strip().lower()
            if y_val.endswith("_monday_gap"):
                asset_key = y_val.removesuffix("_monday_gap")
                pool_meta = DEFAULT_XSTOCK_POOLS.get(asset_key)
                if pool_meta is not None:
                    resolved["pool"] = pool_meta["address"]
                else:
                    raise ApiError(
                        422,
                        "no_onchain_pool",
                        f"Asset {asset_key!r} has no on-chain pool available for execution-cost calibration.",
                    )
        for inp in model.definition.inputs:
            if inp.name not in resolved or resolved[inp.name] is None or resolved[inp.name] == "":
                if inp.default is not None:
                    resolved[inp.name] = inp.default
                elif inp.kind == "instrument" and model.definition.id in _WEEKEND_HOURLY_STUDY_IDS:
                    resolved[inp.name] = "nvdax"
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
            return build_compass_context(
                provider, params, start_dt, end_dt, range_from_iso, range_to_iso
            )

        if model.definition.id == "model_fit":
            return build_model_context(
                provider, params, start_dt, end_dt, range_from_iso, range_to_iso
            )
        if model.definition.id == "edge_change" and any(is_derived_input(str(params[key])) for key in ("x", "y")):
            pair = build_model_context(provider, {**params, "terms": [params["x"]], "regime": "all"},
                                       start_dt, end_dt, range_from_iso, range_to_iso)
            return ModelContext(pair.inputs, params, range_from_iso, range_to_iso, pair.provenance, pair.series_metadata)
        if model.definition.id in {"adf", "kpss"} and is_derived_input(str(params["y"])):
            name = str(params["y"])
            source = load_derived_input(provider, name, start_dt - timedelta(days=28), end_dt)
            changed = params["transform"] == "change"
            values = source.values.diff().dropna() if changed else source.values
            values = values.loc[start_dt:end_dt]
            prov = source.provenance.model_copy(deep=True)
            prov.cleaning.append(CleaningStep(kind="calendar_align", count=len(values),
                                             detail=source.description + (". First differences of the derived values."
                                                                          if changed else ".")))
            unit = "percentage points" if changed and source.unit == "%" else source.unit
            label = f"{source.label}, change" if changed else source.label
            return ModelContext({name: values}, params, range_from_iso, range_to_iso, [prov],
                                {name: {"label": label, "unit": unit}})

        if model.definition.id == "signal_backtest":
            return build_backtest_context(provider, params, start_dt, end_dt, range_from_iso, range_to_iso)

        if model.definition.id == "event_study":
            return build_event_context(provider, params, start_dt, end_dt, range_from_iso, range_to_iso)
        if model.definition.id == "formula_series":
            return build_formula_context(provider, params, start_dt, end_dt, range_from_iso, range_to_iso)

        if model.definition.id in {"realized_volatility", "garch"}:
            return build_volatility_context(provider, params, start_dt, end_dt, range_from_iso, range_to_iso,
                                            prefer_pool=model.definition.id == "realized_volatility")

        if model.definition.id in _WEEKEND_HOURLY_STUDY_IDS:
            asset = str(
                params.get("asset") or params.get("x") or params.get("y") or "nvdax"
            ).strip()
            instrument, _ = provider.resolve_instrument(asset)
            if instrument.asset_class != "tokenized_stock":
                raise ApiError(400, "invalid_params", "Weekend gap requires a tokenized stock")
            series = provider.load_or_fetch_series(
                instrument.id,
                field="price",
                freq="1h",
                start=start_dt,
                end=end_dt,
                fill_gaps=False,
                observed_only=True,
            )
            if len(series.points) < 3:
                raise ObservationShortfall("Weekend gap requires at least 12 complete weekends", 0, 12)
            # DA-28 extracts the close, pre-open and opening proxy from observed intraday prices.
            index = pd.to_datetime([stamp for stamp, _ in series.points], utc=True)
            prices = pd.Series([value for _, value in series.points], index=index, dtype=float)
            return ModelContext(
                inputs={instrument.id: prices},
                params={**params, "asset": instrument.id},
                range_from=range_from_iso,
                range_to=range_to_iso,
                provenance=[series.provenance.model_copy(deep=True)],
            )

        instrument_inputs = [inp for inp in model.definition.inputs if inp.kind == "instrument"]
        requested_inst_ids: list[str] = []
        for inp in instrument_inputs:
            inst_id = str(params[inp.name]).strip()
            if not inst_id:
                raise ApiError(400, "invalid_params", f"Empty instrument id for {inp.name!r}")
            if inst_id not in requested_inst_ids:
                requested_inst_ids.append(inst_id)

        raw_universe = params.get("series")
        if model.definition.id == "regime_comparison":
            requested_inst_ids = list(dict.fromkeys([*requested_inst_ids, *(
                item[key] for item in params["pairs"] for key in ("x", "y")
            )]))
        if isinstance(raw_universe, str) and raw_universe.strip() and raw_universe.strip() != "all":
            for member in raw_universe.split(","):
                m_id = member.strip()
                if m_id and m_id not in requested_inst_ids:
                    requested_inst_ids.append(m_id)
        elif model.definition.id in _UNIVERSE_STUDY_IDS:
            available_ids = {inst.id for inst in provider.instruments()}
            for m_id in _DEFAULT_UNIVERSE_MEMBERS:
                if m_id in available_ids and m_id not in requested_inst_ids:
                    requested_inst_ids.append(m_id)

        if model.definition.id in _FACTOR_EXPOSURE_STUDY_IDS:
            raw_factors = str(params.get("factors", "all")).strip()
            if raw_factors and raw_factors != "all":
                for fac in raw_factors.split(","):
                    f_id = fac.strip()
                    if f_id and f_id not in requested_inst_ids:
                        requested_inst_ids.append(f_id)
            else:
                available_ids = {inst.id for inst in provider.instruments()}
                for f_id in _DEFAULT_EXPOSURE_FACTORS:
                    if f_id in available_ids and f_id not in requested_inst_ids:
                        requested_inst_ids.append(f_id)

        if model.definition.id == "exposure_xray":
            raw_weights = params.get("weights")
            if isinstance(raw_weights, str):
                try:
                    raw_weights = json.loads(raw_weights)
                except json.JSONDecodeError as exc:
                    raise ApiError(400, "invalid_params", "weights must be a JSON object") from exc
                params = {**params, "weights": raw_weights}
            raw_groups = params.get("groups")
            if isinstance(raw_groups, str) and raw_groups.strip():
                try:
                    raw_groups = json.loads(raw_groups)
                except json.JSONDecodeError as exc:
                    raise ApiError(400, "invalid_params", "groups must be a JSON object") from exc
                params = {**params, "groups": raw_groups}
            if isinstance(raw_weights, dict):
                for asset_id in raw_weights:
                    a_id = str(asset_id).strip()
                    if a_id and a_id not in requested_inst_ids:
                        requested_inst_ids.append(a_id)
            for fac in str(params.get("factors", "")).split(","):
                f_id = fac.strip()
                if f_id and f_id not in requested_inst_ids:
                    requested_inst_ids.append(f_id)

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
                raise ObservationShortfall(f"Instrument '{inst_id}' has no observations in the requested range",
                                           0, model.min_obs)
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
            raise ObservationShortfall(f"Study requires at least {model.min_obs} aligned observations",
                                       0 if common_index is None else len(common_index), model.min_obs)

        common_index = common_index.sort_values()
        stationarity_levels = model.definition.id in {"adf", "kpss"} and params["transform"] == "level"
        use_levels = model.definition.id in _LEVEL_REGRESSION_STUDY_IDS or stationarity_levels
        transformed: dict[str, pd.Series] = {}
        metadata = {}
        innovation_caps: dict[str, int] = {}
        for inst_id, (inst, raw_series, pd_series) in raw_by_id.items():
            aligned_levels = pd_series.reindex(common_index)
            field = raw_series.field
            if use_levels:
                if stationarity_levels or field == "yield" or (aligned_levels <= 0).any():
                    transformed[inst_id] = aligned_levels
                    description, unit = "level", "%" if field == "yield" else "native"
                else:
                    transformed[inst_id] = np.log(aligned_levels)
                    description, unit = "log level", "log"
                innovation_caps[inst_id] = 0
            else:
                change = series_change(aligned_levels, field)
                if model.definition.id in _RAW_RETURN_STUDY_IDS:
                    transformed[inst_id], innovation_caps[inst_id] = change, 0
                else:
                    transformed[inst_id], innovation_caps[inst_id] = winsorize_innovations(change)
                description, unit = change_description(field), change_unit(field)
            metadata[inst_id] = {"label": f"{inst.name}, {description}", "unit": unit}

        frame = pd.DataFrame(transformed).replace([np.inf, -np.inf], np.nan).dropna()
        ts_start = pd.Timestamp(start_dt)
        ts_end = pd.Timestamp(end_dt)
        frame = frame.loc[ts_start:ts_end]

        if len(frame) < model.min_obs:
            raise ObservationShortfall(f"Study requires at least {model.min_obs} aligned observations",
                                       len(frame), model.min_obs)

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
            transform_desc = metadata[inst_id]["label"].removeprefix(f"{inst.name}, ")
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
            series_metadata=metadata,
        )

    def _run_onchain_screen(
        self,
        provider: DataProvider,
        *,
        raw_params: dict[str, Any] | None,
        raw_range: dict[str, Any] | None,
    ) -> StudyResult:
        if raw_params is not None and not isinstance(raw_params, dict):
            raise ApiError(400, "invalid_params", "Field 'params' must be an object")
        p = dict(raw_params or {})

        def _opt_float(*keys: str) -> float | None:
            for k in keys:
                if k in p and p[k] is not None and p[k] != "":
                    try:
                        v = float(p[k])
                    except (TypeError, ValueError) as exc:
                        raise ApiError(400, "invalid_params", f"Parameter {k!r} must be numeric") from exc
                    if v < 0.0:
                        raise ApiError(400, "invalid_params", f"Parameter {k!r} must be >= 0")
                    return v
            return None

        raw_preset = p.get("quoteTokenPreset", p.get("quote_token_preset"))
        preset_str = str(raw_preset).strip() if raw_preset is not None else ""
        preset = None if preset_str in ("", "any", "none", "null") else preset_str

        min_liq = _opt_float("minLiquidityUsd", "min_liquidity_usd")
        min_age = _opt_float("minAgeHours", "min_age_hours")
        max_t10 = _opt_float("maxTop10Pct", "max_top10_pct")
        if min_age == 0.0:
            min_age = None
        if max_t10 == 0.0:
            max_t10 = None

        raw_excl = p.get("excludeHoneypots", p.get("exclude_honeypots", True))
        if isinstance(raw_excl, bool):
            exclude_hp = raw_excl
        else:
            exclude_hp = str(raw_excl).strip().lower() not in ("false", "0", "no")

        range_override: Range | None = None
        if isinstance(raw_range, dict) and raw_range.get("from") and raw_range.get("to"):
            s_dt = parse_query_timestamp(str(raw_range["from"]), is_end=False)
            e_dt = parse_query_timestamp(str(raw_range["to"]), is_end=True)
            if s_dt is not None and e_dt is not None:
                if s_dt > e_dt:
                    raise ApiError(400, "invalid_range", "range.from must be <= range.to")
                range_override = Range(from_=format_iso_utc(s_dt), to=format_iso_utc(e_dt))

        effective_min_liq = min_liq if min_liq is not None else (0.0 if preset else 10_000.0)
        cache_key = json.dumps(
            {
                "fixture": provider.fixture_mode,
                "studyId": "onchain_screen",
                "snapshot": getattr(provider, "snapshot_hash", provider.snapshot_tags().get("snapshotAt")),
                "minLiq": effective_min_liq,
                "minAge": min_age,
                "maxT10": max_t10,
                "exclHp": exclude_hp,
                "preset": preset,
                "range": range_override.model_dump(by_alias=True) if range_override else None,
            },
            sort_keys=True,
        )
        with self._lock:
            cached = self._cache.get(cache_key)
            if cached is not None:
                return cached.model_copy(deep=True)

        result = provider.screen_onchain(
            min_liquidity_usd=effective_min_liq,
            min_age_hours=min_age,
            max_top10_pct=max_t10,
            exclude_honeypots=exclude_hp,
            quote_token_preset=preset,
        )
        if range_override is not None:
            result = result.model_copy(update={"range": range_override})

        with self._lock:
            if len(self._cache) >= self._max_cache_entries:
                self._cache.pop(next(iter(self._cache)), None)
            self._cache[cache_key] = result.model_copy(deep=True)
        return result


_EVALUATOR = StudyEvaluator()


def get_study_evaluator() -> StudyEvaluator:
    return _EVALUATOR

