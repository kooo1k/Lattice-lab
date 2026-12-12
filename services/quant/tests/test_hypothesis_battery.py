import json
from pathlib import Path

import numpy as np
import pytest
from lattice_contracts.models import HypothesisSpec, StudyResult
from scipy.stats import pearsonr

from lattice_quant.hypothesis_battery import choose_battery, claim_type, contemporaneous_placebo
from lattice_quant.registry import get


def spec(claim="X predicts Y", cause="return", effect="return"):
    return HypothesisSpec(claim=claim, cause={"instrument_id": "x", "transform": cause},
                          effect={"instrument_id": "y", "transform": effect}, direction="any",
                          sample={"from": "2024-01-01T00:00:00Z", "to": "2026-01-01T00:00:00Z", "freq": "1d"})


def test_claim_specific_reference_plans():
    assert claim_type(spec()) == "prediction"
    assert [t.study_id for t in choose_battery(spec())][:3] == ["granger", "walk_forward", "placebo"]
    assert choose_battery(spec("X correlates with Y"))[0].study_id == "correlation_test"
    assert choose_battery(spec("X and Y are cointegrated", "level", "level"))[0].study_id == "adf_residuals"
    path = Path(__file__).resolve().parents[3] / "contracts/fixtures/hypothesis_spec.json"
    weekend = HypothesisSpec.model_validate(json.loads(path.read_text()))
    assert claim_type(weekend) == "weekend"
    plan = choose_battery(weekend)
    assert len(plan) == 6
    assert len({t.study_id for t in plan}) == 6
    assert next(t for t in plan if t.study_id == "structural_break_test").role == "stability"
    assert "granger" not in [t.study_id for t in plan]  # pre-open x predicts same-week opening y


def test_unsafe_level_and_unknown_transform_rejected():
    with pytest.raises(ValueError, match="stationary"):
        choose_battery(spec("X predicts Y", "level", "level"))
    with pytest.raises(ValueError, match="unsupported"):
        choose_battery(spec(cause="unknown"))


def test_circular_placebo_numpy_scipy_reference(context):
    values = np.column_stack(list(context.inputs.values()))
    rho, p = contemporaneous_placebo(values)
    observed = pearsonr(values[:, 0], values[:, 1]).statistic
    shifted = [pearsonr(np.roll(values[:, 0], shift), values[:, 1]).statistic for shift in range(1, len(values))]
    assert rho == pytest.approx(observed)
    assert p == pytest.approx((1 + np.count_nonzero(abs(np.array(shifted)) >= abs(observed) - 1e-12)) / len(values))


@pytest.mark.parametrize("study_id", ["correlation_test", "correlation_placebo"])
def test_registered_adapter_contract(context, study_id):
    actual = get(study_id).run(context)
    assert actual.provenance == context.provenance
    assert StudyResult.model_validate_json(actual.model_dump_json(by_alias=True)) == actual
