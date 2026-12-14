import numpy as np
import pandas as pd
import pytest
from lattice_contracts.models import StudyDef
from lattice_quant.helpers import aligned_frame
from lattice_quant.registry import Model, catalogue, get, register


def test_alignment_reference():
    s = pd.Series(np.arange(30.0), index=pd.date_range("2026-01-01", periods=30, tz="UTC"))
    pd.testing.assert_frame_equal(aligned_frame({"x": s, "y": 2 * s}),
                                  pd.DataFrame({"x": s, "y": 2 * s}))


@pytest.mark.parametrize("problem", ["shift", "nan", "inf", "duplicate", "naive", "short"])
def test_reject_unclean_inputs(problem):
    s = pd.Series(np.arange(30.0), index=pd.date_range("2026-01-01", periods=30, tz="UTC"))
    t = s.copy()
    if problem == "shift":
        t.index = t.index + pd.Timedelta(days=1)
    elif problem in ("nan", "inf"):
        t.iloc[0] = float(problem)
    elif problem == "duplicate":
        t.index = pd.DatetimeIndex([t.index[0]] * 30)
    elif problem == "naive":
        t.index = t.index.tz_localize(None)
    else:
        s, t = s.iloc[:5], t.iloc[:5]
    with pytest.raises(ValueError):
        aligned_frame({"x": s, "y": t})


def test_registry_contract(monkeypatch):
    from lattice_quant import registry

    monkeypatch.setattr(registry, "_REGISTRY", {})
    definition = StudyDef(id="reference", name="Reference", category="test", placement="test",
                          question="Reference?", method="Reference")
    model = Model(definition, "0.1.0", lambda ctx: None)
    assert register(model) is model
    assert get("reference") is model
    assert catalogue() == [definition]
    with pytest.raises(ValueError, match="duplicate"):
        register(model)
    with pytest.raises(KeyError):
        get("unknown")


def test_display_labels_are_independent_of_prove_method(context):
    from dataclasses import replace

    from lattice_contracts.models import StudyResult
    from lattice_quant.registry import get

    granger = get("granger").run(context)
    assert granger.params["label"] == granger.payload.question == "Does X help forecast Y?"
    assert granger.params["methodName"] == get("granger").definition.method
    assert granger.method.model == "granger"
    assert granger.params["modelId"] == "granger"
    assert granger.params["modelVersion"] == get("granger").version == granger.method.version
    assert StudyResult.model_validate_json(granger.model_dump_json(by_alias=True)) == granger
    pane = get("rolling_corr_multi").run(replace(context, params={"window": "30D"}))
    assert pane.payload.title == pane.params["label"] == "Rolling correlation, 30 days"
    assert pane.params["methodName"] != pane.payload.title
