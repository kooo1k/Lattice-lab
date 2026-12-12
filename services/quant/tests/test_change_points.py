from dataclasses import replace

import numpy as np
import pandas as pd
import pytest
from lattice_contracts.models import StudyResult
from statsmodels.stats.diagnostic import breaks_cusumolsresid

from lattice_quant.change_points import volatility_changes
from lattice_quant.registry import get


def test_penalized_objective_matches_exhaustive_search():
    y = np.random.default_rng(32).normal(size=90) * np.repeat([0.1, 3, 0.2], 30)
    squared = (y - y.mean()) ** 2
    signal = squared / squared.std(ddof=1)
    penalty = 2.0
    candidates = [[]] + [[i] for i in range(30, 61)] + [[30, 60]]
    def objective(breaks):
        ends = [0, *breaks, len(y)]
        return sum(((signal[a:b] - signal[a:b].mean()) ** 2).sum()
                   for a, b in zip(ends[:-1], ends[1:], strict=True)) + penalty * len(breaks)
    expected = min(candidates, key=objective)
    breaks, statistic, p = volatility_changes(y, 30, penalty, jump=1)
    assert breaks == expected
    reference = breaks_cusumolsresid(squared - squared.mean(), ddof=1)
    assert statistic == pytest.approx(reference[0])
    assert p == pytest.approx(reference[1])


def test_registry_and_range(context):
    y = pd.Series(np.random.default_rng(1).normal(size=730)
                  * np.repeat([0.2, 3], [365, 365]), index=context.inputs["y"].index)
    ctx = replace(context, inputs={"y": y})
    actual = get("volatility_change_points").run(ctx)
    assert actual.verdict == "significant"
    assert actual.payload.markers
    assert StudyResult.model_validate_json(actual.model_dump_json(by_alias=True)) == actual
    assert actual.provenance == context.provenance
    cut = replace(ctx, range_to=y.index[-100].isoformat())
    before = get("volatility_change_points").run(cut)
    changed = y.copy()
    changed.iloc[-99:] = 1000
    assert get("volatility_change_points").run(replace(cut, inputs={"y": changed})) == before


def test_invalid():
    with pytest.raises(ValueError):
        volatility_changes(np.ones(100))
    with pytest.raises(ValueError):
        volatility_changes(np.arange(100.0), penalty=-1)
