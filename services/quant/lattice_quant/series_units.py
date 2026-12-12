"""Common transformation and display units for study inputs."""
import json

import numpy as np
import pandas as pd


def change_unit(field: str) -> str:
    return "bp" if field == "yield" else "%"


def change_description(field: str) -> str:
    return {"yield": "change in basis points", "level": "percent change"}.get(field, "percent log return")


def period_change(current, previous, field: str):
    if field == "yield":
        return 100 * (current - previous)
    ratio = np.divide(current, previous)
    if field == "level":
        return 100 * (ratio - 1)
    return 100 * np.log(ratio)


def series_change(levels: pd.Series, field: str) -> pd.Series:
    if field == "price":
        levels = levels.where(levels > 0)
    previous = levels.shift()
    if field == "level":
        previous = previous.where(previous.ne(0))
    return period_change(levels, previous, field)


def percent_log_return(simple_return):
    return 100 * np.log1p(simple_return)


def encode_series_metadata(metadata) -> str:
    # StudyResult params permit strings and numbers on the frozen wire contract.
    return json.dumps(metadata, ensure_ascii=False, sort_keys=True)
