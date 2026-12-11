from dataclasses import replace
from time import perf_counter

import pytest
from lattice_contracts.models import StudyResult
from lattice_quant.registry import catalogue, get

STUDIES = ["unusualness", "granger", "structural_break_test", "structural_breaks",
           "walk_forward", "placebo", "adf_residuals"]


@pytest.mark.parametrize("study_id", STUDIES)
def test_runtime_contract_provenance_and_future_exclusion(context, study_id):
    assert study_id in [s.id for s in catalogue()]
    start = perf_counter()
    actual = get(study_id).run(context)
    assert perf_counter() - start < 2
    assert StudyResult.model_validate_json(actual.model_dump_json(by_alias=True)) == actual
    assert actual.provenance == context.provenance
    assert actual.python_snippet
    assert actual.stats[0].p is not None
    assert actual.stats[0].q is not None
    assert actual.verdict is not None
    # Same range, different future observations: all returned numbers must be identical.
    ctx = replace(context, range_to=context.inputs["x"].index[-100].isoformat())
    before = get(study_id).run(ctx)
    changed = {key: s.copy() for key, s in context.inputs.items()}
    for series in changed.values():
        series.iloc[-99:] = 100000
    after = get(study_id).run(replace(ctx, inputs=changed))
    assert before == after
