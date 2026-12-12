"""Pool sell-depth pane from supplied state snapshots, without price fetching."""
from collections.abc import Mapping

import pandas as pd
from lattice_contracts.models import Assumption, MethodInfo, PaneLine, PanePayload, Range, Stat, StudyDef, StudyInput, StudyResult

from lattice_quant.amm import finite, max_input, pool_from_mapping
from lattice_quant.registry import Model, ModelContext, register
from lattice_quant.study_helpers import VERSION


def snapshot_time(ctx: ModelContext) -> str:
    if not ctx.provenance:
        raise ValueError("source provenance is required")
    stamp = pd.Timestamp(ctx.params.get("as_of", ctx.provenance[0].as_of))
    start, end = pd.Timestamp(ctx.range_from), pd.Timestamp(ctx.range_to)
    if any(t.tz is None for t in [stamp, start, end]) or start > end or not start <= stamp <= end:
        raise ValueError("snapshot as_of must be timezone-aware and inside the selected range")
    return stamp.tz_convert("UTC").isoformat()


def model_assumptions() -> list[Assumption]:
    return [Assumption(name="supplied pool state", ok=True,
                       detail="Normalized token units; price is quote/base; fees are fractions. "
                       "No routing, transfer taxes, MEV or intervening trades. Concentrated ranges "
                       "are nonoverlapping aggregate active-liquidity intervals, not individual LP positions."),
            Assumption(name="conditional mathematical quote", ok=True,
                       detail="Intervals [value,value] describe exact model calculations conditional "
                       "on supplied state, not market-execution confidence bounds. Data by CoinGecko API "
                       "when CoinGecko provenance is supplied.")]


def run(ctx: ModelContext) -> StudyResult:
    stamp = snapshot_time(ctx)
    current = ctx.params.get("pool")
    snapshots = ctx.params.get("snapshots", [{"as_of": stamp, "pool": current}])
    if not isinstance(snapshots, list) or not snapshots:
        raise ValueError("snapshots must be a nonempty list")
    levels = [finite(value, "impact percentage", positive=True)
              for value in str(ctx.params.get("impacts", "1,5,10")).split(",")]
    if len(levels) != len(set(levels)) or any(v >= 100 for v in levels):
        raise ValueError("impact levels must be distinct percentages below 100")
    points = [[] for _ in levels]
    previous = None
    for item in snapshots:
        if not isinstance(item, Mapping):
            raise ValueError("each snapshot needs as_of and pool")
        local = ModelContext(ctx.inputs, {"as_of": item.get("as_of")},
                             ctx.range_from, ctx.range_to, ctx.provenance)
        t = snapshot_time(local)
        if previous is not None and pd.Timestamp(t) <= previous:
            raise ValueError("snapshots must be ordered and unique")
        previous = pd.Timestamp(t)
        pool = pool_from_mapping(item.get("pool"))
        for level, line in zip(levels, points, strict=True):
            line.append((t, max_input(pool, level / 100)))
    statistics = [Stat(name=f"{level:g}% sell capacity (base tokens)", value=line[-1][1],
                       ci=(line[-1][1], line[-1][1])) for level, line in zip(levels, points, strict=True)]
    return StudyResult(study_id="pool_depth", params={"impacts": ",".join(map(str, levels))},
                       range=Range(from_=ctx.range_from, to=ctx.range_to), verdict="conditional", stats=statistics,
                       payload=PanePayload(title="Pool sell capacity (base tokens)", lines=[
                           PaneLine(name=f"{level:g}% all-in shortfall", points=line)
                           for level, line in zip(levels, points, strict=True)]),
                       method=MethodInfo(model="pool_depth", version=VERSION,
                                         formula="max dx with 1-dy/(dx*spot)<=impact, including fees",
                                         assumptions=model_assumptions()), provenance=ctx.provenance,
                       python_snippet="from lattice_quant.amm import pool_from_mapping, max_input\n"
                       "print(max_input(pool_from_mapping(pool), 0.01))")


register(Model(StudyDef(id="pool_depth", name="Pool depth", category="onchain", placement="pane",
                        question="How much base token can this pool absorb within an impact limit?",
                        method="Constant product or piecewise concentrated-liquidity sell simulation",
                        inputs=[StudyInput(name="pool", kind="choice"),
                                StudyInput(name="impacts", kind="choice", default="1,5,10")]), VERSION, run, min_obs=1))
