"""Point-in-time inputs for the regression workbench."""
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
import json
from typing import Any

import numpy as np
import pandas as pd
from lattice_contracts.models import CleaningStep, Provenance, Series
from lattice_data.adapters.fred import FredAdapter
from lattice_data.fred_client import FredAPIError
from lattice_data.monday_open import NY_TZ, extract_monday_open_windows
from lattice_data.storage import default_field_for_instrument
from lattice_quant.registry import ModelContext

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
    weekly: bool = False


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
                records[preopen] = last / first - 1
    return pd.Series(records, index=pd.DatetimeIndex(records, tz="UTC"), dtype=float)


def fred_changes(provider: DataProvider, key: str, start: datetime, end: datetime, *,
                 friday_only: bool = False) -> InputSeries | None:
    instrument, adapter = provider.resolve_instrument(key)
    if not isinstance(adapter, FredAdapter):
        return None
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
        if instrument.asset_class in {"rate", "liquidity"}:
            change = current.value - previous.value
        elif previous.value > 0:
            change = current.value / previous.value - 1
        else:
            continue
        records[release] = change
    values = pd.Series(records, index=pd.DatetimeIndex(records, tz="UTC"), dtype=float).sort_index()
    provenance = Provenance(source="fred", endpoint="/fred/series/observations",
                            fetched_at=fetched_at, as_of=values.index[-1].isoformat() if len(values) else fetched_at,
                            sample=provider.fixture_mode)
    description = ("Friday US 10Y real yield change from the prior observed session, in percentage points, "
                   "available only when both initial releases are known by the outcome cutoff"
                   if friday_only else f"{key} change timestamped at its initial public release")
    return InputSeries(values, provenance, description, weekly=friday_only)


def daily_changes(provider: DataProvider, key: str, start: datetime, end: datetime) -> InputSeries:
    fred = fred_changes(provider, key, start, end)
    if fred is not None:
        return fred
    inst, _ = provider.resolve_instrument(key)
    raw = provider.load_or_fetch_series(key, field=default_field_for_instrument(inst), freq="1d",
                                         start=start, end=end, fill_gaps=False, observed_only=True)
    prices = _series(raw)
    changes = (prices / prices.shift().where(prices.shift() > 0) - 1).dropna()
    return InputSeries(changes, raw.provenance, f"{key} simple change ending at the observed timestamp")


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


def build_model_context(provider: DataProvider, params: dict[str, Any], start: datetime,
                        end: datetime, range_from: str, range_to: str) -> ModelContext:
    y_name = params["y"]
    if not isinstance(y_name, str):
        raise ApiError(400, "invalid_params", "y must name a series")
    y_key = _canonical(y_name)
    terms, sources, uses_regime = _terms(params, y_key)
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
        if key in WEEKEND_COINS:
            raw = prices(WEEKEND_COINS[key])
            return InputSeries(_weekend_prices(_series(raw)), raw.provenance,
                               f"{key} hourly return from Friday 16:00 to Monday 08:00 ET", weekly=True)
        if key == "us10y_real_friday_change":
            friday = fred_changes(provider, "us10y_real", start - timedelta(days=14), end, friday_only=True)
            if friday is None:
                raise ApiError(503, "source_unavailable", "The Friday real-yield change needs FRED release timestamps")
            return friday
        if key.endswith(("_monday_gap", "_weekend_move")):
            asset = key.removesuffix("_monday_gap").removesuffix("_weekend_move")
            inst, _ = provider.resolve_instrument(asset)
            if inst.asset_class != "tokenized_stock":
                raise ApiError(400, "invalid_params", f"Unsupported weekend series {key!r}")
            raw = prices(asset)
            if asset not in windows_by_asset:
                windows_by_asset[asset] = extract_monday_open_windows(raw)
            gap = key.endswith("_monday_gap")
            stamps = [w.monday_open_at if gap else w.weekend_close_at for w in windows_by_asset[asset]]
            values = [w.monday_gap if gap else w.weekend_return for w in windows_by_asset[asset]]
            return InputSeries(pd.Series(values, index=pd.to_datetime(stamps, utc=True), dtype=float),
                               raw.provenance, f"{key} from DA-28 tokenized prices and its 09:35 ET opening target",
                               weekly=True)
        if key not in daily:
            daily[key] = daily_changes(provider, key, start - timedelta(days=14), end)
        return daily[key]

    outcome = load(y_key)
    y = outcome.values.loc[pd.Timestamp(start):pd.Timestamp(end)]
    dates = y.index
    if y_key.endswith("_monday_gap"):
        asset = y_key.removesuffix("_monday_gap")
        windows = {pd.Timestamp(w.monday_open_at): w for w in windows_by_asset[asset]}
        cutoffs = pd.DatetimeIndex([_stamp(t.tz_convert(NY_TZ).date(), time(9, 30)) for t in dates], tz="UTC")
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
        source = load(key)
        frame[name] = _align(source, dates, cutoffs)
        loaded[name] = source
    frame = frame.dropna()
    if len(frame) < 12:
        raise ApiError(422, "insufficient_data",
                       f"Model fit needs at least 12 causally aligned outcomes; {len(frame)} available.")
    provenance = []
    for name, source in loaded.items():
        prov = source.provenance.model_copy(deep=True)
        detail = (f"{source.description}. Aligned {name} to {len(frame)} outcome dates using only "
                  f"observations known by the cutoff. Excluded {len(y) - len(frame)} incomplete outcome dates.")
        prov.cleaning.append(CleaningStep(kind="calendar_align", count=len(frame), detail=detail))
        provenance.append(prov)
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
    return ModelContext(inputs, params, range_from, range_to, provenance)
