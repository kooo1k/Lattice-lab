"""Resolve formula references through the observed series catalogue."""

from datetime import datetime, timedelta

import pandas as pd
from lattice_contracts.models import CleaningStep
from lattice_data.cleaning import causal_utc_day
from lattice_data.storage import default_field_for_instrument

from lattice_quant.formula import parse
from lattice_quant.registry import ModelContext
from lattice_quant.series_units import change_description, change_unit

from app.model_inputs import daily_changes, is_derived_input, load_derived_input
from app.provider import ApiError, DataProvider


def build_formula_context(provider: DataProvider, params: dict, start: datetime, end: datetime,
                          range_from: str, range_to: str) -> ModelContext:
    try:
        tree = parse(params["expression"])
    except ValueError as exc:
        raise ApiError(400, "invalid_params", str(exc)) from exc
    history = start - timedelta(days=min(3650, 45 + 7 * tree.lookback()))
    sources, provenance, metadata = {}, [], {}
    for name in sorted(tree.references()):
        if is_derived_input(name):
            source = load_derived_input(provider, name, history, end)
            values, prov, label, unit, detail = (
                source.values, source.provenance, source.label, source.unit, source.description)
        else:
            suffix = next((suffix for suffix in ("_ret", "_change", "_price") if name.endswith(suffix)), "")
            asset = name.removesuffix(suffix) if suffix else name
            instrument, _ = provider.resolve_instrument(asset)
            field = default_field_for_instrument(instrument)
            if suffix in {"_ret", "_price"} and field != "price":
                raise ApiError(400, "invalid_params", f"{name} requires a market price series.")
            if suffix in {"_ret", "_change"}:
                source = daily_changes(provider, asset, history, end)
                values, prov, label, unit = source.values, source.provenance, source.label, change_unit(field)
                detail = f"{instrument.name}: {change_description(field)} from observed values."
            else:
                observed = provider.load_or_fetch_series(
                    asset, field=field, freq="1d", start=history, end=end, fill_gaps=False, observed_only=True)
                values = pd.Series([value for _, value in observed.points],
                                   index=pd.to_datetime([stamp for stamp, _ in observed.points], utc=True), dtype=float)
                prov, label = observed.provenance, instrument.name
                unit = {"price": "USD", "yield": "%"}.get(field, f"{asset} level")
                detail = f"{instrument.name}: observed {field} values."
            values.index = pd.DatetimeIndex([causal_utc_day(stamp) for stamp in values.index], tz="UTC")
            values = values[~values.index.duplicated(keep="last")]
        values = values.sort_index().loc[:end]
        sources[name] = values
        metadata[name] = {"label": label, "unit": unit}
        copy = prov.model_copy(deep=True)
        copy.cleaning.append(CleaningStep(kind="calendar_align", count=len(values), detail=detail))
        provenance.append(copy)
    return ModelContext(sources, params, range_from, range_to, provenance, metadata)
