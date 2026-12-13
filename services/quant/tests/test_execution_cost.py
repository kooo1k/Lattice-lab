import pytest

from lattice_quant import execution_cost
from lattice_quant.execution_cost import CostCurve
from lattice_quant.registry import ModelContext


@pytest.mark.parametrize(("size", "interval", "reason"), [
    (1001, (0.00002, 0.00004), "insufficient trade sizes"),
    (9, (0.00002, 0.00004), "insufficient trade sizes"),
    (100, (-0.00002, 0.00004), "not distinguishable from zero"),
])
def test_reports_only_reserve_cap_for_unsupported_estimates(monkeypatch, size, interval, reason):
    curve = CostCurve("Concentrated pool", 10_000, 0., 0.00003, interval, 0.2, 30, 1000, 10)
    monkeypatch.setattr(execution_cost, "fit_execution_cost", lambda _: curve)
    result = execution_cost.run(ModelContext({}, {"executionCost": {"pool": "sample", "asOf": "2026-01-01"},
                                                  "notionalUsd": size}, "2026-01-01", "2026-01-02"))
    data = result.payload.data
    assert data["unavailableReason"] == reason
    assert data["rows"][0][3:7] == [None] * 4
    assert (data["smallestTradeUsd"], data["largestTradeUsd"]) == (10, 1000)
    assert len(result.stats) == 1 and result.stats[0].name == "Full-range reserve scenario cap (%)"
    assert curve.conservative_rate(size) == pytest.approx(size / (10_000 + size))


def test_conservative_quote_uses_the_interval_upper_endpoint():
    curve = CostCurve("Concentrated pool", 10_000, 0., 0.00003, (0.00002, 0.00004), 0.01, 30, 1000, 10)
    point, _, _ = curve.quote(100)
    assert point == pytest.approx(0.003)
    assert curve.conservative_rate(100) == pytest.approx(0.004)
