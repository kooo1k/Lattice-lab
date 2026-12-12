"""Explicit evidence gates and multiple-testing correction for study families."""
from collections.abc import Sequence
from math import isfinite

import numpy as np
import pandas as pd
from lattice_contracts.models import Stat, Verdict
from statsmodels.stats.multitest import multipletests


def probability(value: float) -> float:
    if isinstance(value, bool) or not isinstance(value, (float, int, np.floating)):
        raise ValueError("p/q must be a finite probability")
    if not isfinite(value) or not 0 <= value <= 1:
        raise ValueError("p/q must be a finite probability in [0,1]")
    return float(value)


def from_q(q: float, effect_ok: bool = True) -> Verdict:
    q = probability(q)
    if not effect_ok:
        return "not_significant"
    if q < 0.05:
        return "significant"
    if q < 0.15:
        return "weak"
    return "not_significant"


def evidence_verdict(qs: Sequence[float], *, effect_ok: bool = True,
                     stable: bool = True, adequate: bool = True) -> Verdict:
    """Require all prespecified checks. Instability and inadequate data block strong claims."""
    if not qs:
        raise ValueError("at least one uncertainty measure is required")
    values = [probability(q) for q in qs]
    if not adequate:
        return "conditional"
    if not stable:
        return "unstable"
    return from_q(max(values), effect_ok)


def adjust_fdr(ps: Sequence[float]) -> np.ndarray:
    """BH correction over the complete supplied family, never just significant members."""
    values = [probability(p) for p in ps]
    return multipletests(values, method="fdr_bh")[1] if values else np.array([], dtype=float)


def grouped_fdr(ps: np.ndarray, groups: np.ndarray) -> np.ndarray:
    """Vectorized BH within integer-coded families of unequal sizes."""
    values, codes = np.asarray(ps, dtype=float), np.asarray(groups)
    if (values.ndim != 1 or values.shape != codes.shape or not np.isfinite(values).all()
            or ((values < 0) | (values > 1)).any()):
        raise ValueError("grouped BH requires aligned finite probabilities and family codes")
    if not len(values):
        return np.array([], dtype=float)
    _, codes = np.unique(codes, return_inverse=True)
    order = np.lexsort((values, codes))
    counts = np.bincount(codes)
    starts = np.cumsum(counts) - counts
    ranks = np.arange(len(values)) - np.repeat(starts, counts) + 1
    sorted_groups = codes[order]
    scaled = values[order] * counts[sorted_groups] / ranks
    # BH's reverse cumulative minimum, resetting at every family boundary.
    corrected = pd.Series(scaled[::-1]).groupby(sorted_groups[::-1], sort=False).cummin().to_numpy()[::-1]
    result = np.empty(len(values))
    result[order] = np.minimum(corrected, 1)
    return result


def correct_stats(stats: Sequence[Stat]) -> list[Stat]:
    """Return copies; descriptive statistics without p-values stay untested."""
    copies = [stat.model_copy(deep=True) for stat in stats]
    tested = [stat for stat in copies if stat.p is not None]
    for stat, q in zip(tested, adjust_fdr([s.p for s in tested]), strict=True):
        stat.q = float(q)
    return copies
