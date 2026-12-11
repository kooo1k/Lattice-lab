"""Validation shared by models; never silently clean or realign input data."""
from collections.abc import Mapping

import numpy as np
import pandas as pd


def aligned_frame(inputs: Mapping[str, pd.Series], min_obs: int = 30) -> pd.DataFrame:
    if not inputs:
        raise ValueError("at least one input series is required")
    first = next(iter(inputs.values())).index
    for name, series in inputs.items():
        index = series.index
        if not isinstance(index, pd.DatetimeIndex) or index.tz is None:
            raise ValueError(f"{name}: timestamps must be timezone-aware UTC")
        if str(index.tz) != "UTC":
            raise ValueError(f"{name}: timestamps must be UTC")
        if index.hasnans or not index.is_unique or not index.is_monotonic_increasing:
            raise ValueError(f"{name}: timestamps must be unique, ordered and nonmissing")
        if not index.equals(first):
            raise ValueError("input series must already be aligned")
        if not pd.api.types.is_numeric_dtype(series) or not np.isfinite(series).all():
            raise ValueError(f"{name}: values must be finite numeric observations")
    if len(first) < min_obs:
        raise ValueError(f"insufficient_data: at least {min_obs} observations required")
    return pd.DataFrame(inputs).astype(float)


def positive_integer(value: object, name: str, minimum: int = 1) -> int:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise TypeError(f"{name} must be an integer >= {minimum}")
    if not np.isfinite(value) or int(value) != value or value < minimum:
        raise ValueError(f"{name} must be an integer >= {minimum}")
    return int(value)
