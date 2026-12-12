from dataclasses import replace
from time import perf_counter

import numpy as np
import pandas as pd
import pytest
import statsmodels.api as sm
from lattice_contracts.models import StudyResult
from scipy.stats import percentileofscore
from statsmodels.stats.multitest import multipletests

from lattice_quant.registry import get


def sample(context):
    rng = np.random.default_rng(137)
    index = pd.bdate_range("2024-01-01", periods=520, tz="UTC")
    driver = pd.Series(rng.normal(size=len(index)), index=index)
    inputs = {"rates": driver, "btc": 0.3 * driver + rng.normal(size=len(index))}
    for i in range(16):
        inputs[f"asset-{i:02}"] = (i / 20) * driver + rng.normal(size=len(index))
    return replace(context, inputs=inputs, params={"driver": "rates"},
                   range_from=index[0].isoformat(), range_to=(index[-1] + pd.Timedelta(days=1)).isoformat())


def rows(result):
    table = result.payload.data
    return [dict(zip(table["columns"], row, strict=True)) for row in table["rows"]]


def test_compass_universe_reference_and_runtime(context):
    ctx = sample(context)
    start = perf_counter()
    result = get("compass").run(ctx)
    assert perf_counter() - start < 2
    assert result.provenance == ctx.provenance
    assert result.params["label"] == "Market compass"
    assert StudyResult.model_validate_json(result.model_dump_json(by_alias=True)) == result
    table = rows(result)
    assert len(table) == 17 * 3 * 3
    for offset in [0, 15, 30]:
        for size in [30, 60, 120]:
            group = [row for row in table if (row["offsetDays"], row["window"]) == (offset, size)]
            assert len(group) == 17
            by_asset = {row["asset"]: row for row in group}
            row = by_asset["asset-05"]
            cutoff = pd.Timestamp(ctx.range_to) - pd.Timedelta(days=offset)
            prices = pd.DataFrame(ctx.inputs).loc[:cutoff]
            selected = prices.iloc[-size:]
            lags = int(np.floor(4 * (size / 100) ** (2 / 9)))
            fit = sm.OLS(selected["asset-05"], sm.add_constant(selected.rates)).fit(
                cov_type="HAC", cov_kwds={"maxlags": lags, "use_correction": True}, use_t=False)
            assert pd.Timestamp(row["asOf"]) == cutoff
            assert row["betaAsOf"] == selected.index[-1].isoformat()
            assert row["beta"] == pytest.approx(fit.params.iloc[1])
            np.testing.assert_allclose([row["betaLo"], row["betaHi"]], fit.conf_int().iloc[1])
            assert row["betaP"] == pytest.approx(fit.pvalues.iloc[1])
            assert row["correlation"] == pytest.approx(selected["asset-05"].corr(selected.btc))
            assert by_asset["btc"]["correlation"] == 1
            assert by_asset["btc"]["corrQ"] is None
            vols = prices["asset-05"].rolling(size).std().dropna().iloc[-253:]
            assert row["volatilityPercentile"] == pytest.approx(
                percentileofscore(vols.iloc[:-1], vols.iloc[-1], kind="weak"))
            for prefix in ["beta", "corr"]:
                expected = multipletests([1 if r[prefix + "P"] is None else r[prefix + "P"]
                                          for r in group], method="fdr_bh")[1]
                for item, q in zip(group, expected, strict=True):
                    if item[prefix + "P"] is not None:
                        assert item[prefix + "Q"] == pytest.approx(q)


def test_compass_missing_assets_and_trails_are_causal(context):
    ctx = sample(context)
    ctx = replace(ctx, params={**ctx.params, "series": "asset-00,asset-01,missing", "window": 30})
    inputs = dict(ctx.inputs)
    inputs["asset-01"] = inputs["asset-01"].iloc[-42:]
    ctx = replace(ctx, inputs=inputs)
    original = rows(get("compass").run(ctx))
    cutoff = pd.Timestamp(ctx.range_to) - pd.Timedelta(days=15)
    changed = {name: series.copy() for name, series in ctx.inputs.items()}
    changed["asset-00"].loc[lambda s: s.index > cutoff] += 100
    changed_rows = rows(get("compass").run(replace(ctx, inputs=changed)))
    assert [r for r in original if r["offsetDays"] >= 15] == [r for r in changed_rows if r["offsetDays"] >= 15]
    assert any(r["beta"] is None for r in original if r["asset"] == "asset-01")
    assert all(r["beta"] is None and r["volatilityPercentile"] is None for r in original if r["asset"] == "missing")
    current = [r for r in original if r["offsetDays"] == 0]
    expected = multipletests([r["betaP"] if r["betaP"] is not None else 1 for r in current],
                             method="fdr_bh")[1]
    assert current[0]["betaQ"] == pytest.approx(expected[0])
