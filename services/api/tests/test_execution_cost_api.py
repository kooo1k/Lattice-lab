import json
from pathlib import Path

import httpx
import numpy as np
import pytest
import statsmodels.api as sm
from fastapi.testclient import TestClient
from lattice_contracts.models import StudyResult
from lattice_data.adapters.coingecko import CoinGeckoAdapter
from lattice_data.coingecko_client import CoinGeckoClient
from lattice_data.recorded_fixtures import RECORDED_AS_OF, make_recorded_coingecko_transport
from lattice_quant.amm import ConstantProduct, quote_sell

from app.main import app
from app.provider import DataProvider


POOL = "49iMatQtoyabsYAQc8GafVq6aeBFVDxSRH44oiatyyw6"
BASE = "Xsc9qvGR1efVDFGLrVsmkzv3qi45LTBjeUKSPmx9qEh"


@pytest.mark.parametrize("constant", [False, True])
def test_execution_cost_endpoint_matches_independent_reference(monkeypatch, constant):
    recorded = make_recorded_coingecko_transport()
    trades = json.loads((Path(__file__).parent / "fixtures/coingecko_pool_trades.json").read_text(encoding="utf-8"))
    assert trades["sample"]
    reads = []

    def get(request):
        if request.url.path.endswith("/trades"):
            reads.append(request.url.path)
            return httpx.Response(200, json=trades)
        reply = recorded.handle_request(request)
        if constant and reply.is_success:
            obj = reply.json()
            obj["data"]["relationships"]["dex"]["data"]["id"] = "raydium-cpmm"
            return httpx.Response(200, json=obj)
        return reply

    cg = CoinGeckoClient(api_key="", transport=httpx.MockTransport(get), now_fn=lambda: RECORDED_AS_OF)
    provider = DataProvider([CoinGeckoAdapter(cg)], fixture_mode=True)
    monkeypatch.setattr("app.main.get_provider", lambda: provider)
    params = {"pool": POOL, "notionalUsd": 1000, "feeBps": 10}
    if constant:
        params.update(poolState={"kind": "constant_product", "base_reserve": 1000, "quote_reserve": 100000,
                                 "fee": 0.001}, as_of=RECORDED_AS_OF.isoformat())
    response = TestClient(app).post("/studies/run", json={"studyId": "execution_cost", "params": params,
                                                         "range": {"from": "2026-12-10", "to": "2026-12-12"}})
    assert response.status_code == 200, response.text
    result = StudyResult.model_validate(response.json())
    quote = dict(zip(result.payload.data["columns"], result.payload.data["rows"][0], strict=True))
    if constant:
        pool = ConstantProduct(1000, 100000, 0.001)
        amount = 1000 / (pool.price * 1.0043316124930219)
        assert quote["impactPct"] == pytest.approx(100 * (quote_sell(pool, amount).impact - pool.fee))
        assert result.payload.data["appliedCostBoundBps"] == pytest.approx(10_000 * quote_sell(pool, amount).impact)
        assert quote["method"] == "Constant product from reserves"
        assert result.payload.data["impactPoints"] == result.payload.data["impactBand"] == []
        assert not reads
    else:
        points = [row["attributes"] for row in reversed(trades["data"])]
        volume, prices, side = np.asarray([
            (float(row["volume_in_usd"]), float(row["price_from_in_usd"]), -1)
            if row["from_token_address"] == BASE else
            (float(row["volume_in_usd"]), float(row["price_to_in_usd"]), 1) for row in points
        ]).T
        reference = sm.OLS(side[1:] * (prices[1:] / prices[:-1] - 1), sm.add_constant(volume[1:])).fit(
            cov_type="HAC", cov_kwds={"maxlags": 3, "use_correction": True}, use_t=False)
        assert result.stats[1].value == pytest.approx(reference.params[1])
        assert result.stats[1].ci == pytest.approx(reference.conf_int()[1])
        scatter = result.payload.data["impactPoints"]
        assert [row["tradeSizeUsd"] for row in scatter] == pytest.approx(volume[1:])
        assert [row["impactBps"] for row in scatter] == pytest.approx(
            10_000 * side[1:] * (prices[1:] / prices[:-1] - 1))
        band = result.payload.data["impactBand"]
        sizes = np.array([row["tradeSizeUsd"] for row in band])
        assert sizes[[0, -1]] == pytest.approx([volume[1:].min(), volume[1:].max()])
        prediction = reference.get_prediction(sm.add_constant(sizes))
        assert [row["fitBps"] for row in band] == pytest.approx(prediction.predicted_mean * 10_000)
        assert np.array([(row["ciLowBps"], row["ciHighBps"]) for row in band]) == pytest.approx(
            prediction.conf_int() * 10_000)
        assert quote["ciLowPct"] <= quote["impactPct"] <= quote["ciHighPct"] <= quote["upperBoundPct"]
        assert quote["method"] == "Concentrated liquidity from pool trades"
        assert reads == [f"/api/v3/onchain/networks/solana/pools/{POOL}/trades"]
        assert result.provenance[1].sample and result.provenance[1].endpoint.endswith("/trades")


def test_execution_cost_endpoint_with_unknown_fee_keeps_impact_only(monkeypatch):
    cg = CoinGeckoClient(api_key="", transport=make_recorded_coingecko_transport(), now_fn=lambda: RECORDED_AS_OF)
    provider = DataProvider([CoinGeckoAdapter(cg)], fixture_mode=True)
    monkeypatch.setattr("app.main.get_provider", lambda: provider)
    response = TestClient(app).post("/studies/run", json={"studyId": "execution_cost",
        "params": {"pool": POOL, "notionalUsd": 1000}, "range": {"from": "2026-12-10", "to": "2026-12-12"}})
    assert response.status_code == 200, response.text
    data = response.json()["payload"]["data"]
    assert data["feeKnown"] is False and data["feeBps"] is None and data["feeReason"]
    assert data["calibration"]["fee"] is None
    assert data["impactBoundBps"] > 0 and data["appliedCostBoundBps"] is None
    assert data["costLabel"].startswith("fee unknown")
