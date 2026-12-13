from dataclasses import replace

import numpy as np
import pandas as pd
import pytest
from scipy import stats
from statsmodels.stats.multitest import multipletests

from lattice_quant.event_study import MIN_EVENTS
from lattice_quant.helpers import ObservationShortfall
from lattice_quant.registry import get


def test_event_returns_intervals_and_multiple_testing_against_reference(context):
    days = 510
    dates = pd.date_range("2024-01-01", periods=days, tz="UTC")
    changes = np.random.default_rng(18).normal(0, .18, days)
    starts = np.arange(30, 480, 15)
    types = list(("cpi", "fomc", "payrolls")) * 10
    changes[starts[::3] + 1] += .7
    prices = pd.Series(100 * np.exp(np.cumsum(changes) / 100), index=dates)
    events = pd.Series(types, index=dates[starts] + pd.Timedelta(hours=14))
    ctx = replace(context, inputs={"prices": prices, "events": events},
                  params={"asset": "btc", "window": "daily", "types": "cpi,fomc,payrolls"})
    result = get("event_study").run(ctx)
    rows = result.payload.data["events"]
    ps = []
    for row in rows:
        values = []
        for anchor in starts[np.asarray(types) == row["type"]]:
            baseline = np.mean(changes[anchor - 20:anchor])
            returns = changes[anchor:anchor + 4] - baseline
            values.append(returns.sum())
        reference = stats.ttest_1samp(values, 0)
        ps.append(reference.pvalue)
        assert row["n"] == 10
        assert row["path"][0]["cumulative"] == 0
        estimate = row["cumulative"]
        assert estimate["estimate"] == pytest.approx(np.mean(values))
        assert (estimate["ciLow"], estimate["ciHigh"]) == pytest.approx(reference.confidence_interval())
    assert [row["cumulative"]["q"] for row in rows] == pytest.approx(multipletests(ps, method="fdr_bh")[1])
    assert result.verdict == "significant"
    assert result.payload.data["evidenceNote"]["minimumDetectableEffect"] > 0
    with pytest.raises(ObservationShortfall) as error:
        get("event_study").run(replace(ctx, inputs={"prices": prices, "events": events.iloc[:5]}))
    assert error.value.minimum == MIN_EVENTS and error.value.count == 2
