from dataclasses import replace

import numpy as np
import pandas as pd
import pytest
import statsmodels.api as sm
from lattice_contracts.models import StudyResult
from lattice_quant.breaks import regression_breaks
from lattice_quant.registry import get
from statsmodels.stats.diagnostic import breaks_cusumolsresid


def test_dynamic_program_matches_exhaustive_ols():
    rng = np.random.default_rng(9)
    x = rng.normal(size=90)
    y = 0.7 * x + rng.normal(scale=0.2, size=90)
    y[45:] += 3
    design = sm.add_constant(x)
    scores = []
    for split in range(20, 71):
        scores.append((sm.OLS(y[:split], design[:split]).fit().ssr
                       + sm.OLS(y[split:], design[split:]).fit().ssr, split))
    expected_rss, expected_split = min(scores)
    actual = regression_breaks(np.column_stack([x, y]), 1, 20, 1)
    assert actual.breakpoints == [expected_split]
    assert actual.rss == pytest.approx(expected_rss)
    statistic, p, _ = breaks_cusumolsresid(sm.OLS(y, design).fit().resid, ddof=2)
    assert actual.statistic == pytest.approx(statistic)
    assert actual.p == pytest.approx(p)
    assert actual.p < 0.05


def test_multiple_breaks_exhaustive_reference():
    rng = np.random.default_rng(91)
    x = rng.normal(size=60)
    y = x + np.repeat([0, 4, -3], 20) + rng.normal(scale=0.2, size=60)
    design = sm.add_constant(x)
    scores = []
    for a in range(15, 31):
        for b in range(a + 15, 46):
            rss = sum(sm.OLS(y[s:e], design[s:e]).fit().ssr
                      for s, e in [(0, a), (a, b), (b, 60)])
            scores.append((rss, a, b))
    rss, a, b = min(scores)
    actual = regression_breaks(np.column_stack([x, y]), 2, 15, 1)
    assert actual.breakpoints == [a, b]
    assert actual.rss == pytest.approx(rss)


def test_registered_test_and_markers(context):
    y = context.inputs["y"].copy()
    y.iloc[365:] += 4
    ctx = replace(context, inputs={"x": context.inputs["x"], "y": y})
    tested = get("structural_break_test").run(ctx)
    overlay = get("structural_breaks").run(ctx)
    assert tested.verdict == "significant"
    assert overlay.payload.markers[0].t == pd.Timestamp(y.index[365]).isoformat()
    for actual in [tested, overlay]:
        assert StudyResult.model_validate_json(actual.model_dump_json(by_alias=True)) == actual
        assert actual.provenance == ctx.provenance


def test_insufficient_and_degenerate():
    with pytest.raises(ValueError):
        regression_breaks(np.ones((30, 2)))
    with pytest.raises(ValueError):
        regression_breaks(np.ones((90, 2)))
