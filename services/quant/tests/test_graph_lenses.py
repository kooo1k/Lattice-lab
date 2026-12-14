from dataclasses import replace
from time import perf_counter

import numpy as np
import pandas as pd
import pytest
from arch.bootstrap import StationaryBootstrap
from lattice_contracts.models import StudyResult

from lattice_quant.edges import rolling_edges
from lattice_quant.graph_lenses import spectrum
from lattice_quant.registry import get


def test_heatmap_and_surface_reference(context):
    frame = pd.DataFrame(context.inputs)
    frame["z"] = np.random.default_rng(67).normal(size=len(frame))
    ctx = replace(context, inputs={name: frame[name] for name in frame})
    heatmap = get("corr_heatmap").run(ctx)
    np.testing.assert_allclose(heatmap.payload.data["matrix"], frame.iloc[-60:].corr())
    rows = rolling_edges(frame, (60,))
    latest = rows[(rows.time == frame.index[-1]) & (rows.kind == "correlation")]
    mask = heatmap.payload.data["significant"]
    for row in latest.itertuples():
        assert mask[frame.columns.get_loc(row.x)][frame.columns.get_loc(row.y)] == (row.q < 0.05)
    surface = get("corr_surface").run(ctx)
    data = surface.payload.data
    assert data["y"] == [30, 60, 120]
    for window, values in zip(data["y"], data["z"], strict=True):
        expected = frame.x.rolling(window).corr(frame.y).loc[pd.to_datetime(data["x"])]
        np.testing.assert_allclose(values, expected, atol=1e-12)
    for actual in [heatmap, surface]:
        assert StudyResult.model_validate_json(actual.model_dump_json(by_alias=True)) == actual
        assert actual.provenance == ctx.provenance


def test_eigen_mp_and_bootstrap_reference(context):
    frame = pd.DataFrame(context.inputs).iloc[-60:]
    values = frame.to_numpy()
    eigenvalues, edge, density = spectrum(values)
    expected = np.linalg.eigvalsh(frame.corr())[::-1]
    np.testing.assert_allclose(eigenvalues, expected)
    assert edge == pytest.approx((1 + np.sqrt(2 / 59)) ** 2)
    assert eigenvalues.sum() == pytest.approx(2)
    assert len(density) == 101
    actual = get("eigen_spectrum").run(context)
    expected_ci = StationaryBootstrap(5, values, seed=0).conf_int(
        lambda a: np.linalg.eigvalsh(np.corrcoef(a.T))[-1], method="percentile", reps=399)
    np.testing.assert_allclose(actual.stats[0].ci, expected_ci[:, 0], atol=1e-12)
    assert actual.verdict == "conditional"
    assert actual.stats[0].q is None


def test_matrix_lists_only_usable_windows(context):
    inputs = {name: values.iloc[-75:] for name, values in context.inputs.items()}
    selected = replace(context, inputs=inputs, params={"window": 120})
    unavailable = get("corr_heatmap").run(selected)
    assert unavailable.payload.data["availableWindows"] == [30, 60]
    assert unavailable.payload.data["observations"] == 75 and not unavailable.payload.data["matrix"]
    assert unavailable.verdict == "conditional"
    available = get("corr_heatmap").run(replace(selected, params={"window": 60}))
    np.testing.assert_allclose(available.payload.data["matrix"], pd.DataFrame(inputs).tail(60).corr())


@pytest.mark.parametrize("study_id", ["corr_surface", "corr_heatmap", "eigen_spectrum"])
def test_runtime_contract_and_future_exclusion(context, study_id):
    started = perf_counter()
    actual = get(study_id).run(context)
    assert perf_counter() - started < 2
    assert StudyResult.model_validate_json(actual.model_dump_json(by_alias=True)) == actual
    cut = replace(context, range_to=context.inputs["x"].index[-100].isoformat())
    before = get(study_id).run(cut)
    changed = {name: series.copy() for name, series in context.inputs.items()}
    for series in changed.values():
        series.iloc[-99:] = 10000
    assert get(study_id).run(replace(cut, inputs=changed)) == before


def test_registry_defaults_are_resolvable_by_api():
    from app.studies import StudyEvaluator

    evaluator = StudyEvaluator()
    for study_id in ["weekend_gap", "regime_shading", "volatility_change_points",
                     "regime_scatter", "regime_conditional", "pairwise_edges",
                     "corr_surface", "corr_heatmap", "eigen_spectrum"]:
        params = evaluator._resolve_params(get(study_id), {})
        assert params
