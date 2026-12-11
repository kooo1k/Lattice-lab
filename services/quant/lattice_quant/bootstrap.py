"""Paired stationary bootstrap, with geometric circular blocks (Politis-Romano)."""
from collections.abc import Callable
from dataclasses import dataclass

import numpy as np
from arch.bootstrap import StationaryBootstrap
from numpy.typing import ArrayLike, NDArray

from lattice_quant.helpers import positive_integer


@dataclass(frozen=True)
class BootstrapResult:
    estimate: float
    ci: tuple[float, float]
    draws: NDArray[np.float64]


def stationary_interval(
    data: ArrayLike,
    statistic: Callable[[NDArray[np.float64]], float],
    *,
    block_size: float = 5.0,
    reps: int = 999,
    confidence: float = 0.95,
    seed: int = 0,
    vectorized_statistic: Callable[[NDArray[np.float64]], NDArray[np.float64]] | None = None,
) -> BootstrapResult:
    """Resample rows together; percentile interval, deterministic local RNG.

    Columns represent aligned variables. Nonfinite bootstrap statistics cause an
    explicit failure rather than silently discarding degenerate resamples.
    Optional vectorized_statistic accepts (reps, n, ...) and returns (reps,).
    """
    values = np.asarray(data, dtype=float)
    if values.ndim not in (1, 2) or len(values) < 3 or not np.isfinite(values).all():
        raise ValueError("bootstrap requires at least 3 finite rows in a 1D or 2D array")
    if not np.isfinite(block_size) or not 1 <= block_size <= len(values):
        raise ValueError("block_size must be between 1 and the sample size")
    reps = positive_integer(reps, "reps", 2)
    if not 0 < confidence < 1:
        raise ValueError("confidence must lie strictly between 0 and 1")
    estimate = float(statistic(values))
    bootstrap = StationaryBootstrap(block_size, values, seed=seed)
    if vectorized_statistic is None:
        draws = bootstrap.apply(statistic, reps=reps).reshape(-1)
    else:
        samples = np.stack([sample[0][0] for sample in bootstrap.bootstrap(reps)])
        draws = np.asarray(vectorized_statistic(samples), dtype=float)
        if draws.shape != (reps,):
            raise ValueError("vectorized statistic must return one value per bootstrap sample")
    if not np.isfinite(estimate) or not np.isfinite(draws).all():
        raise ValueError("statistic is undefined on the data or a bootstrap resample")
    tail = (1 - confidence) / 2
    low, high = np.quantile(draws, [tail, 1 - tail])
    return BootstrapResult(estimate, (float(low), float(high)), draws)
