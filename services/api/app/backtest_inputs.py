"""Build pre-entry signals and observed execution intervals for the backtest."""
from datetime import datetime, time, timedelta
from typing import Any

import numpy as np
import pandas as pd
from lattice_contracts.models import CleaningStep, Provenance
from lattice_data.monday_open import NY_TZ, extract_monday_open_windows
from lattice_data.storage import default_field_for_instrument
from lattice_quant.registry import ModelContext
from lattice_quant.helpers import ObservationShortfall
from lattice_quant.weekend_gap import detected_weekend_break

from app.model_inputs import _series, _stamp, daily_changes
from app.pool_inputs import _mint, execution_inputs
from app.provider import ApiError, DataProvider


def _frames(provider: DataProvider, key: str, x: str, start: datetime, end: datetime):
    weekly = key.endswith("_monday_gap")
    asset = key.removesuffix("_monday_gap") if weekly else key
    instrument, _ = provider.resolve_instrument(asset)
    if default_field_for_instrument(instrument) != "price" or (weekly and instrument.asset_class != "tokenized_stock"):
        raise ApiError(400, "invalid_params", "Backtest outcome must name an asset with tradable price observations")
    raw = provider.load_or_fetch_series(asset, field="price", freq="1h" if weekly else "1d", start=start,
                                        end=end, observed_only=True, fill_gaps=False)
    prices = _series(raw)
    if prices.index.has_duplicates or (prices <= 0).any():
        raise ApiError(400, "invalid_params", "Backtest requires positive prices at unique observed times")
    provenance = [raw.provenance]
    rows = []
    weekend_break = None
    if weekly:
        windows = extract_monday_open_windows(raw)
        weekend_break = detected_weekend_break(windows)
        for window in windows:
            exit_at = pd.Timestamp(window.monday_open_at)
            cutoff = _stamp(exit_at.tz_convert(NY_TZ).date(), time(8))
            after = prices.index.searchsorted(cutoff, side="right")
            before = prices.index.searchsorted(cutoff, side="right") - 1
            if (before < 0 or after >= len(prices) or prices.index[after] >= exit_at
                    or cutoff - prices.index[before] >= pd.Timedelta(hours=1)):
                continue
            feature = 100 * np.log(prices.iloc[before] / window.friday_close)
            rows.append((prices.index[after], cutoff, exit_at, feature, window.monday_open / prices.iloc[after] - 1))
    else:
        source = daily_changes(provider, x, start - timedelta(days=14), end)
        provenance.append(source.provenance)
        signals = source.values
        entries = prices.index[:-1]
        positions = signals.index.searchsorted(entries, side="left") - 1
        for i, pos in enumerate(positions):
            if pos >= 0 and entries[i] - signals.index[pos] <= pd.Timedelta(days=7):
                rows.append((entries[i], signals.index[pos], prices.index[i + 1], signals.iloc[pos],
                             prices.iloc[i + 1] / prices.iloc[i] - 1))
    frame = pd.DataFrame(rows, columns=["entry", "signal_at", "exit_at", "signal", "gross_return"]).set_index("entry")
    if frame.empty:
        raise ObservationShortfall("No observed signal and later execution prices overlap", 0, 6)
    provenance = [source.model_copy(deep=True) for source in provenance]
    provenance[0].cleaning.append(CleaningStep(kind="calendar_align", count=len(frame), detail=(
        "Friday close to Monday 08:00 ET signal, next observed pre-open entry and 10:00 ET hourly exit."
        if weekly else "Each entry uses the latest observed signal strictly before the entry and the next observed exit."
    )))
    return frame, provenance, instrument, weekly, weekend_break


def build_backtest_context(provider: DataProvider, params: dict[str, Any], start: datetime,
                           end: datetime, range_from: str, range_to: str) -> ModelContext:
    if params.get("lookAhead") or params.get("walkForward") is False:
        raise ApiError(400, "invalid_params", "Only walk-forward backtests with inputs known before entry are supported")
    frame, provenance, asset, weekly, weekend_break = _frames(provider, str(params["y"]), str(params["x"]), start, end)
    historical = params.get("historicalCost")
    if historical is None:
        cost, sources = execution_inputs(provider, params, start, end)
    else:
        if not isinstance(historical, dict) or "fee" not in historical:
            raise ApiError(400, "invalid_params", "historicalCost requires a dated BT-04 calibration with a known fee")
        cost = {**historical, "pool": _mint(historical.get("pool"))}
        if cost["pool"] != _mint(params["pool"]):
            raise ApiError(400, "invalid_params", "Historical costs must belong to the requested pool")
        stamp = pd.Timestamp(cost.get("asOf"))
        if pd.isna(stamp) or stamp.tz is None:
            raise ApiError(400, "invalid_params", "Historical costs require a timezone-aware asOf timestamp")
        try:
            sources = [Provenance.model_validate(item) for item in params.get("costProvenance", [])]
            dates = [pd.Timestamp(source.as_of) for source in sources]
            if any(pd.isna(date) or date.tz is None for date in dates):
                raise ValueError("Provenance requires timezone-aware asOf timestamps")
        except (TypeError, ValueError) as exc:
            raise ApiError(400, "invalid_params", "Invalid historical cost provenance") from exc
        if any(date > stamp for date in dates):
            raise ApiError(400, "invalid_params", "Look-ahead: pool cost provenance is later than its calibration")
        sources.append(Provenance(source="derived", endpoint="request:historicalCost", as_of=stamp.isoformat(),
                                  fetched_at=stamp.isoformat(), sample=provider.fixture_mode))
    if asset.ids.solana_mint and cost.get("base") != asset.ids.solana_mint:
        raise ApiError(400, "invalid_params", "Pool costs must match the traded asset's Solana mint")
    model_params = {**params, "executionCost": cost, "cadence": "weekly" if weekly else "daily",
                    "weekendBreak": weekend_break}
    model_params.setdefault("trainSize", 8 if weekly else 30)
    return ModelContext({name: frame[name] for name in frame}, model_params, range_from, range_to, provenance + sources)
