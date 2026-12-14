"""Replay historical market drawdowns on a wallet's current holdings (PF-04)."""

import math

from lattice_contracts.models import Assumption, StudyDef, StudyInput, StudyResult

from lattice_quant.helpers import ObservationShortfall
from lattice_quant.registry import Model, ModelContext, register
from lattice_quant.stress_replay import run as stress_replay

STUDY_ID = "portfolio_stress"
VERSION = "0.1.0"


def run(ctx: ModelContext) -> StudyResult:
    values = ctx.params["holdingValues"]
    if not isinstance(values, dict) or not values:
        raise ObservationShortfall("No priced holdings have sufficient observed history.", 0, 1)
    keys = list(values)
    covered = sum(values.values())
    total = float(ctx.params["portfolioValue"])
    if (any(not math.isfinite(v) or v <= 0 for v in values.values()) or not math.isfinite(total)
            or total <= 0 or covered > total + 1e-6):
        raise ValueError("Portfolio weights require positive priced positions and a consistent total value.")
    result = stress_replay(ModelContext(ctx.inputs, {
        "x": ctx.params["x"], "y": keys[0], "series": ",".join(keys[1:]), "windows": ctx.params["windows"],
        "weights": ",".join(str(values[k]) for k in keys),
    }, ctx.range_from, ctx.range_to, ctx.provenance, ctx.series_metadata))
    result.study_id = result.method.model = STUDY_ID
    result.method.version = VERSION
    result.method.assumptions.append(Assumption(
        name="Current holdings replayed at historical prices", ok=False,
        detail="These are scenarios for today's positions. The replay uses gross marked values before "
               "liquidity costs and does not describe what the wallet actually held in each window.",
    ))
    excluded = ctx.params.get("excludedHoldings", [])
    data = result.payload.data
    distribution = data["lossDistribution"]["stress"]
    data.update(portfolioValueUsd=total, coveredValueUsd=covered, pricedCoverage=min(covered / total, 1),
                excludedHoldings=excluded, finding=(
                    f"The covered holdings averaged a {distribution['mean']:.2f}% daily loss in the replayed stress periods."
                    if distribution["mean"] >= 0 else
                    f"The covered holdings averaged a {-distribution['mean']:.2f}% daily gain in the replayed stress periods."
                ))
    result.payload.title = "How would this wallet hold up in past market stress?"
    for item in [data, *data["windows"]]:
        for holding in item["topContributors"]:
            holding["lossContributionUsd"] = covered * holding["lossContribution"] / 100
    if excluded:
        data["finding"] += " Some holdings could not be replayed."
        result.verdict = "conditional"
    return result


register(Model(StudyDef(id=STUDY_ID, name="Portfolio stress replay", category="risk", placement="lens",
                        question="How would this wallet hold up in past market stress?",
                        method="Historical drawdown replay weighted by wallet holding values",
                        inputs=[StudyInput(name="wallet", kind="choice"),
                                StudyInput(name="x", kind="instrument", default="btc"),
                                StudyInput(name="windows", kind="number", default=5)]), VERSION, run, min_obs=60))
