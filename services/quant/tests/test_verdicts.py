import numpy as np
import pytest
from lattice_contracts.models import Stat
from statsmodels.stats.multitest import multipletests

from lattice_quant.registry import verdict_from_q
from lattice_quant.verdicts import adjust_fdr, correct_stats, evidence_verdict, grouped_fdr


@pytest.mark.parametrize("q,expected", [(0, "significant"), (0.049, "significant"),
                                       (0.05, "weak"), (0.149, "weak"),
                                       (0.15, "not_significant"), (1, "not_significant")])
def test_threshold_reference(q, expected):
    assert verdict_from_q(q) == expected
    assert verdict_from_q(q, False) == "not_significant"


@pytest.mark.parametrize("q", [np.nan, np.inf, -0.01, 1.01, True])
def test_invalid_uncertainty(q):
    with pytest.raises(ValueError):
        verdict_from_q(q)


def test_evidence_gates():
    assert evidence_verdict([0.001, 0.1]) == "weak"
    assert evidence_verdict([0.001, 0.5]) == "not_significant"
    assert evidence_verdict([0.001], stable=False) == "unstable"
    assert evidence_verdict([0.001], adequate=False) == "conditional"
    assert evidence_verdict([0.001], effect_ok=False) == "not_significant"
    with pytest.raises(ValueError):
        evidence_verdict([])


def test_bh_reference_whole_family_and_no_mutation():
    ps = [0.01, 0.04, 0.03, 0.002, 0.9]
    expected = multipletests(ps, method="fdr_bh")[1]
    np.testing.assert_allclose(adjust_fdr(ps), expected)
    original = [Stat(name=str(i), value=1, p=p) for i, p in enumerate(ps)]
    original.append(Stat(name="descriptive", value=3))
    corrected = correct_stats(original)
    np.testing.assert_allclose([s.q for s in corrected[:-1]], expected)
    assert all(s.q is None for s in original)
    assert corrected[-1].q is None
    assert not len(adjust_fdr([]))


def test_unequal_grouped_bh_reference():
    rng = np.random.default_rng(321)
    groups = rng.integers(0, 20, 400)
    ps = rng.uniform(size=len(groups))
    actual = grouped_fdr(ps, groups)
    for group in np.unique(groups):
        mask = groups == group
        np.testing.assert_allclose(actual[mask], multipletests(ps[mask], method="fdr_bh")[1])
