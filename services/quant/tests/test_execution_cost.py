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
    assert result.stats[-1].name == "Full-range reserve scenario cap (%)"
    cap = size / (10_000 + size)
    if reason == "not distinguishable from zero":
        assert data["boundLabel"] == "at most 40 bp (95%)"
        assert data["ciUpperBoundBps"] == pytest.approx(40)
        assert curve.conservative_rate(size) == pytest.approx(min(cap, 0.004))
    else:
        assert len(result.stats) == 1 and data["ciUpperBoundBps"] is None
        assert curve.conservative_rate(size) == pytest.approx(cap)


def test_conservative_quote_uses_the_interval_upper_endpoint():
    curve = CostCurve("Concentrated pool", 10_000, 0., 0.00003, (0.00002, 0.00004), 0.01, 30, 1000, 10)
    point, _, _ = curve.quote(100)
    assert point == pytest.approx(0.003)
    assert curve.conservative_rate(100) == pytest.approx(0.004)


@pytest.mark.parametrize("fee", [.001, 0., None])
def test_quote_separates_fee_from_trade_impact(monkeypatch, fee):
    curve = CostCurve("Concentrated pool", 100_000, fee, .0000005, (-.0000001, .00000073), .2, 30, 1000, 10)
    monkeypatch.setattr(execution_cost, "fit_execution_cost", lambda _: curve)
    result = execution_cost.run(ModelContext({}, {"executionCost": {"pool": "sample", "asOf": "2026-01-01"},
                                                  "notionalUsd": 100}, "2026-01-01", "2026-01-02"))
    data = result.payload.data
    assert data["impactBoundBps"] == pytest.approx(.73)
    assert data["rows"][0][3:7] == [None] * 4
    if fee is None:
        assert data["feeKnown"] is False and data["feeBps"] is None and data["appliedCostBoundBps"] is None
        assert data["costLabel"] == "fee unknown + impact at most 0.73 bp (95%)"
        with pytest.raises(ValueError, match="fee unknown"):
            curve.conservative_rate(100)
    else:
        total_bps = 10_000 * fee + .73
        assert data["appliedCostBoundBps"] == pytest.approx(total_bps)
        assert data["costLabel"] == f"fee {fee * 10_000:g} bp + impact at most 0.73 bp (95%) = at most {total_bps:g} bp"
        assert curve.conservative_rate(100) * 10_000 == pytest.approx(total_bps)


def test_unknown_fee_is_authoritative_even_with_a_numeric_placeholder():
    assert execution_cost.fee_rate({"feeKnown": False, "feeBps": 0, "fee": 0}) is None
