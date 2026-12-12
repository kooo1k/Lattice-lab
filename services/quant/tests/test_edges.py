from dataclasses import replace
from time import perf_counter

import numpy as np
import pandas as pd
import pytest
import statsmodels.api as sm
from lattice_contracts.models import StudyResult
from statsmodels.stats.multitest import multipletests
from scipy.stats import norm

from lattice_quant.edges import rolling_edges
from lattice_quant.registry import get


def test_pair_values_hac_and_whole_family_fdr(context):
    frame = pd.DataFrame(context.inputs)
    frame["z"] = np.random.default_rng(43).normal(size=len(frame))
    edges = rolling_edges(frame, (30, 60))
    latest = edges[edges.time == frame.index[-1]]
    assert len(latest[latest.kind == "correlation"]) == 6
    assert len(latest[latest.kind == "beta"]) == 12
    for row in latest.itertuples():
        x, y = frame[row.x].iloc[-row.window:], frame[row.y].iloc[-row.window:]
        if row.kind == "correlation":
            assert row.value == pytest.approx(x.corr(y))
            zx = (x.to_numpy() - x.mean()) / x.std(ddof=0)
            zy = (y.to_numpy() - y.mean()) / y.std(ddof=0)
            psi = zx * zy - 0.5 * row.value * (zx ** 2 + zy ** 2)
            lags = int(np.floor(4 * (row.window / 100) ** (2 / 9)))
            reference = sm.OLS(psi, np.ones((len(psi), 1))).fit(cov_type="HAC", cov_kwds={
                "maxlags": lags, "use_correction": False}, use_t=False)
            se = np.sqrt(reference.cov_params()[0, 0] * row.window / (row.window - 2))
            assert row.p == pytest.approx(2 * norm.sf(abs(row.value / se)))
            np.testing.assert_allclose([row.lo, row.hi],
                                       np.clip(row.value + norm.ppf(0.975) * se * np.array([-1, 1]), -1, 1))
        else:
            lags = int(np.floor(4 * (row.window / 100) ** (2 / 9)))
            fit = sm.OLS(y, sm.add_constant(x)).fit(cov_type="HAC", cov_kwds={
                "maxlags": lags, "use_correction": True}, use_t=False)
            assert row.value == pytest.approx(fit.params.iloc[1])
            assert row.p == pytest.approx(fit.pvalues.iloc[1])
            np.testing.assert_allclose([row.lo, row.hi], fit.conf_int().iloc[1])
    for _, group in edges.groupby(["time", "kind"]):
        np.testing.assert_allclose(group.q, multipletests(group.p, method="fdr_bh")[1])
    cutoff = frame.index[-100]
    prefix = rolling_edges(frame.loc[:cutoff], (30, 60))
    pd.testing.assert_frame_equal(edges.loc[edges.time <= cutoff].reset_index(drop=True), prefix)


def test_registry_and_runtime(context):
    frame = pd.DataFrame(context.inputs)
    rng = np.random.default_rng(22)
    for i in range(3):
        frame[f"asset{i}"] = rng.normal(size=len(frame))
    ctx = replace(context, inputs={name: frame[name] for name in frame})
    start = perf_counter()
    actual = get("pairwise_edges").run(ctx)
    assert perf_counter() - start < 2
    assert StudyResult.model_validate_json(actual.model_dump_json(by_alias=True)) == actual
    assert actual.provenance == ctx.provenance
    assert len(actual.stats) == 90


def test_constant_rejected(context):
    frame = pd.DataFrame(context.inputs)
    frame["x"] = 1
    with pytest.raises(ValueError, match="constant"):
        rolling_edges(frame)
