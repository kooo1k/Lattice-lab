import pytest
from scipy.stats import norm

from lattice_quant.evidence import DIRECTION_MISMATCH, evidence_note


@pytest.mark.parametrize(("effect", "sign"), [(0., None), (-.2, 1), (.2, -1)])
def test_evidence_note_for_zero_or_a_direction_mismatch(effect, sign):
    note = evidence_note(effect, .1, 50, "bp", "Yield change", [], expected_sign=sign)
    assert note["directionMismatch"] is True
    assert note["additionalObservations"] is None
    assert note["minimumDetectableEffect"] == pytest.approx(.1 * (norm.isf(.025) + norm.ppf(.8)))
    assert note["text"] == DIRECTION_MISMATCH


@pytest.mark.parametrize(("ratio", "additional"), [(.25, "far beyond any available history"),
                                                    (.5, 150), (2, "already detectable")])
def test_evidence_note_required_sample_is_capped_and_follows_the_requested_sign(ratio, additional):
    se = .1
    mde = se * (norm.isf(.025) + norm.ppf(.8))
    note = evidence_note(-ratio * mde, se, 50, "bp", "Yield change", [], expected_sign=-1)
    assert note["directionMismatch"] is False
    assert note["additionalObservations"] == additional
    if additional == "far beyond any available history":
        assert additional in note["text"]
