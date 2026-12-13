"""Bind the public macro calendar and observed prices to the event study."""
from datetime import datetime, timedelta
from typing import Any

import pandas as pd
from lattice_contracts.models import Provenance
from lattice_quant.event_study import EVENT_NAMES, MIN_EVENTS, event_paths
from lattice_quant.registry import ModelContext

from app.provider import ApiError, DataProvider


def build_event_context(provider: DataProvider, params: dict[str, Any], start: datetime, end: datetime,
                        range_from: str, range_to: str) -> ModelContext:
    asset, _ = provider.resolve_instrument(str(params["asset"]))
    if asset.id != "btc" and asset.asset_class != "tokenized_stock":
        raise ApiError(400, "invalid_params", "Choose BTC or a tokenized stock for this study")
    window = str(params["window"])
    if window not in {"auto", "hourly", "daily"}:
        raise ApiError(400, "invalid_params", "Window must be auto, hourly or daily")
    selected = {part.strip().lower() for part in str(params["types"]).split(",")}
    if not selected or selected - EVENT_NAMES.keys():
        raise ApiError(400, "invalid_params", "Choose CPI, FOMC or payrolls")
    types = ",".join(kind for kind in EVENT_NAMES if kind in selected)
    calendar = provider.get_events(types_raw=types, from_raw=range_from, to_raw=range_to)
    historic = [event for event in calendar["events"] if not event["scheduled"]]
    events = pd.Series([event["type"] for event in historic],
                       index=pd.to_datetime([event["timestamp"] for event in historic], utc=True), dtype=str)
    sources = [Provenance.model_validate(source) for source in calendar["provenance"]]
    prices = pd.Series(dtype=float, index=pd.DatetimeIndex([], tz="UTC"))
    windows = ("hourly", "daily") if window == "auto" else (window,)
    for resolution in windows:
        source = None
        try:
            source = provider.load_or_fetch_series(
                asset.id, field="price", freq="1h" if resolution == "hourly" else "1d",
                start=start - timedelta(days=2 if resolution == "hourly" else 24), end=end,
                fill_gaps=False, observed_only=True,
            )
        except ApiError as exc:
            if exc.status_code != 404:
                raise
        points = source.points if source is not None else []
        prices = pd.Series([point[1] for point in points],
                           index=pd.to_datetime([point[0] for point in points], utc=True), dtype=float)
        if resolution == "daily" or window != "auto" or (
            len(prices) and max(map(len, event_paths(prices, events, resolution)[1].values())) >= MIN_EVENTS
        ):
            if source is not None:
                sources.insert(0, source.provenance)
            break
    return ModelContext({"prices": prices, "events": events},
                        {**params, "asset": asset.id, "types": types, "window": resolution},
                        range_from, range_to, sources,
                        {"prices": {"label": f"{asset.symbol} abnormal return", "unit": "%"}})
