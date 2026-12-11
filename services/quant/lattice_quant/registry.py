"""Model registry (contract TL-05). Owned by the quant agent; the shape below is frozen.

A model turns aligned, cleaned input series into a StudyResult. Models never fetch data
and never touch the network: the API passes them pandas Series already cleaned and aligned.
"""
from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field

import pandas as pd
from lattice_contracts.models import Provenance, StudyDef, StudyResult


@dataclass(frozen=True)
class ModelContext:
    inputs: Mapping[str, pd.Series]        # name -> series indexed by UTC timestamps
    params: Mapping[str, object]           # validated against StudyDef.inputs
    range_from: str
    range_to: str
    provenance: list[Provenance] = field(default_factory=list)  # passed through into the result


RunFn = Callable[[ModelContext], StudyResult]


@dataclass(frozen=True)
class Model:
    definition: StudyDef
    version: str
    run: RunFn
    min_obs: int = 30  # below this the API answers 422 insufficient_data


_REGISTRY: dict[str, Model] = {}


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
    if not effect_ok:
        return "not_significant"
    if q < 0.05:
        return "significant"
    if q < 0.15:
        return "weak"
    return "not_significant"
