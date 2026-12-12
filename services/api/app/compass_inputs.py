"""Bulk input loading for one dated universe compass."""
from concurrent.futures import ThreadPoolExecutor
from contextvars import copy_context
from datetime import datetime, timedelta
from typing import Any

import pandas as pd
from lattice_contracts.models import CleaningStep
from lattice_quant.registry import ModelContext

from app.model_inputs import InputSeries, daily_changes
from app.provider import ApiError, DataProvider


ASSET_CLASSES = {"crypto", "solana_token", "tokenized_stock", "tokenized_commodity"}


def normalize_compass(provider: DataProvider, params: dict[str, Any]) -> dict[str, Any]:
    driver = str(params["driver"]).strip()
    btc = str(params["btc"]).strip()
    for reference in (driver, btc):
        provider.resolve_instrument(reference)
    selection = params["series"]
    if selection == "all":
        names = [inst.id for inst in provider.instruments() if inst.asset_class in ASSET_CLASSES]
    else:
        names = [name.strip() for name in str(selection).split(",")]
    if not names or not all(names) or len(names) != len(set(names)):
        raise ApiError(400, "invalid_params", "Compass series must name distinct assets")
    for name in names:
        provider.resolve_instrument(name)
    try:
        values = [float(value.strip().lower().removesuffix("d")) for value in str(params["window"]).split(",")]
        if not all(value.is_integer() and value >= 3 for value in values) or len(values) != len(set(values)):
            raise ValueError
    except ValueError as exc:
        raise ApiError(400, "invalid_params", "Compass windows must be distinct integer counts of at least 3") from exc
    return {"driver": driver, "btc": btc, "series": ",".join(sorted(names)),
            "window": ",".join(str(int(value)) for value in sorted(values))}


def build_compass_context(provider: DataProvider, params: dict[str, Any], start: datetime,
                          end: datetime, range_from: str, range_to: str) -> ModelContext:
    members = params["series"].split(",")
    controls = {params["driver"], params["btc"]}
    keys = list(dict.fromkeys([params["driver"], params["btc"], *members]))

    def load(key: str) -> InputSeries | None:
        try:
            return daily_changes(provider, key, start - timedelta(days=14), end)
        except ApiError as exc:
            if exc.status_code == 404 and key not in controls:
                return None
            raise

    inputs, provenance, metadata = {}, [], {}
    with ThreadPoolExecutor(max_workers=min(len(keys), 8)) as executor:
        futures = [executor.submit(copy_context().run, load, key) for key in keys]
        for key, future in zip(keys, futures, strict=True):
            loaded = future.result()
            if loaded is None:
                continue
            dates = loaded.values.index.ceil("D")
            returns = loaded.values.set_axis(dates)
            returns = returns.loc[~dates.duplicated(keep="last")]
            returns = returns.loc[pd.Timestamp(start):pd.Timestamp(end)]
            inputs[key] = returns
            metadata[key] = {"label": loaded.label, "unit": loaded.unit}
            if len(returns):
                prov = loaded.provenance.model_copy(deep=True)
                prov.cleaning.append(CleaningStep(kind="calendar_align", count=len(returns),
                                                  detail=f"{loaded.description}. Available at the first UTC day "
                                                         "boundary at or after the source timestamp."))
                provenance.append(prov)
    return ModelContext(inputs, params, range_from, range_to, provenance, metadata)
