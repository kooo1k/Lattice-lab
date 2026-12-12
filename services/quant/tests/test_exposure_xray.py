from dataclasses import replace

import numpy as np
import pandas as pd
import pytest
from lattice_contracts.models import StudyResult
from statsmodels.stats.multitest import multipletests

from lattice_quant.exposure import fit_exposure
from lattice_quant.exposure_xray import weights_from_mapping, xray
from lattice_quant.registry import get


def sample(context):
    rng = np.random.default_rng(65)
    index = context.inputs["x"].index
    factors = pd.DataFrame(rng.normal(size=(len(index), 2)), index=index, columns=["market", "rates"])
    common = rng.normal(scale=0.4, size=len(index))
    assets = pd.DataFrame({"asset_a": factors.to_numpy() @ [1.2, -0.5] + common,
                           "asset_b": factors.to_numpy() @ [0.4, 0.8] + common
                           + rng.normal(scale=0.2, size=len(index))}, index=index)
    return assets, factors


def test_weighted_loadings_group_covariance_and_risk_identity(context):
    assets, factors = sample(context)
    weights = {"asset_a": 0.6, "asset_b": 0.4}
    actual = xray(assets, factors, weights, {"asset_a": "crypto", "asset_b": "crypto"})
    a, b = fit_exposure(assets.asset_a.to_numpy(), factors), fit_exposure(assets.asset_b.to_numpy(), factors)
    np.testing.assert_allclose(actual.portfolio.coefficients, 0.6 * a.coefficients + 0.4 * b.coefficients)
    group_rows = [r for r in actual.rows if r[0] == "group"]
    np.testing.assert_allclose([r[6] for r in group_rows], actual.portfolio.coefficients[1:])
    np.testing.assert_allclose([[r[7], r[8]] for r in group_rows], actual.portfolio.ci[1:])
    # Correlated residuals make summing individual variance terms incorrect.
    assert not np.allclose(actual.portfolio.covariance, 0.6 ** 2 * a.covariance + 0.4 ** 2 * b.covariance)
    unique_holdings = {r[1]: r[11] for r in actual.rows if r[0] == "holding"}
    assert sum(unique_holdings.values()) == pytest.approx(1)
    np.testing.assert_allclose([r[10] for r in actual.rows],
                               multipletests([r[9] for r in actual.rows], method="fdr_bh")[1])


def test_signed_hedge_and_missing_cash(context):
    assets, factors = sample(context)
    result = xray(assets, factors, {"asset_a": 1.2, "asset_b": -0.2})
    assert all(r[7] <= r[8] for r in result.rows)
    with pytest.raises(ValueError, match="cash"):
        weights_from_mapping({"asset_a": 0.5})


def test_explicit_constant_cash_and_all_cash(context):
    assets, factors = sample(context)
    assets["cash"] = 0.0
    result = xray(assets, factors, {"asset_a": 0.6, "cash": 0.4})
    cash = [row for row in result.rows if row[0] == "holding" and row[1] == "cash"]
    assert all(row[6] == 0 and row[7] == 0 and row[8] == 0 and row[9] == 1 for row in cash)
    pure_cash = xray(assets, factors, {"cash": 1})
    assert all(row[-1] is None for row in pure_cash.rows)


def test_registration_contract_and_range(context):
    assets, factors = sample(context)
    inputs = {**{name: assets[name] for name in assets}, **{name: factors[name] for name in factors}}
    ctx = replace(context, inputs=inputs, params={"weights": {"asset_a": 0.6, "asset_b": 0.4},
                  "factors": "market,rates", "groups": {"asset_a": "crypto", "asset_b": "crypto"}})
    actual = get("exposure_xray").run(ctx)
    assert StudyResult.model_validate_json(actual.model_dump_json(by_alias=True)) == actual
    assert actual.provenance == ctx.provenance
    portfolio_q = {row[5]: row[10] for row in actual.payload.data["rows"] if row[0] == "portfolio"}
    assert all(stat.q == portfolio_q[stat.name] for stat in actual.stats[2:-1])
    cut = replace(ctx, range_to=assets.index[-100].isoformat())
    before = get("exposure_xray").run(cut)
    changed = {name: series.copy() for name, series in inputs.items()}
    for series in changed.values():
        series.iloc[-99:] += 1000
    assert get("exposure_xray").run(replace(cut, inputs=changed)) == before
