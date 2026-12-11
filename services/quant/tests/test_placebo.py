import numpy as np
import pytest
from lattice_contracts.models import StudyResult
from lattice_quant.placebo import circular_placebo
from lattice_quant.registry import get
from scipy.stats import pearsonr


def test_fft_matches_exhaustive_roll_reference(context):
    values = np.column_stack(list(context.inputs.values()))
    actual = circular_placebo(values)
    expected = np.array([pearsonr(np.roll(values[:-1, 0], shift), values[1:, 1]).statistic
                         for shift in actual.offsets])
    np.testing.assert_allclose(actual.null, expected, atol=1e-12)
    observed = pearsonr(values[:-1, 0], values[1:, 1]).statistic
    assert actual.correlation == pytest.approx(observed)
    assert actual.p == (1 + (abs(expected) >= abs(observed) - 1e-12).sum()) / (len(expected) + 1)


def test_signal_and_guard():
    rng = np.random.default_rng(31)
    x = rng.normal(size=730)
    y = np.roll(x, 1) + rng.normal(scale=0.2, size=730)
    actual = circular_placebo(np.column_stack([x, y]), 10)
    assert actual.p < 0.05
    assert actual.offsets.min() == 10
    assert actual.offsets.max() == 719
    with pytest.raises(ValueError):
        circular_placebo(np.column_stack([x, y]), 400)
    with pytest.raises(ValueError):
        circular_placebo(np.ones((30, 2)))


def test_registered_contract(context):
    actual = get("placebo").run(context)
    assert StudyResult.model_validate_json(actual.model_dump_json(by_alias=True)) == actual
    assert actual.provenance == context.provenance
