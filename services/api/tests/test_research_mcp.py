import asyncio

import pytest
from fastapi.testclient import TestClient

from app.main import app

pytest.importorskip("mcp")
from research_mcp import build_server  # noqa: E402

DATES = {"start": "2025-12-11", "end": "2026-12-11"}


@pytest.fixture
def tools(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    return build_server(TestClient(app), "mcp-test")


def call(tools, name, **args):
    _, structured = asyncio.run(tools.call_tool(name, args))
    return structured


def test_research_round_trip(tools):
    instruments = call(tools, "discover_series", query="bitcoin")
    assert "btc" in {i["id"] for i in instruments["result"]}
    series = call(tools, "inspect_series", series_id="btc", field="price", **DATES)["result"][0]
    assert series["count"] and series["provenance"]["sample"]
    fit = call(tools, "estimate_relationship", outcome="btc", drivers=["us10y_real"], **DATES)
    assert fit["mode"] == "fixtures"
    result = fit["result"]
    assert result["seriesMetadata"]["us10y_real"]["unit"] == "bp"
    assert result["estimates"]["coefficients"][1]["ciLow"] is not None
    assert result["provenance"] and "payload" not in result
    history = call(tools, "research_history")["result"]
    replay = call(tools, "reproduce_study", run_id=history["runs"][0]["id"])["result"]
    assert replay["rerunComparison"]["dataHashMatches"]
    assert replay["estimates"] == result["estimates"]
    assert call(tools, "research_history")["result"]["runs"][0]["rerunCount"] == 1
    with pytest.raises(Exception, match="No supported study"):
        call(build_server(TestClient(app), "other"), "reproduce_study", run_id=history["runs"][0]["id"])


def test_stability_and_validation(tools):
    args = dict(outcome="btc", driver="sol", metric="correlation", **DATES)
    stability = call(tools, "measure_stability", **args)["result"]
    assert stability["estimates"]["latest"]["ci"]
    assert "points" not in stability["estimates"]
    with pytest.raises(Exception, match="distinct"):
        call(tools, "estimate_relationship", outcome="btc", drivers=["btc"], **DATES)
    with pytest.raises(Exception, match="End date"):
        call(tools, "measure_stability", **{**args, "end": DATES["start"]})
    assert len(call(tools, "research_history")["result"]["runs"]) == 1


def test_evidence_resource_is_discoverable(tools):
    definitions = asyncio.run(tools.list_tools())
    (resource,) = asyncio.run(tools.list_resources())
    assert resource.mimeType == "text/html;profile=mcp-app"
    assert {t.name for t in definitions if t.meta and t.meta["ui"]["resourceUri"] == str(resource.uri)} == {
        "estimate_relationship",
        "measure_stability",
        "reproduce_study",
    }
    (view,) = asyncio.run(tools.read_resource(str(resource.uri)))
    assert "ui/notifications/tool-result" in view.content
    assert "Data by CoinGecko API" in view.content
