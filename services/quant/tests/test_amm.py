from dataclasses import replace

import pytest
from lattice_contracts.models import StudyResult

from lattice_quant.amm import Concentrated, ConstantProduct, LiquidityBand, max_input, position_amounts, quote_sell, sell_capacity
from lattice_quant.registry import get


def test_constant_product_textbook_and_fee_growth():
    pool = ConstantProduct(1000, 2000, 0.003)
    quote = quote_sell(pool, 100)
    expected = 2000 - 2_000_000 / (1000 + 99.7)
    assert quote.amount_out == pytest.approx(expected)
    assert quote.impact == pytest.approx(1 - expected / 200)
    assert (1100 * (2000 - quote.amount_out)) > 2_000_000
    capacity = max_input(pool, 0.02)
    assert capacity == pytest.approx(1000 * (0.02 - 0.003) / (0.997 * 0.98))
    assert quote_sell(pool, capacity).impact == pytest.approx(0.02)
    assert max_input(pool, 0.002) == 0


def test_concentrated_position_and_virtual_reserve_reference():
    base, quote = position_amounts(1000, 1, 0.9, 1.1)
    assert base == pytest.approx(1000 * (1 - 1 / 1.1))
    assert quote == pytest.approx(100)
    assert position_amounts(1000, 0.8, 0.9, 1.1)[1] == 0
    assert position_amounts(1000, 1.2, 0.9, 1.1)[0] == 0
    pool = Concentrated(1, (LiquidityBand(0.9, 1.1, 1000),))
    actual = quote_sell(pool, 10)
    assert actual.amount_out == pytest.approx(quote_sell(ConstantProduct(1000, 1000), 10).amount_out)
    assert actual.final_price == pytest.approx((1000 / 1010) ** 2)
    assert quote_sell(pool, max_input(pool, 0.01)).impact == pytest.approx(0.01)
    tiny = quote_sell(pool, 1e-12)
    assert tiny.amount_out == pytest.approx(1e-12, rel=1e-10, abs=0)


def test_tick_crossing_capacity_and_missing_range():
    pool = Concentrated(1.1, (LiquidityBand(0.8, 1, 2000), LiquidityBand(1, 1.2, 1000)))
    first = 1000 * (1 - 1 / 1.1)
    actual = quote_sell(pool, first + 10)
    next_sqrt = 1 / (1 + 10 / 2000)
    assert actual.amount_out == pytest.approx(1000 * 0.1 + 2000 * (1 - next_sqrt))
    assert actual.final_price == pytest.approx(next_sqrt ** 2)
    assert sell_capacity(pool) == pytest.approx(first + 2000 * (1 / 0.8 - 1))
    with pytest.raises(ValueError, match="insufficient_liquidity"):
        quote_sell(pool, sell_capacity(pool) + 1)
    gap = Concentrated(1.1, (LiquidityBand(0.8, 0.9, 2000), LiquidityBand(1, 1.2, 1000)))
    assert sell_capacity(gap) == pytest.approx(first)


def test_validation():
    with pytest.raises(ValueError):
        ConstantProduct(0, 1)
    with pytest.raises(ValueError):
        ConstantProduct(1, 1, 1)
    with pytest.raises(ValueError):
        quote_sell(ConstantProduct(1, 1), -1)
    with pytest.raises(ValueError, match="nonoverlapping"):
        Concentrated(1, (LiquidityBand(0.8, 1.1, 10), LiquidityBand(1, 1.2, 10)))


def test_pool_depth_registration_and_contract(context):
    stamp = context.inputs["x"].index[-1].isoformat()
    raw = {"kind": "constant_product", "base_reserve": 1000, "quote_reserve": 2000, "fee": 0.003}
    ctx = replace(context, inputs={}, params={"as_of": stamp, "pool": raw})
    actual = get("pool_depth").run(ctx)
    assert StudyResult.model_validate_json(actual.model_dump_json(by_alias=True)) == actual
    assert actual.provenance == ctx.provenance
    assert actual.payload.lines[0].points[0][1] == pytest.approx(max_input(ConstantProduct(1000, 2000, 0.003), 0.01))
    assert actual.verdict == "conditional"
