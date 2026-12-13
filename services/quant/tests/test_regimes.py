from dataclasses import replace
import json
import os
from time import perf_counter

import numpy as np
import pandas as pd
import pytest
from lattice_contracts.models import StudyResult
from statsmodels.tsa.regime_switching.markov_regression import MarkovRegression

from lattice_quant import regimes
from lattice_quant.regimes import (
    STATES, _fit, causal_probabilities, fit_regimes, pre_period_regimes, regime_prefix_key, regime_prefixes,
)
from lattice_quant.registry import get


def sample_returns():
    return np.random.default_rng(28).normal(size=730) * np.repeat([0.3, 1.0, 2.5], [240, 250, 240])


def test_markov_reference():
    y = sample_returns()
    standardized = (y - y.mean()) / y.std(ddof=1)
    model = MarkovRegression(standardized, k_regimes=3, trend="n", switching_variance=True)
    start = model.start_params.copy()
    for i, name in enumerate(model.param_names):
        if name.startswith("p["):
            source, target = map(int, name[2:-1].split("->"))
            start[i] = 0.9 if source == target else 0.05
    reference = model.fit(start_params=start, maxiter=100, em_iter=5, search_reps=0,
                          cov_type="none", disp=False)
    variance = reference.params[-3:] * y.var(ddof=1)
    actual = fit_regimes(y)
    np.testing.assert_allclose(actual.variances, np.sort(variance))
    np.testing.assert_allclose(actual.probabilities,
                               np.asarray(reference.smoothed_marginal_probabilities)[:, np.argsort(variance)])
    np.testing.assert_allclose(actual.probabilities.sum(axis=1), 1)
    assert actual.converged
    assert actual.labels[:200].mean() < actual.labels[-200:].mean()
    actual.probabilities[:] = 0
    np.testing.assert_allclose(fit_regimes(y).probabilities.sum(axis=1), 1)


def test_registry_contract_runtime_and_range(context):
    y = pd.Series(sample_returns(), index=context.inputs["y"].index)
    ctx = replace(context, inputs={"y": y})
    _fit.cache_clear()
    started = perf_counter()
    actual = get("regime_shading").run(ctx)
    # Two cold fits now produce the retrospective and separate causal timelines.
    assert perf_counter() - started < 8
    assert StudyResult.model_validate_json(actual.model_dump_json(by_alias=True)) == actual
    assert actual.provenance == context.provenance
    assert actual.stats[0].ci is not None
    assert actual.payload.shading[0].from_ == y.index[0].isoformat()
    assert actual.payload.shading[-1].to == y.index[-1].isoformat()
    summary = json.loads(actual.params["regimeSummary"])
    filtered = [line for line in actual.payload.lines if line.name.endswith("(filtered)")]
    assert all(line.points[0][0] == y.index[89].isoformat() for line in filtered)
    current = np.argmax([line.points[-1][1] for line in filtered])
    assert summary["currentState"] == STATES[current]
    assert summary["stayingProbability"] == summary["transitionMatrix"][current][current]
    assert actual.payload.shading[-1].state == STATES[current]
    assert actual.payload.shading[-1].probability == pytest.approx(summary["currentProbability"])
    ctx = replace(ctx, range_to=y.index[-100].isoformat())
    before = get("regime_shading").run(ctx)
    changed = y.copy()
    changed.iloc[-99:] = 1000
    assert get("regime_shading").run(replace(ctx, inputs={"y": changed})) == before


def test_causal_timeline_matches_statsmodels_and_ignores_future_returns():
    y = sample_returns()[160:600]
    prior = y[:90]
    calibration = regimes._filter_calibration(tuple(prior))
    standardized = (y - prior.mean()) / prior.std(ddof=1)
    reference = MarkovRegression(standardized, k_regimes=3, trend="n", switching_variance=True).filter(
        calibration.params, cov_type="none")
    order = np.argsort(calibration.params[-3:])
    filtered, transition, _, _ = causal_probabilities(y)
    np.testing.assert_allclose(filtered, reference.filtered_marginal_probabilities[89:, order])
    np.testing.assert_allclose(transition, reference.regime_transition[:, :, 0].T[np.ix_(order, order)])
    assert np.allclose(transition.sum(axis=1), 1)
    np.testing.assert_allclose(causal_probabilities(y[:200])[0], filtered[:111])


def test_constant_and_short_rejected():
    with pytest.raises(ValueError):
        fit_regimes(np.ones(100))
    with pytest.raises(ValueError):
        fit_regimes(np.arange(30.0))


def test_pre_period_is_filtered_on_strictly_prior_observations(context):
    values = pd.Series(sample_returns(), index=context.inputs["y"].index)
    cutoff = values.index[360]
    cutoffs = pd.Series([cutoff], index=[values.index[363]])
    actual = pre_period_regimes(values, cutoffs)
    prior = values.iloc[:360].to_numpy()
    model = MarkovRegression((prior - prior.mean()) / prior.std(ddof=1), k_regimes=3,
                             trend="n", switching_variance=True)
    start = model.start_params.copy()
    for i, name in enumerate(model.param_names):
        if name.startswith("p["):
            source, target = map(int, name[2:-1].split("->"))
            start[i] = 0.9 if source == target else 0.05
    reference = model.fit(start_params=start, maxiter=400, em_iter=5, search_reps=0,
                          cov_type="none", disp=False)
    order = np.argsort(reference.params[-3:])
    probabilities = np.asarray(reference.filtered_marginal_probabilities)[-1, order]
    assert actual.iloc[0] == STATES[int(probabilities.argmax())]
    changed = values.copy()
    changed.loc[cutoff:] = 1000
    pd.testing.assert_series_equal(pre_period_regimes(changed, cutoffs), actual)


def test_causal_cache_hash_uses_only_prior_values(context):
    values = pd.Series(sample_returns(), index=context.inputs["y"].index)
    cutoff = values.index[450]
    cutoffs = pd.Series([cutoff])
    _, original = regime_prefixes(values, cutoffs)
    key = regime_prefix_key(original[450])
    values.iloc[450:] += 1000
    _, future_edit = regime_prefixes(values, cutoffs)
    assert regime_prefix_key(future_edit[450]) == key
    values.iloc[449] += 1
    _, prior_edit = regime_prefixes(values, cutoffs)
    assert regime_prefix_key(prior_edit[450]) != key


@pytest.mark.parametrize("invalidate", ["snapshot", "model"])
def test_snapshot_cache_rejects_stale_labels_and_memoizes_live_fit(tmp_path, monkeypatch, context, invalidate):
    snapshot = tmp_path / "snapshot.json.gz"
    snapshot.write_bytes(b"snapshot version one")
    monkeypatch.setenv("LATTICE_SNAPSHOT_PATH", str(snapshot))
    values = pd.Series(sample_returns(), index=context.inputs["y"].index)
    cutoffs = pd.Series([values.index[451]])
    _, prefixes = regime_prefixes(values, cutoffs)
    key = regime_prefix_key(prefixes[451])
    sidecar = regimes.snapshot_regime_cache_path(snapshot)
    metadata = {"version": regimes.REGIME_CACHE_VERSION, "snapshotSha256": regimes.file_sha256(snapshot),
                "labels": {key: "calm"}}
    sidecar.write_text(json.dumps(metadata), encoding="utf-8")
    calls = []

    def fake_fit(prefix, *, filtered):
        assert filtered and prefix == tuple(prefixes[451])
        calls.append(prefix)
        return regimes.Regimes(np.array([]), np.array([]), np.array([2]), True)

    monkeypatch.setattr(regimes, "_fit", fake_fit)
    regimes._filtered_label.cache_clear()
    try:
        assert pre_period_regimes(values, cutoffs).iloc[0] == "calm"
        assert not calls
        if invalidate == "snapshot":
            previous = snapshot.stat()
            snapshot.write_bytes(b"snapshot version two")
            os.utime(snapshot, ns=(previous.st_atime_ns, previous.st_mtime_ns))
            assert snapshot.stat().st_size == previous.st_size
        else:
            metadata["version"] = "obsolete"
            sidecar.write_text(json.dumps(metadata), encoding="utf-8")
        assert pre_period_regimes(values, cutoffs).iloc[0] == "stressed"
        assert pre_period_regimes(values, cutoffs).iloc[0] == "stressed"
        assert len(calls) == 1
    finally:
        regimes._filtered_label.cache_clear()
