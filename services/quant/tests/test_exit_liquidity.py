from dataclasses import replace

import pytest
from lattice_contracts.models import StudyResult

from lattice_quant.exit_liquidity import check_exits
from lattice_quant.registry import get

CP = {"kind": "constant_product", "base_reserve": 1000, "quote_reserve": 2000, "fee": 0.003}


def test_constant_product_exit_reference():
    holdings = [{"asset": "sample", "amount": 100, "pool": CP, "quote_usd": 1}]
    rows, statistics, verdict = check_exits(holdings, 2)
    cap = 1000 * (0.02 - 0.003) / (0.997 * 0.98)
    assert rows[0][2] == pytest.approx(cap)
    assert rows[0][3] == pytest.approx(cap)
    assert rows[0][4] == pytest.approx(100 - cap)
    assert rows[0][5] == pytest.approx(2000 * 99.7 / 1099.7)
    assert rows[0][6] == pytest.approx(cap * 2 * 0.98)
    assert statistics[0].value == pytest.approx(cap / 100)
    assert verdict == "fails"
    assert check_exits([{**holdings[0], "amount": 1}])[2] == "passes"


def test_concentrated_range_exhaustion_and_unknowns():
    pool = {"kind": "concentrated", "sqrt_price": 1, "fee": 0,
            "bands": [{"sqrt_lower": 0.99, "sqrt_upper": 1.1, "liquidity": 1000}]}
    rows, _, verdict = check_exits([{"asset": "sample", "amount": 100, "pool": pool, "quote_usd": 2}], 5)
    assert rows[0][2] == pytest.approx(1000 * (1 / 0.99 - 1))
    assert rows[0][5] is None
    assert rows[0][6] == pytest.approx(20)
    assert rows[0][-1] == "range_exhausted"
    assert verdict == "fails"
    assert check_exits([{"asset": "unpriced", "amount": 4}])[2] == "conditional"
    assert check_exits([{"asset": "zero", "amount": 0}])[2] == "passes"


def test_duplicates_and_fee_threshold():
    holding = {"asset": "sample", "amount": 10, "pool": CP, "quote_usd": 1}
    with pytest.raises(ValueError, match="unique"):
        check_exits([holding, holding])
    assert check_exits([holding], 0.1)[0][0][3] == 0


def test_registered_contract(context):
    ctx = replace(context, inputs={}, params={"as_of": context.inputs["x"].index[-1].isoformat(),
                  "holdings": [{"asset": "sample", "amount": 1, "pool": CP, "quote_usd": 1}]})
    actual = get("exit_liquidity").run(ctx)
    assert actual.verdict == "passes"
    assert actual.provenance == context.provenance
    assert StudyResult.model_validate_json(actual.model_dump_json(by_alias=True)) == actual
