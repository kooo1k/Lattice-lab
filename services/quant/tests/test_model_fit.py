import json
from dataclasses import replace
from pathlib import Path
from time import perf_counter

import numpy as np
import pandas as pd
import pytest
import statsmodels.api as sm
from lattice_contracts.models import StudyResult
from scipy.stats import binomtest, probplot
from statsmodels.stats.diagnostic import acorr_ljungbox, het_breuschpagan
from statsmodels.stats.stattools import durbin_watson, jarque_bera
from statsmodels.tsa.stattools import acf

from lattice_quant.model_fit_diagnostics import break_diagnostic
from lattice_quant.registry import get


def sample(context):
    x = context.inputs["x"]
    stressed = np.arange(len(x)) % 3 == 0
    noise = np.random.default_rng(28).normal(scale=0.3, size=len(x))
    y = 0.2 + 0.8 * x + 0.5 * stressed - 0.4 * x * stressed + noise
    terms = ["x", {"id": "stress", "role": "regime", "state": "stressed"},
             {"id": "cross", "role": "interaction", "inputs": ["x", "stress"]}]
    return replace(context, inputs={"x": x, "y": y, "regime": pd.Series(
        np.where(stressed, "stressed", "calm"), index=x.index)}, params={"y": "y", "terms": terms})


@pytest.mark.parametrize("estimator,lags", [("OLS", 0), ("HAC", 3)])
def test_statsmodels_inference_and_residual_references(context, estimator, lags):
    ctx = sample(context)
    ctx = replace(ctx, params={**ctx.params, "estimator": estimator, "hacLags": lags})
    started = perf_counter()
    result = get("model_fit").run(ctx)
    # Include bootstrap and diagnostics while allowing for shared Windows runner contention.
    assert perf_counter() - started < 5
    assert result.provenance == ctx.provenance
    assert StudyResult.model_validate_json(result.model_dump_json(by_alias=True)) == result
    model = result.payload
    x, y = ctx.inputs["x"].to_numpy(), ctx.inputs["y"].to_numpy()
    stress = (ctx.inputs["regime"] == "stressed").to_numpy(dtype=float)
    design = np.column_stack([np.ones(len(y)), x, stress, x * stress])
    kwargs = {} if estimator == "OLS" else {"cov_type": "HAC", "use_t": False,
                                            "cov_kwds": {"maxlags": 3, "use_correction": True}}
    ref = sm.OLS(y, design).fit(**kwargs)
    coeff = model.coefficients
    for field, expected in [("estimate", ref.params), ("se", ref.bse), ("t", ref.tvalues), ("p", ref.pvalues)]:
        np.testing.assert_allclose([getattr(item, field) for item in coeff], expected)
    np.testing.assert_allclose([(c.ci_low, c.ci_high) for c in coeff], ref.conf_int())
    np.testing.assert_allclose([model.fit.r2, model.fit.adj_r2, model.fit.sigma, model.fit.aic, model.fit.bic],
                               [ref.rsquared, ref.rsquared_adj, np.sqrt(ref.mse_resid), ref.aic, ref.bic])
    np.testing.assert_allclose([row.fitted for row in model.series], ref.fittedvalues)
    np.testing.assert_allclose([(row.pi_low, row.pi_high) for row in model.series],
                               ref.get_prediction().summary_frame()[["obs_ci_lower", "obs_ci_upper"]])
    np.testing.assert_allclose([row.std_resid for row in model.series],
                               sm.OLS(y, design).fit().get_influence().resid_studentized_internal)
    diagnostics = {diag.id: diag for diag in model.diagnostics}
    assert diagnostics["durbin_watson"].stat == pytest.approx(durbin_watson(ref.resid))
    assert diagnostics["ljung_box"].p == pytest.approx(acorr_ljungbox(ref.resid, lags=[4]).iloc[0].lb_pvalue)
    assert diagnostics["jarque_bera"].p == pytest.approx(jarque_bera(ref.resid)[1])
    assert diagnostics["breusch_pagan"].p == pytest.approx(het_breuschpagan(ref.resid, design, robust=False)[1])
    np.testing.assert_allclose([point.value for point in model.acf], acf(ref.resid, nlags=20))
    np.testing.assert_allclose([point.theoretical for point in model.qq], probplot(ref.resid)[0][0])
    rolling = sm.OLS(y[-30:], design[-30:]).fit(**kwargs)
    assert model.series[-1].rolling_beta == pytest.approx(rolling.params[1])
    np.testing.assert_allclose([model.series[-1].rolling_low, model.series[-1].rolling_high],
                               rolling.conf_int()[1])
    assert model.series[28].rolling_beta is None
    intercept_model, reduced_model, selected = model.comparison
    assert intercept_model.aic == pytest.approx(sm.OLS(y, design[:, :1]).fit().aic)
    assert reduced_model.aic == pytest.approx(sm.OLS(y, design[:, :3]).fit().aic)
    assert selected.aic == pytest.approx(ref.aic)
    assert min(comparison.delta_aic for comparison in model.comparison) == 0


def test_regime_filter_and_walk_forward_no_target_leakage(context):
    ctx = sample(context)
    ctx = replace(ctx, params={"y": "y", "terms": ["x"], "regime": "stressed"},
                  range_to=ctx.inputs["x"].index[-30].isoformat())
    result = get("model_fit").run(ctx)
    rows = result.payload.series
    assert all(row.regime == "stressed" for row in rows)
    assert pd.Timestamp(rows[-1].date) <= pd.Timestamp(ctx.range_to)
    walk = result.payload.walk_forward
    y = np.array([row.y for row in rows])
    design = np.array([[1, row.x["x"]] for row in rows])
    dates = [row.date for row in rows]
    for point in walk.points:
        i = dates.index(point.date)
        reference = sm.OLS(y[:i], design[:i]).fit()
        assert point.predicted == pytest.approx(float(design[i] @ reference.params))
    hits = sum(point.hit for point in walk.points)
    assert walk.p == pytest.approx(binomtest(hits, len(walk.points), 0.5, alternative="greater").pvalue)
    shifts = np.unique(np.linspace(1, len(y) - 1, min(199, len(y) - 1), dtype=int))
    np.testing.assert_allclose(result.payload.placebo.shuffled,
                               [sm.OLS(y, np.roll(design, s, axis=0)).fit().rsquared for s in shifts])
    for key in ["x", "y"]:
        ctx.inputs[key].iloc[-29:] += 1000
    assert get("model_fit").run(ctx) == result


def test_break_search_matches_exhaustive_statsmodels():
    rng = np.random.default_rng(88)
    x = rng.normal(size=100)
    y = x * np.repeat([0.7, -1.5], [50, 50]) + rng.normal(scale=0.2, size=100)
    design = sm.add_constant(x)
    pooled = sm.OLS(y, design).fit()
    scores = [sm.OLS(y[:i], design[:i]).fit().ssr + sm.OLS(y[i:], design[i:]).fit().ssr
              for i in range(15, 86)]
    dates = pd.date_range("2024-01-01", periods=len(x), tz="UTC").astype(str).tolist()
    actual = break_diagnostic(y, design, pooled.resid, dates)
    assert actual.stat == pytest.approx(1 - min(scores) / pooled.ssr)
    assert dates[np.argmin(scores) + 15] in actual.detail
    assert actual.p < 0.05


def test_invalid_design_and_missing_regime(context):
    ctx = sample(context)
    params = {"y": "y", "regime": "calm", "terms": ["x", {"id": "calm", "role": "regime", "state": "calm"}]}
    with pytest.raises(ValueError, match="singular"):
        get("model_fit").run(replace(ctx, params=params))
    with pytest.raises(ValueError, match="requires the regime input"):
        get("model_fit").run(replace(context, params=params))
    with pytest.raises(ValueError, match="needs at least 12 selected observations"):
        get("model_fit").run(replace(ctx, range_to=ctx.inputs["x"].index[3].isoformat()))


@pytest.mark.parametrize("variation", [0, 1e-5])
def test_rejects_duplicate_or_nearly_duplicate_regime_terms(context, variation):
    ctx = sample(context)
    x = ctx.inputs["x"].iloc[:14]
    y = ctx.inputs["y"].iloc[:14].rename("nvda_monday_gap")
    inputs = {"x": x, y.name: y, "regime": ctx.inputs["regime"].iloc[:14],
              "weekend": 1 + variation * x}
    terms = [{"id": "stress", "role": "regime", "state": "stressed"},
             {"id": "cross", "label": "stress × weekend", "role": "interaction",
              "inputs": ["stress", "weekend"]}]
    design = inputs["regime"].eq("stressed").astype(float)
    if variation:
        assert np.linalg.matrix_rank(np.column_stack([np.ones(14), design, design * inputs["weekend"]])) == 3
    with pytest.raises(ValueError, match="stress and stress × weekend are too similar with 14 weekends"):
        get("model_fit").run(replace(ctx, inputs=inputs, params={"y": y.name, "terms": terms}))


def test_rejects_sparse_regime_interaction(context):
    ctx = sample(context)
    regime = ctx.inputs["regime"].copy()
    regime.iloc[2:] = "calm"
    regime.iloc[:2] = "stressed"
    with pytest.raises(ValueError, match=r"Only 2 of \d+ observations are stressed"):
        get("model_fit").run(replace(ctx, inputs={**ctx.inputs, "regime": regime}))


def test_filtered_regime_method_detail_stays_out_of_labels(context, monkeypatch):
    ctx = sample(context)
    inputs = {**ctx.inputs}
    states = inputs.pop("regime")
    source = "regime history: btc"
    inputs[source] = ctx.inputs["x"]
    inputs["regime_cutoff"] = pd.Series(states.index, index=states.index)
    monkeypatch.setattr("lattice_quant.model_fit.pre_period_regimes", lambda _, cutoffs: states.loc[cutoffs.index])
    result = get("model_fit").run(replace(ctx, inputs=inputs, params={**ctx.params, "regimeSource": source}))
    assert [term.label for term in result.payload.spec.terms] == ["x", "stress", "cross"]
    assert [term.label for term in result.payload.coefficients] == ["Intercept", "x", "stress", "cross"]
    detail = next(item.detail for item in result.method.assumptions if item.name == "Regime definition")
    assert "QE-15 on BTC daily returns before the period starts" in detail


@pytest.mark.parametrize(("n", "request_window", "expected"), [(14, 30, 30), (60, 30, 20), (120, 30, 40), (60, 8, 20)])
def test_weekend_rolling_window_scales_to_the_available_sample(context, n, request_window, expected):
    dates = pd.date_range("2019-01-07", periods=n, freq="W-MON", tz="UTC")
    rng = np.random.default_rng(31)
    x = rng.normal(size=n)
    y = 0.2 + 1.2 * x + rng.normal(scale=0.2, size=n)
    ctx = replace(context, inputs={"nvdax_monday_gap": pd.Series(y, index=dates), "weekend": pd.Series(x, index=dates)},
                  params={"y": "nvdax_monday_gap", "terms": ["weekend"], "rollingWindow": request_window},
                  range_from=dates[0].isoformat(), range_to=dates[-1].isoformat())
    result = get("model_fit").run(ctx)
    assert result.params["rollingWindow"] == expected
    assert all(row.rolling_beta is None for row in result.payload.series[:expected - 1])
    if n >= expected:
        reference = sm.OLS(y[:expected], sm.add_constant(x[:expected])).fit()
        assert result.payload.series[expected - 1].rolling_beta == pytest.approx(reference.params[1])


def test_recorded_fixture_wire_shape_and_reference():
    path = Path(__file__).resolve().parents[3] / "contracts/fixtures/study_model_fit.json"
    result = StudyResult.model_validate_json(path.read_text(encoding="utf-8"))
    model = result.payload
    wire = model.model_dump(mode="json", by_alias=True)
    assert set(wire) == {"kind", "spec", "coefficients", "fit", "series", "diagnostics", "acf", "acfBound",
                         "qq", "placebo", "walkForward", "comparison", "finding"}
    assert set(wire["diagnostics"][0]) == {"id", "label", "stat", "p", "pass", "detail"}
    assert model.spec.estimator == "HAC" and model.spec.hac_lags == 3
    assert model.fit.n == 14 and result.provenance[0].sample
    assert [term.label for term in model.spec.terms] == ["NVDAx weekend move (%)"]
    metadata = json.loads(result.params["seriesMetadata"])
    assert metadata[model.spec.y] == {"label": "NVDAx Monday gap", "unit": "%"}
    assert metadata["weekend"] == {"label": "NVDAx weekend move", "unit": "%"}
    assert all(row.regime is None for row in model.series)
    design = [[1, row.x["weekend"]] for row in model.series]
    reference = sm.OLS([row.y for row in model.series], design).fit(
        cov_type="HAC", cov_kwds={"maxlags": 3, "use_correction": True}, use_t=False)
    np.testing.assert_allclose([c.estimate for c in model.coefficients], reference.params)
    np.testing.assert_allclose([c.se for c in model.coefficients], reference.bse)
