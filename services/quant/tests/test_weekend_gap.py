import json
from dataclasses import replace
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
import statsmodels.api as sm
from arch.bootstrap import StationaryBootstrap
from lattice_contracts.models import Provenance, Series, StudyResult
from lattice_data.monday_open import extract_monday_open_windows, is_nyse_trading_day

from lattice_quant.registry import get
from lattice_quant.weekend_gap import weekend_evidence

ROOT = Path(__file__).resolve().parents[3]


def test_bootstrap_ols_and_forecast_references():
    rng = np.random.default_rng(42)
    x = rng.normal(scale=0.03, size=104)
    y = 0.003 + 1.8 * x + rng.normal(scale=0.003, size=len(x))
    values = np.column_stack([x, y])
    actual = weekend_evidence(values, 20)
    fit = sm.OLS(y, sm.add_constant(x)).fit()
    assert actual.beta == pytest.approx(fit.params[1])
    interval = StationaryBootstrap(3, values, seed=0).conf_int(
        lambda a: sm.OLS(a[:, 1], sm.add_constant(a[:, 0])).fit().params[1],
        reps=399, method="percentile")
    np.testing.assert_allclose(actual.beta_percentile_ci, interval[:, 0])
    lag = int(np.floor(4 * (len(x) / 100) ** (2 / 9)))
    hac = sm.OLS(y, sm.add_constant(x)).fit(cov_type="HAC", use_t=False,
                                           cov_kwds={"maxlags": lag, "use_correction": True})
    np.testing.assert_allclose(actual.beta_ci, hac.conf_int()[1])
    expected = [sm.OLS(y[:i], sm.add_constant(x[:i])).fit().predict([1, x[i]])[0]
                for i in range(20, len(x))]
    np.testing.assert_allclose(actual.predictions, expected)
    assert actual.gain == pytest.approx(np.mean((y[20:] - x[20:]) ** 2
                                               - (y[20:] - expected) ** 2))
    assert actual.placebo_p < 0.05
    assert actual.gain_ci[0] > 0
    changed = values.copy()
    changed[80:] += 0.1
    np.testing.assert_allclose(weekend_evidence(changed, 20).predictions[:60], actual.predictions[:60])


def test_no_incremental_skill_is_not_strong():
    rng = np.random.default_rng(20)
    x = rng.normal(scale=0.03, size=104)
    evidence = weekend_evidence(np.column_stack([x, x + rng.normal(scale=0.01, size=104)]))
    assert evidence.slope_p > 0.05
    assert evidence.beta_ci[0] < 1 < evidence.beta_ci[1]


def test_recorded_da28_calendar_and_small_sample_verdict(context):
    raw = json.loads((ROOT / "services/data/fixtures/coingecko/rwas_nvidia_hourly_100d.json").read_text())
    points = [(pd.Timestamp(t, unit="ms", tz="UTC").isoformat(), p)
              for t, p in raw["tokenized_prices"]]
    prov = Provenance(source="coingecko", endpoint="/rwas/{id}/market_chart",
                      fetched_at=points[-1][0], as_of=points[-1][0], sample=True)
    source = Series(instrument_id="nvdax", field="price", freq="1h", points=points, provenance=prov)
    windows = extract_monday_open_windows(source)
    assert len(windows) == 14
    ctx = replace(context, inputs={"nvdax": pd.Series([p for _, p in points],
                  index=pd.to_datetime([t for t, _ in points], utc=True))},
                  params={"asset": "nvdax"}, range_from=points[0][0], range_to=points[-1][0],
                  provenance=[prov])
    actual = get("weekend_gap").run(ctx)
    assert StudyResult.model_validate_json(actual.model_dump_json(by_alias=True)) == actual
    assert actual.provenance == [prov]
    assert actual.verdict == "conditional"
    values = 100 * np.log1p([(w.weekend_return, w.monday_gap) for w in windows])
    expected = weekend_evidence(values)
    assert actual.stats[0].value == pytest.approx(expected.beta)
    assert actual.payload.data["fits"][0]["slope"] == actual.stats[0].value
    assert actual.stats[0].ci == expected.beta_ci
    assert actual.stats[-1].ci == expected.beta_percentile_ci
    assert actual.payload.data["fits"][0]["ci"] == list(expected.beta_ci)
    assert json.loads(actual.params["seriesMetadata"])["x"]["unit"] == "%"
    assert "10:00 ET" in actual.method.assumptions[0].detail


def test_insufficient():
    with pytest.raises(ValueError, match="complete weekends"):
        weekend_evidence(np.ones((8, 2)))


def test_exact_proxy_strong_signal_and_range_exclusion(context):
    # Synthetic prices with sample provenance, including the real DA-28 holiday calendar.
    rng = np.random.default_rng(42)
    x = rng.normal(scale=0.03, size=104)
    y = 0.003 + 1.8 * x + rng.normal(scale=0.003, size=104)
    points = []
    for i, friday in enumerate(pd.date_range("2024-01-05", periods=104, freq="7D")):
        close, opening = friday, friday + pd.Timedelta(days=3)
        while not is_nyse_trading_day(close.date()):
            close -= pd.Timedelta(days=1)
        while not is_nyse_trading_day(opening.date()):
            opening += pd.Timedelta(days=1)
        for day, hour, minute, price in [(close, 16, 0, 100),
                                         (opening, 9, 25, 100 * (1 + x[i])),
                                         (opening, 9, 35, 100 * (1 + y[i]))]:
            stamp = (day + pd.Timedelta(hours=hour, minutes=minute)).tz_localize(
                "America/New_York").tz_convert("UTC")
            points.append((stamp, price))
    prices = pd.Series([p for _, p in points], index=pd.DatetimeIndex([t for t, _ in points]))
    ctx = replace(context, inputs={"nvdax": prices}, params={"asset": "nvdax"},
                  range_from=prices.index[0].isoformat(), range_to=prices.index[-1].isoformat())
    actual = get("weekend_gap").run(ctx)
    assert actual.verdict == "significant"
    assert actual.method.assumptions[0].ok
    cut = replace(ctx, range_to=prices.index[-10].isoformat())
    before = get("weekend_gap").run(cut)
    changed = prices.copy()
    changed.loc[changed.index > pd.Timestamp(cut.range_to)] = 10000
    assert get("weekend_gap").run(replace(cut, inputs={"nvdax": changed})) == before
