import numpy as np
import pandas as pd
import pytest

from lattice_quant.formula import parse
from lattice_quant.registry import ModelContext, get


@pytest.mark.parametrize("expression", [
    "unknown(btc_ret, 1)", "btc_ret.__class__", "lag(btc_ret, -1)", "rolling_mean(btc_ret, 366)",
    "lag(btc_ret,", "btc_ret ** 3", "1e999 * btc_ret", "1 + 2", "lag(btc_ret, 1, 2)", "btc_ret sol_ret",
])
def test_formula_rejects_invalid_expressions(expression):
    with pytest.raises(ValueError):
        parse(expression)


def test_formula_trailing_functions_against_pandas_with_gaps():
    dates = pd.date_range("2026-01-01", periods=10, tz="UTC")
    btc = pd.Series(np.square(np.arange(10.0)), dates)
    sol = pd.Series(np.arange(1.0, 11), dates).drop(dates[3])
    expression = "rolling_mean((btc_ret - 0.5 * lag(sol_ret, 1)) / 2, 3) + rolling_std(btc_ret, 2)"
    ctx = ModelContext({"btc_ret": btc, "sol_ret": sol}, {"expression": expression},
                       dates[0].isoformat(), dates[-1].isoformat(),
                       series_metadata={"btc_ret": {"unit": "%"}, "sol_ret": {"unit": "%"}})
    result = get("formula_series").run(ctx)
    left, right = btc.align(sol.shift(1), join="inner")
    expected = 0.5 * (left - 0.5 * right).rolling(3).mean() + btc.rolling(2).std()
    points = result.payload.lines[0].points
    assert [stamp for stamp, _ in points] == [stamp.isoformat() for stamp in expected.dropna().index]
    assert [value for _, value in points] == pytest.approx(expected.dropna().values)
    assert result.params["unit"] == "%"
    assert result.verdict is None


def test_formula_omits_division_by_zero_and_rejects_mismatched_units():
    dates = pd.date_range("2026-01-01", periods=3, tz="UTC")
    values = {"btc_ret": pd.Series([1.0, 2.0, 3.0], dates), "yield_change": pd.Series([0.0, 2.0, -3.0], dates)}
    model = get("formula_series")
    ctx = ModelContext(values, {"expression": "btc_ret / yield_change"}, dates[0].isoformat(), dates[-1].isoformat(),
                       series_metadata={"btc_ret": {"unit": "%"}, "yield_change": {"unit": "bp"}})
    result = model.run(ctx)
    assert [value for _, value in result.payload.lines[0].points] == [1, -1]
    assert result.params["unit"] == "% / bp"
    with pytest.raises(ValueError, match="add % and bp"):
        model.run(ModelContext(values, {"expression": "btc_ret + yield_change"}, ctx.range_from, ctx.range_to,
                               series_metadata=ctx.series_metadata))
