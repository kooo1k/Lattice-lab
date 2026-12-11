from dataclasses import replace

import numpy as np
import pytest
from lattice_contracts.models import StudyResult
from lattice_quant.registry import get
from lattice_quant.unusualness import unusualness
from scipy.stats import beta, percentileofscore


def test_textbook_z_ecdf_and_exact_interval():
    values = np.arange(31.0)
    values[-1] = 14
    z, percentile, p, ci = unusualness(values)
    assert z == pytest.approx((14 - 14.5) / np.sqrt(77.5))
    assert percentile == percentileofscore(values[:-1], 14, kind="weak") / 100
    assert p == 1
    np.testing.assert_allclose(ci, [beta.ppf(0.025, 15, 16), beta.ppf(0.975, 16, 15)])


def test_extreme_and_ties():
    assert unusualness(np.arange(30.0))[2] == pytest.approx(2 / 30)
    with pytest.raises(ValueError, match="variance"):
        unusualness(np.ones(30))


def test_registered_contract_and_range(context):
    ctx = replace(context, range_to=context.inputs["y"].index[-100].isoformat())
    actual = get("unusualness").run(ctx)
    expected = unusualness(context.inputs["y"].iloc[:-99])
    assert actual.stats[0].value == pytest.approx(expected[0])
    assert StudyResult.model_validate_json(actual.model_dump_json(by_alias=True)) == actual
    assert actual.provenance == ctx.provenance
    assert actual.payload.p == actual.stats[0].p
