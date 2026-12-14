"""Model registry (contract TL-05). Owned by the quant agent; the shape below is frozen.

A model turns aligned, cleaned input series into a StudyResult. Models never fetch data
and never touch the network: the API passes them pandas Series already cleaned and aligned.
"""
from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from functools import wraps

import pandas as pd
from lattice_contracts.models import LensPayload, PanePayload, Provenance, StudyDef, StudyResult, TestPayload

from lattice_quant.series_units import encode_series_metadata


@dataclass(frozen=True)
class ModelContext:
    inputs: Mapping[str, pd.Series]        # name -> series indexed by UTC timestamps
    params: Mapping[str, object]           # validated against StudyDef.inputs
    range_from: str
    range_to: str
    provenance: list[Provenance] = field(default_factory=list)  # passed through into the result
    series_metadata: Mapping[str, Mapping[str, str]] = field(default_factory=dict)


RunFn = Callable[[ModelContext], StudyResult]


@dataclass(frozen=True)
class Model:
    definition: StudyDef
    version: str
    run: RunFn
    min_obs: int = 30  # below this the API answers 422 insufficient_data

    def __post_init__(self) -> None:
        run = self.run

        @wraps(run)
        def labelled(ctx: ModelContext) -> StudyResult:
            from lattice_quant.regression_warnings import REGRESSIONS, run_with_warnings

            study_id = self.definition.id
            tested = run_with_warnings(run, ctx) if study_id in REGRESSIONS else run(ctx)
            tested.method.version = self.version
            result = label_result(tested, self.definition)
            if ctx.series_metadata:
                result.params.setdefault("seriesMetadata", encode_series_metadata(dict(ctx.series_metadata)))
            return result

        object.__setattr__(self, "run", labelled)


_REGISTRY: dict[str, Model] = {}

_TEST_LABELS = {
    "adf_residuals": "Do changes in the model's errors persist over time?",
    "granger": "Does X help forecast Y?",
    "placebo": "Is the observed link stronger than shifted comparisons?",
    "weekend_sensitivity": "Does the weekend move predict more than the pre-open price?",
    "weekend_walk_forward": "Did the weekend model improve forecasts on later weekends?",
    "weekend_placebo": "Did the weekend link beat shifted comparisons?",
    "weekend_bootstrap": "Does the weekend link hold when weeks are resampled?",
}


def _window_label(value: str | float) -> str:
    if isinstance(value, str):
        windows = []
        for part in value.split(","):
            if part.lower().endswith(("d", "h")) and part[:-1].isdigit():
                unit = "day" if part[-1].lower() == "d" else "hour"
                windows.append(f"{part[:-1]} {unit}{'' if int(part[:-1]) == 1 else 's'}")
            else:
                windows.append(part)
        return ", ".join(windows)
    return f"{value:g} observations"


def label_result(result: StudyResult, definition: StudyDef | None = None) -> StudyResult:
    """Use existing wire fields so display labels survive nested result serialization."""
    definition = definition if definition is not None else get(result.study_id).definition
    payload = result.payload
    if isinstance(payload, TestPayload) or definition.placement == "test":
        label = _TEST_LABELS.get(result.study_id, definition.question)
        if isinstance(payload, TestPayload):
            payload.question = label
        elif isinstance(payload, LensPayload):
            payload.title = label
            if payload.data.get("rows"):
                payload.data["rows"][0][0] = label
    elif isinstance(payload, PanePayload):
        if result.study_id in ("rolling_beta", "rolling_corr_multi"):
            name = "Rolling beta" if result.study_id == "rolling_beta" else "Rolling correlation"
            label = f"{name}, {_window_label(result.params['window'])}"
        else:
            label = payload.title
        payload.title = label
    elif isinstance(payload, LensPayload):
        label = payload.title
    else:
        label = definition.name
    result.params["label"] = label
    result.params["methodName"] = definition.method
    return identify_result(result)


def identify_result(result: StudyResult) -> StudyResult:
    """Expose the stable registry ID separately from the displayed model name."""
    result.params.update(modelId=result.study_id, modelVersion=result.method.version)
    return result


def register(model: Model) -> Model:
    sid = model.definition.id
    if sid in _REGISTRY:
        raise ValueError(f"duplicate study id: {sid}")
    _REGISTRY[sid] = model
    return model


def get(study_id: str) -> Model:
    return _REGISTRY[study_id]


def catalogue() -> list[StudyDef]:
    return [m.definition for m in _REGISTRY.values()]


def verdict_from_q(q: float, effect_ok: bool = True) -> str:
    """Shared verdict rule (QE-29). q is the false-discovery-adjusted p-value."""
    from lattice_quant.verdicts import from_q

    return from_q(q, effect_ok)
