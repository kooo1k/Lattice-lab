import numpy as np
import pytest
from arch.bootstrap import StationaryBootstrap
from lattice_quant.bootstrap import stationary_interval


def test_stationary_interval_arch_reference():
    # Synthetic paired observations, fixed seed; not market data.
    values = np.random.default_rng(31).normal(size=(80, 2))
    statistic = lambda a: np.mean(a[:, 0] - a[:, 1])
    result = stationary_interval(values, statistic, block_size=7, reps=199, seed=42)
    reference = StationaryBootstrap(7, values, seed=42).conf_int(
        statistic, reps=199, method="percentile", size=0.95)
    np.testing.assert_allclose(result.ci, reference[:, 0])
    assert result.estimate == pytest.approx(statistic(values))
    np.testing.assert_array_equal(result.draws, stationary_interval(
        values, statistic, block_size=7, reps=199, seed=42).draws)


def test_paired_resampling_preserves_identity():
    x = np.arange(30.0)
    result = stationary_interval(np.column_stack([x, 2 * x]),
                                 lambda a: np.mean(a[:, 1] - 2 * a[:, 0]), reps=99)
    assert result.ci == (0, 0)


@pytest.mark.parametrize("kwargs", [{"reps": 1}, {"block_size": 0},
                                   {"block_size": 50}, {"confidence": 1}])
def test_bad_options(kwargs):
    with pytest.raises(ValueError):
        stationary_interval(np.arange(30.0), np.mean, **kwargs)


def test_undefined_statistic():
    with pytest.raises(ValueError, match="undefined"):
        stationary_interval(np.arange(30.0), lambda a: np.nan, reps=9)


def test_vectorized_matches_scalar_reference():
    values = np.random.default_rng(66).normal(size=(80, 2))
    scalar = stationary_interval(values, lambda a: np.corrcoef(a.T)[0, 1], reps=199)
    from lattice_quant.correlation import _rho_batch

    vectorized = stationary_interval(values, lambda a: np.corrcoef(a.T)[0, 1], reps=199,
                                     vectorized_statistic=_rho_batch)
    np.testing.assert_allclose(vectorized.draws, scalar.draws, atol=1e-14)
    np.testing.assert_allclose(vectorized.ci, scalar.ci, atol=1e-14)
