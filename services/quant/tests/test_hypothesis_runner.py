from dataclasses import replace
from pathlib import Path
import json

import numpy as np
import pandas as pd
from lattice_contracts.models import HypothesisResult, HypothesisSpec
from scipy.stats import pearsonr
from statsmodels.stats.multitest import multipletests

from lattice_quant.hypothesis_battery import choose_battery
from lattice_quant.hypothesis_runner import (
    HypothesisEvidenceResult, _lead_lag_profile, combine_battery, prepare_pair, run_hypothesis,
)


def spec(context, claim="X correlates with Y", direction="same"):
    return HypothesisSpec(claim=claim, cause={"instrument_id": "x", "transform": "return"},
                          effect={"instrument_id": "y", "transform": "return"}, direction=direction,
                          sample={"from": context.range_from, "to": context.range_to, "freq": "1d"})


def test_actual_battery_primary_bh_and_contract(context):
    ctx = replace(context, params={"inputs_transformed": True})
    actual = run_hypothesis(spec(ctx), ctx)
    assert actual.overall == "significant"
    assert actual.total == 3
    assert actual.passed == 3
    ps = [test.stats[0].p for test in actual.tests]
    np.testing.assert_allclose([test.stats[0].q for test in actual.tests], multipletests(ps, method="fdr_bh")[1])
    assert all(test.provenance == ctx.provenance for test in actual.tests)
    wire = actual.model_dump_json(by_alias=True)
    assert HypothesisEvidenceResult.model_validate_json(wire) == actual
    legacy = json.loads(wire)
    assert legacy.pop("evidenceNote") == actual.evidence_note
    assert HypothesisResult.model_validate_json(wire).model_dump(mode="json", by_alias=True) == legacy
    assert run_hypothesis(spec(ctx), ctx).id == actual.id


def test_wrong_direction_and_stability_semantics(context):
    ctx = replace(context, params={"inputs_transformed": True})
    wrong = run_hypothesis(spec(ctx, direction="opposite"), ctx)
    assert wrong.overall == "not_significant"
    assert any("requested sign" in text for text in wrong.would_change)
    assert wrong.evidence_note["directionMismatch"] is True
    assert wrong.evidence_note["additionalObservations"] is None
    strong = run_hypothesis(spec(ctx), ctx)
    tests = [test.model_copy(deep=True) for test in strong.tests]
    tests[-1].stats[0].p = 1e-8
    verdict, passed = combine_battery(spec(ctx), choose_battery(spec(ctx)), tests)
    assert verdict == "unstable"
    assert tests[-1].verdict == "unstable"
    assert passed < len(tests)


def test_missing_required_test_stays_conditional(context):
    inputs = {key: series.iloc[:40] for key, series in context.inputs.items()}
    ctx = replace(context, inputs=inputs, params={"inputs_transformed": True})
    actual = run_hypothesis(spec(ctx), ctx)
    assert actual.overall == "conditional"  # structural-break minimum is 60
    missing = next(t for t in actual.tests if not t.stats)
    assert missing.payload.kind == "lens"
    assert missing.verdict == "conditional"
    assert "not computed" in missing.payload.data["rows"][0]


def test_transforms_and_future_exclusion(context):
    positive = {key: 100 + series.cumsum() for key, series in context.inputs.items()}
    ctx = replace(context, inputs=positive)
    specification = spec(ctx)
    prepared = prepare_pair(specification, ctx)
    expected = (100 * np.log(pd.DataFrame(positive)).diff()).iloc[1:]
    pd.testing.assert_series_equal(prepared.inputs["x"], expected.x)
    cut = specification.model_copy(deep=True)
    cut.sample.to = positive["x"].index[-100].isoformat()
    before = run_hypothesis(cut, ctx)
    changed = {key: series.copy() for key, series in positive.items()}
    for series in changed.values():
        series.iloc[-99:] += 1000
    after = run_hypothesis(cut, replace(ctx, inputs=changed))
    assert after == before


def test_alpha_and_cointegration_assumption_gate(context):
    ctx = replace(context, params={"inputs_transformed": True})
    actual = run_hypothesis(spec(ctx), ctx)
    specification = spec(ctx).model_copy(update={"alpha": 1e-6})
    verdict, _ = combine_battery(specification, choose_battery(specification),
                                 [test.model_copy(deep=True) for test in actual.tests])
    assert verdict != "significant"
    levels = spec(ctx, "X and Y are cointegrated")
    levels.cause.transform = levels.effect.transform = "level"
    cointegration = run_hypothesis(levels, ctx)
    assert cointegration.overall == "conditional"


def test_predictive_battery_uses_lagged_signal(context):
    rng = np.random.default_rng(77)
    x, y = rng.normal(size=(2, 730))
    for i in range(1, len(y)):
        y[i] += 0.3 * y[i - 1] + 0.9 * x[i - 1]
    index = context.inputs["x"].index
    ctx = replace(context, inputs={"x": pd.Series(x, index=index), "y": pd.Series(y, index=index)},
                  params={"inputs_transformed": True})
    actual = run_hypothesis(spec(ctx, "X predicts Y"), ctx)
    assert actual.overall == "significant"
    assert actual.total == 5
    assert [test.study_id for test in actual.tests][:3] == ["granger", "walk_forward", "placebo"]


def test_lead_lag_uses_positive_driver_leads_and_preserves_calendar_offsets(context):
    index = pd.date_range("2025-06-02T14:00:00Z", periods=50, freq="W-MON")
    x = pd.Series(np.random.default_rng(19).normal(size=len(index)), index=index)
    y = x.shift(2)
    keep = index.delete(12)[2:]
    ctx = replace(context, inputs={"x": x.loc[keep], "y": y.loc[keep]})

    profile = _lead_lag_profile(ctx, weekly=True)
    assert profile is not None
    lags = profile.data["lags"]
    assert lags == list(range(-5, 6))
    assert profile.data["lagConvention"] == "Positive offset means the driver leads the outcome."
    assert profile.data["lagUnit"] == "calendar week"
    for lag, n, corr, band in zip(lags, profile.data["n"], profile.data["corr"], profile.data["bandByLag"], strict=True):
        sample = [(x[t], y[t + pd.Timedelta(weeks=lag)]) for t in keep if t + pd.Timedelta(weeks=lag) in keep]
        assert n == len(sample)
        np.testing.assert_allclose(corr, pearsonr(*zip(*sample)).statistic)
        assert band == 1.96 / np.sqrt(n)
    assert lags[np.argmax(profile.data["corr"])] == 2


def test_weekend_six_test_execution_and_small_sample(context):
    root = Path(__file__).resolve().parents[3]
    raw = json.loads((root / "services/data/fixtures/coingecko/rwas_nvidia_hourly_100d.json").read_text())
    points = raw["tokenized_prices"]
    prices = pd.Series([p for _, p in points], index=pd.to_datetime([t for t, _ in points], unit="ms", utc=True))
    specification = HypothesisSpec.model_validate(json.loads((root / "contracts/fixtures/hypothesis_spec.json").read_text()))
    ctx = replace(context, inputs={"nvdax": prices})
    actual = run_hypothesis(specification, ctx)
    assert actual.total == 6
    assert actual.overall == "conditional"
    assert sum(bool(test.stats) for test in actual.tests) == 4
    assert HypothesisEvidenceResult.model_validate_json(actual.model_dump_json(by_alias=True)) == actual
    assert all(test.provenance == context.provenance for test in actual.tests)
    assert all(test.params["label"] and test.params["methodName"] for test in actual.tests)
    assert len({test.params["label"] for test in actual.tests}) == 6
