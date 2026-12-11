"""Adapters for statistical test results; no changes to the shared contracts."""
__test__ = False

import numpy as np
from lattice_contracts.models import (
    Assumption,
    MethodInfo,
    Range,
    Stat,
    StudyDef,
    StudyInput,
    StudyResult,
    TestPayload,
    TestStatistic,
)

from lattice_quant.registry import Model, ModelContext, RunFn, register, verdict_from_q
from lattice_quant.study_helpers import VERSION


def definition(study_id: str, question: str, method: str,
               extra: list[StudyInput] | None = None) -> StudyDef:
    return StudyDef(id=study_id, name=study_id.replace("_", " ").title(), category="test",
                    placement="test", question=question, method=method,
                    inputs=[StudyInput(name="x", kind="instrument"),
                            StudyInput(name="y", kind="instrument")] + (extra or []))


def result(ctx: ModelContext, study_id: str, question: str, statistic: Stat,
           formula: str, note: str, snippet: str, *,
           params: dict[str, str | float] | None = None,
           extra: list[Stat] | None = None,
           assumptions: list[Assumption] | None = None,
           effect_ok: bool = True) -> StudyResult:
    p = statistic.p
    if p is None or not np.isfinite([statistic.value, p]).all() or not 0 <= p <= 1:
        raise ValueError("test requires a finite statistic and valid p-value")
    statistic.q = p if statistic.q is None else statistic.q
    verdict = verdict_from_q(statistic.q, effect_ok)
    return StudyResult(
        study_id=study_id,
        params={**{k: str(ctx.params[k]) for k in ("x", "y") if k in ctx.params},
                **(params or {})}, range=Range(from_=ctx.range_from, to=ctx.range_to),
        verdict=verdict, stats=[statistic] + (extra or []),
        payload=TestPayload(question=question,
                            statistic=TestStatistic(name=statistic.name, value=statistic.value),
                            p=p, q=statistic.q, verdict=verdict, note=note),
        method=MethodInfo(model=study_id, version=VERSION, formula=formula,
                          assumptions=[Assumption(name="finite aligned UTC inputs", ok=True,
                                                  detail="Validated before testing.")]
                          + (assumptions or [])),
        provenance=ctx.provenance, python_snippet=snippet)


def install(study: StudyDef, run: RunFn) -> None:
    register(Model(study, VERSION, run))
