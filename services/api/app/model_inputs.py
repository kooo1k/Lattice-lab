"""Point-in-time inputs for the regression workbench."""
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
import json
from collections.abc import Callable
from typing import Any

import numpy as np
import pandas as pd
from lattice_contracts.models import CleaningStep, Provenance, Series
from lattice_data.adapters.fred import FredAdapter
from lattice_data.fred_client import FredAPIError
from lattice_data.monday_open import NY_TZ, extract_monday_open_windows
from lattice_data.storage import default_field_for_instrument
from lattice_quant.registry import ModelContext
from lattice_quant.formula import formula_values, parse
from lattice_quant.helpers import ObservationShortfall
from lattice_quant.series_units import change_description, change_unit, percent_log_return, period_change, series_change

from app.provider import ApiError, DataProvider


WEEKEND_COINS = {"btc_weekend_move": "btc", "sol_weekend_move": "sol"}
ALIASES = {
    "nvda_monday_gap": "nvdax_monday_gap",
    "nvda monday gap": "nvdax_monday_gap",
    "nvdax weekend move": "nvdax_weekend_move",
    "sol weekend move": "sol_weekend_move",
    "btc weekend move": "btc_weekend_move",
    "us 10y real yield, friday change": "us10y_real_friday_change",
}


@dataclass(frozen=True)
class InputSeries:
    values: pd.Series
    provenance: Provenance
    description: str
    label: str
    unit: str
    weekly: bool = False
    extra_provenance: tuple[Provenance, ...] = ()


def _canonical(key: str) -> str:
    normalized = key.strip().lower()
    return ALIASES.get(normalized, normalized)


def _series(raw: Series) -> pd.Series:
    return pd.Series([value for _, value in raw.points],
                     index=pd.to_datetime([stamp for stamp, _ in raw.points], utc=True),
                     dtype=float).sort_index()


def _stamp(day: date, clock: time) -> pd.Timestamp:
    return pd.Timestamp(datetime.combine(day, clock, tzinfo=NY_TZ)).tz_convert("UTC")


def _monday(stamp: pd.Timestamp) -> date:
    day = stamp.tz_convert(NY_TZ).date()
    return day - timedelta(days=day.weekday())


def _weekend_prices(prices: pd.Series) -> pd.Series:
    """Use the last observation within one hour before or at each ET anchor."""
    records = {}
    if len(prices):
        for monday in pd.date_range(_monday(prices.index[0]), _monday(prices.index[-1]), freq="W-MON"):
            friday = monday.date() - timedelta(days=3)
            close = _stamp(friday, time(16))
            preopen = _stamp(monday.date(), time(8))
            positions = prices.index.get_indexer([close, preopen], method="pad")
            if (min(positions) < 0
                    or any(anchor - prices.index[pos] >= pd.Timedelta(hours=1)
                           for anchor, pos in zip([close, preopen], positions, strict=True))):
                continue
            first, last = prices.iloc[positions]
            if first > 0 and last > 0:
                records[preopen] = period_change(last, first, "price")
    return pd.Series(records, index=pd.DatetimeIndex(records, tz="UTC"), dtype=float)


def fred_changes(provider: DataProvider, key: str, start: datetime, end: datetime, *,
                 friday_only: bool = False) -> InputSeries | None:
    instrument, adapter = provider.resolve_instrument(key)
    if not isinstance(adapter, FredAdapter):
        return None
    field = default_field_for_instrument(instrument)
    try:
        observations = adapter.fetch_observations(instrument, start, end)
    except FredAPIError as exc:
        raise ApiError(404 if exc.status_code == 404 else 502, "upstream_error", str(exc)) from exc
    fetched_at = adapter.client.last_success_at
    if fetched_at is None:
        raise ApiError(502, "upstream_error", f"No fetch timestamp available for {instrument.id}")
    records = {}
    for previous, current in zip(observations[:-1], observations[1:], strict=True):
        release = max(pd.Timestamp(previous.release_at), pd.Timestamp(current.release_at))
        if release > pd.Timestamp(end):
            continue
        if friday_only:
            observation_date = pd.Timestamp(current.observation_date).date()
            if observation_date.weekday() != 4:
                continue
            monday = observation_date + timedelta(days=3)
            release = max(release, _stamp(monday, time(8)))
            if _monday(release) != monday:
                continue
        if field != "yield" and previous.value == 0:
            continue
        records[release] = period_change(current.value, previous.value, field)
    values = pd.Series(records, index=pd.DatetimeIndex(records, tz="UTC"), dtype=float).sort_index()
    provenance = Provenance(source="fred", endpoint="/fred/series/observations",
                            fetched_at=fetched_at, as_of=values.index[-1].isoformat() if len(values) else fetched_at,
                            sample=provider.fixture_mode)
    description = ("Friday US 10Y real yield change from the prior observed session, in basis points, "
                   "available only when both initial releases are known by the outcome cutoff"
                   if friday_only else f"{key} {change_description(field)} timestamped at its initial public release")
    cadence = "Friday" if friday_only else {"reserves": "weekly", "payrolls": "monthly", "pce": "monthly"}.get(key, "daily")
    return InputSeries(values, provenance, description, f"{instrument.name}, {cadence} change",
                       change_unit(field), weekly=friday_only)


def daily_changes(provider: DataProvider, key: str, start: datetime, end: datetime) -> InputSeries:
    fred = fred_changes(provider, key, start, end)
    if fred is not None:
        return fred
    inst, _ = provider.resolve_instrument(key)
    field = default_field_for_instrument(inst)
    raw = provider.load_or_fetch_series(key, field=field, freq="1d",
                                         start=start, end=end, fill_gaps=False, observed_only=True)
    changes = series_change(_series(raw), field).dropna()
    return InputSeries(changes, raw.provenance, f"{key} {change_description(field)} ending at the observed timestamp",
                       f"{inst.name}, daily change", change_unit(field))


def is_derived_input(key: str) -> bool:
    key = _canonical(key)
    return key == "us10y_real_friday_change" or key.endswith(("_monday_gap", "_weekend_move"))


def _derived_input(provider: DataProvider, key: str, start: datetime, end: datetime,
                   prices: Callable[[str], Series], windows_by_asset: dict) -> InputSeries:
    if key in WEEKEND_COINS:
        raw = prices(WEEKEND_COINS[key])
        return InputSeries(_weekend_prices(_series(raw)), raw.provenance,
                           f"{key} percent log return from Friday 16:00 to Monday 08:00 ET",
                           f"{WEEKEND_COINS[key].upper()} weekend move", "%", weekly=True)
    if key == "us10y_real_friday_change":
        friday = fred_changes(provider, "us10y_real", start - timedelta(days=14), end, friday_only=True)
        if friday is None:
            raise ApiError(503, "source_unavailable", "The Friday real-yield change needs FRED release timestamps")
        return friday
    asset = key.removesuffix("_monday_gap").removesuffix("_weekend_move")
    inst, _ = provider.resolve_instrument(asset)
    if inst.asset_class != "tokenized_stock":
        raise ApiError(400, "invalid_params", f"Unsupported weekend series {key!r}")
    raw = prices(asset)
    if asset not in windows_by_asset:
        windows_by_asset[asset] = extract_monday_open_windows(raw)
    gap = key.endswith("_monday_gap")
    stamps = [w.monday_open_at if gap else w.weekend_close_at for w in windows_by_asset[asset]]
    values = percent_log_return([w.monday_gap if gap else w.weekend_return for w in windows_by_asset[asset]])
    label = f"{inst.symbol} {'Monday gap' if gap else 'weekend move'}"
    description = (f"{key} percent log return from the 10:00 ET hourly bar, 30 minutes after the NYSE open"
                   if gap else f"{key} percent log return from the observed tokenized prices")
    return InputSeries(pd.Series(values, index=pd.to_datetime(stamps, utc=True), dtype=float),
                       raw.provenance, description, label, "%", weekly=True)


def load_derived_input(provider: DataProvider, key: str, start: datetime, end: datetime) -> InputSeries:
    def prices(asset: str) -> Series:
        return provider.load_or_fetch_series(asset, field="price", freq="1h", start=start - timedelta(days=7),
                                             end=end, fill_gaps=False, observed_only=True)

    return _derived_input(provider, _canonical(key), start, end, prices, {})


def _terms(params: dict[str, Any], y_key: str) -> tuple[list[dict], set[str], bool]:
    raw = params["terms"]
    try:
        raw = json.loads(raw) if isinstance(raw, str) else raw
    except json.JSONDecodeError as exc:
        raise ApiError(400, "invalid_params", "terms must be a JSON list") from exc
    if not isinstance(raw, list) or not raw:
        raise ApiError(400, "invalid_params", "terms must be a nonempty list")
    terms, sources, seen = [], set(), set()
    regime = params.get("regime") != "all"
    for term in raw:
        term = {"id": term} if isinstance(term, str) else term
        if not isinstance(term, dict) or not isinstance(term.get("id"), str) or not term["id"].strip():
            raise ApiError(400, "invalid_params", "Each term needs a nonempty id")
        term_id = term["id"]
        if term_id == "stress_weekend" and "role" not in term:
            term = {**term, "role": "interaction", "label": "Stress × weekend",
                    "inputs": ["weekend", "regime:stressed"]}
        role = term.get("role", "regressor")
        if role == "regressor":
            if "formula" in term:
                if "source" in term or not isinstance(term["formula"], str):
                    raise ApiError(400, "invalid_params", "A custom term needs a formula and its own name.")
                sources.add(term_id)
                seen.add(term_id)
                terms.append({**term, "source": term_id})
                continue
            source = term.get("source", term_id)
            if term_id == "weekend" and "source" not in term and y_key.endswith("_monday_gap"):
                source = y_key.removesuffix("_monday_gap") + "_weekend_move"
            if not isinstance(source, str) or not source.strip():
                raise ApiError(400, "invalid_params", "A regressor source must be a nonempty name")
            sources.add(source)
            term = {**term, "source": source}
        elif role == "interaction":
            parts = term.get("inputs")
            if not isinstance(parts, list) or len(parts) < 2 or any(not isinstance(part, str) for part in parts):
                raise ApiError(400, "invalid_params", "Interactions need at least two input names")
            for part in parts:
                if part.startswith("regime:"):
                    regime = True
                elif part not in seen:
                    sources.add(part)
        elif role == "regime":
            regime = True
        else:
            raise ApiError(400, "invalid_params", f"Unknown term role {role!r}")
        seen.add(term_id)
        terms.append(term)
    return terms, sources, regime or params.get("regimeSource") is not None


def _align(source: InputSeries, dates: pd.DatetimeIndex, cutoffs: pd.DatetimeIndex) -> pd.Series:
    positions = source.values.index.get_indexer(cutoffs, method="pad", tolerance=pd.Timedelta(days=7))
    output = np.full(len(dates), np.nan)
    for i, pos in enumerate(positions):
        if pos >= 0 and (not source.weekly or _monday(source.values.index[pos]) == _monday(cutoffs[i])):
            output[i] = source.values.iloc[pos]
    return pd.Series(output, index=dates)


def _align_release_changes(source: InputSeries, dates: pd.DatetimeIndex, cutoffs: pd.DatetimeIndex,
                           prior_cutoff: pd.Timestamp | None) -> pd.Series:
    history = source.values
    positions = history.index.searchsorted(cutoffs, side="right")
    cumulative = np.r_[0.0, history.to_numpy().cumsum()]
    first = history.index.searchsorted(prior_cutoff, side="right") if prior_cutoff is not None else 0
    previous = np.r_[first, positions[:-1]] if len(positions) else positions
    values = cumulative[positions] - cumulative[previous]
    values[positions == 0] = np.nan
    if len(values) and (prior_cutoff is None or first == 0):
        values[0] = np.nan
    return pd.Series(values, index=dates)


def build_model_context(provider: DataProvider, params: dict[str, Any], start: datetime,
                        end: datetime, range_from: str, range_to: str) -> ModelContext:
    from app.formula_inputs import build_formula_context

    y_name = params["y"]
    if not isinstance(y_name, str):
        raise ApiError(400, "invalid_params", "y must name a series")
    y_key = _canonical(y_name)
    terms, sources, uses_regime = _terms(params, y_key)
    formulas = {term["id"]: term["formula"] for term in terms if term.get("role", "regressor") == "regressor"
                and "formula" in term}
    hourly: dict[str, Series] = {}
    daily: dict[str, InputSeries] = {}
    windows_by_asset = {}

    def prices(asset: str) -> Series:
        if asset not in hourly:
            hourly[asset] = provider.load_or_fetch_series(
                asset, field="price", freq="1h", start=start - timedelta(days=7), end=end,
                fill_gaps=False, observed_only=True,
            )
        return hourly[asset]

    def load(key: str) -> InputSeries:
        if is_derived_input(key):
            return _derived_input(provider, key, start, end, prices, windows_by_asset)
        if key not in daily:
            daily[key] = daily_changes(provider, key, start - timedelta(days=14), end)
        return daily[key]

    outcome = load(y_key)
    y = outcome.values.loc[pd.Timestamp(start):pd.Timestamp(end)]
    dates = y.index
    prior = outcome.values.index[outcome.values.index < dates[0]] if len(dates) else dates
    prior_cutoff = prior[-1] if len(prior) else None
    if y_key.endswith("_monday_gap"):
        asset = y_key.removesuffix("_monday_gap")
        windows = {pd.Timestamp(w.monday_open_at): w for w in windows_by_asset[asset]}
        cutoffs = pd.DatetimeIndex([_stamp(t.tz_convert(NY_TZ).date(), time(9, 30)) for t in dates], tz="UTC")
        if prior_cutoff is not None:
            prior_cutoff = pd.Timestamp(_stamp(prior_cutoff.tz_convert(NY_TZ).date(), time(9, 30)))
        starts = [pd.Timestamp(windows[t].friday_close_at) for t in dates]
    else:
        cutoffs = dates
        starts = list(dates)
    frame = pd.DataFrame({y_name: y}, index=dates)
    loaded = {y_name: outcome}
    for name in sorted(sources):
        key = _canonical(name)
        if key == y_key:
            raise ApiError(400, "invalid_params", "A term cannot use the outcome as its source")
        if name in formulas:
            expression = formulas[name]
            try:
                references = parse(expression).references()
                if any(_canonical(ref) in {y_key, f"{y_key}_ret", f"{y_key}_change", f"{y_key}_price"}
                       for ref in references):
                    raise ValueError("A custom regressor cannot use the outcome it is fitted to.")
                formula_start = start - timedelta(days=7)
                formula = build_formula_context(provider, {"expression": expression}, formula_start, end,
                                                formula_start.isoformat(), range_to)
                values, unit = formula_values(formula)
            except ObservationShortfall:
                raise
            except ValueError as exc:
                raise ApiError(400, "invalid_params", str(exc)) from exc
            source = InputSeries(values, formula.provenance[0], f"Custom formula: {expression}",
                                 name, unit, extra_provenance=tuple(formula.provenance[1:]))
        else:
            source = load(key)
        frame[name] = (_align_release_changes(source, dates, cutoffs, prior_cutoff) if key == "sofr"
                       else _align(source, dates, cutoffs))
        loaded[name] = source
    frame = frame.dropna()
    if len(frame) < 12:
        raise ObservationShortfall("Model fit needs at least 12 causally aligned outcomes", len(frame), 12)
    provenance = []
    for name, source in loaded.items():
        prov = source.provenance.model_copy(deep=True)
        release_detail = (" A published rate change enters once, at the first eligible outcome cutoff."
                          if name != y_name and _canonical(name) == "sofr" else "")
        detail = (f"{source.description}. Aligned {name} to {len(frame)} outcome dates using only "
                  f"observations known by the cutoff. Excluded {len(y) - len(frame)} incomplete outcome dates."
                  f"{release_detail}")
        prov.cleaning.append(CleaningStep(kind="calendar_align", count=len(frame), detail=detail))
        provenance.append(prov)
        provenance.extend(source.extra_provenance)
    inputs = {name: frame[name] for name in frame}
    params = {**params, "terms": terms}
    if uses_regime:
        key = _canonical(str(params.get("regimeSource", "btc")))
        if key == y_key or key in {_canonical(name) for name in sources}:
            raise ApiError(400, "invalid_params", "Regime source must be separate from outcome and regressors")
        history = daily_changes(provider, key, start - timedelta(days=550), end)
        regime_key = f"regime history: {key}"
        inputs[regime_key] = history.values
        inputs["regime_cutoff"] = pd.Series(starts, index=dates).loc[frame.index]
        params["regimeSource"] = regime_key
        prov = history.provenance.model_copy(deep=True)
        prov.cleaning.append(CleaningStep(kind="calendar_align", count=len(frame),
                                          detail="QE-15 uses history strictly before each target period starts."))
        provenance.append(prov)
    metadata = {name: {"label": source.label, "unit": source.unit} for name, source in loaded.items()}
    return ModelContext(inputs, params, range_from, range_to, provenance, metadata)
