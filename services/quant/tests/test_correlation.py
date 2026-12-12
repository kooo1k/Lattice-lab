from dataclasses import replace
from time import perf_counter

import numpy as np
import pytest
from lattice_contracts.models import StudyResult
from lattice_quant.correlation import correlation_suite
from lattice_quant.registry import catalogue, get
from scipy import stats
from statsmodels.stats.multitest import multipletests


@pytest.mark.parametrize("method,reference", [("pearson", stats.pearsonr),
                                           ("spearman", stats.spearmanr),
                                           ("kendall", stats.kendalltau)])
def test_suite_scipy_reference(context, method, reference):
    x, y = context.inputs.values()
    actual = correlation_suite(x, y)[method]
    expected = reference(x, y)
    assert actual.value == pytest.approx(expected.statistic)
    assert actual.p == pytest.approx(expected.pvalue)


def test_rolling_pandas_reference(context):
    start = perf_counter()
    result = get("rolling_corr_multi").run(context)
    assert perf_counter() - start < 2
    assert StudyResult.model_validate_json(result.model_dump_json(by_alias=True)) == result
    assert result.provenance == context.provenance
    assert all(p.sample for p in result.provenance)
    assert "rolling_corr_multi" in [definition.id for definition in catalogue()]
    for line, window in zip(result.payload.lines, ["7D", "30D", "60D"], strict=True):
        expected = context.inputs["x"].rolling(window, min_periods=3).corr(context.inputs["y"]).dropna()
        np.testing.assert_allclose([p[1] for p in line.points], expected.values, atol=1e-12)
        assert [p[0] for p in line.points] == [t.isoformat() for t in expected.index]
    np.testing.assert_allclose([s.q for s in result.stats],
                               multipletests([s.p for s in result.stats], method="fdr_bh")[1])
    assert all(s.ci is not None and s.p is not None for s in result.stats)


def test_range_and_numeric_window(context):
    ctx = replace(context, params={"window": 30},
                  range_from=context.inputs["x"].index[-100].isoformat())
    result = get("rolling_corr_multi").run(ctx)
    assert len(result.payload.lines[0].points) == 71
    assert result.range.from_ == ctx.range_from


def test_constant_rejected(context):
    with pytest.raises(ValueError):
        correlation_suite(np.ones(30), np.arange(30))
    with pytest.raises(ValueError):
        get("rolling_corr_multi").run(replace(context, inputs={
            "x": context.inputs["x"] * 0, "y": context.inputs["y"]}))


def test_instrument_mapping_and_no_future_leak(context):
    inputs = {"factor": context.inputs["x"], "asset": context.inputs["y"]}
    params = {"x": "factor", "y": "asset", "window": 30}
    cut = context.inputs["x"].index[-100].isoformat()
    ctx = replace(context, inputs=inputs, params=params, range_to=cut)
    before = get("rolling_corr_multi").run(ctx)
    changed = {key: series.copy() for key, series in inputs.items()}
    changed["asset"].iloc[-99:] = 100000
    after = get("rolling_corr_multi").run(replace(ctx, inputs=changed))
    assert before == after
    assert {name: before.params[name] for name in params} == params
    assert before.payload.title == before.params["label"] == "Rolling correlation, 30 observations"
