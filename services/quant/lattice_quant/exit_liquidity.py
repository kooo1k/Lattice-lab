"""Per-holding exit checks against explicitly supplied pool state and quote-token USD marks."""
from collections.abc import Mapping

from lattice_contracts.models import LensPayload, MethodInfo, Range, Stat, StudyDef, StudyInput, StudyResult

from lattice_quant.amm import Concentrated, finite, max_input, pool_from_mapping, quote_sell, sell_capacity
from lattice_quant.pool_depth import model_assumptions, snapshot_time
from lattice_quant.registry import Model, ModelContext, register
from lattice_quant.study_helpers import VERSION


def check_exits(holdings: object, max_impact_pct: float = 2) -> tuple[list[list], list[Stat], str]:
    limit = finite(max_impact_pct, "maxImpactPct", positive=True) / 100
    if limit >= 1 or not isinstance(holdings, list) or not holdings:
        raise ValueError("exit check requires nonempty holdings and 0<maxImpactPct<100")
    rows, statistics, seen = [], [], set()
    unknown, failed = False, False
    for holding in holdings:
        if not isinstance(holding, Mapping) or not isinstance(holding.get("asset"), str):
            raise ValueError("each holding needs asset, amount, pool and quote_usd")
        asset = holding["asset"]
        if not asset or asset in seen:
            raise ValueError("aggregate holdings to one unique asset row before checking exits")
        seen.add(asset)
        amount = finite(holding.get("amount"), "holding amount")
        if amount == 0:
            rows.append([asset, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, "no_position"])
            continue
        if holding.get("pool") is None or holding.get("quote_usd") is None:
            unknown = True
            rows.append([asset, amount, None, None, amount, None, None, None, "unpriced_or_no_pool"])
            continue
        pool = pool_from_mapping(holding["pool"])
        usd = finite(holding["quote_usd"], "quote_usd", positive=True)
        allowed = max_input(pool, limit)
        sellable = min(amount, allowed)
        approved = quote_sell(pool, sellable)
        remaining = max(0.0, amount - sellable)
        range_exhausted = isinstance(pool, Concentrated) and amount > sell_capacity(pool)
        full = None if range_exhausted else quote_sell(pool, amount)
        passes = remaining <= max(1e-12 * amount, 1e-300)
        status = "within_limit" if passes else ("range_exhausted" if range_exhausted else "exceeds_impact")
        failed |= not passes
        rows.append([asset, amount, allowed, sellable, remaining,
                     None if full is None else full.amount_out * usd,
                     approved.amount_out * usd,
                     None if full is None else 100 * full.impact, status])
        statistics.append(Stat(name=f"{asset} sellable fraction", value=sellable / amount,
                               ci=(sellable / amount, sellable / amount)))
    return rows, statistics, "fails" if failed else ("conditional" if unknown else "passes")


def run(ctx: ModelContext) -> StudyResult:
    stamp = snapshot_time(ctx)
    threshold = finite(ctx.params.get("maxImpactPct", 2), "maxImpactPct", positive=True)
    rows, statistics, verdict = check_exits(ctx.params.get("holdings"), threshold)
    return StudyResult(
        study_id="exit_liquidity", params={"maxImpactPct": threshold, "as_of": stamp},
        range=Range(from_=ctx.range_from, to=ctx.range_to), verdict=verdict, stats=statistics,
        payload=LensPayload(lens="table", title="Holdings exit capacity", data={
            "columns": ["asset", "holding_qty", "capacity_qty", "permitted_qty", "unfilled_qty",
                        "full_exit_usd", "permitted_exit_usd", "full_exit_shortfall_pct", "status"],
            "rows": rows}),
        method=MethodInfo(model="exit_liquidity", version=VERSION,
                          formula="permitted_qty=min(holding,max_input_at_impact_limit)",
                          assumptions=model_assumptions()), provenance=ctx.provenance,
        python_snippet="from lattice_quant.exit_liquidity import check_exits\n"
        f"rows, stats, verdict = check_exits(holdings, max_impact_pct={threshold!r})\nprint(rows, verdict)")


register(Model(StudyDef(id="exit_liquidity", name="Exit liquidity", category="onchain", placement="lens",
                        question="Can each holding exit through the supplied pool within the impact limit?",
                        method="AMM quotes; fee-inclusive shortfall; finite tick-range capacity",
                        inputs=[StudyInput(name="holdings", kind="choice"),
                                StudyInput(name="maxImpactPct", kind="number", default=2)]), VERSION, run, min_obs=1))
