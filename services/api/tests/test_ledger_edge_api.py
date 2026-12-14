from fastapi.testclient import TestClient

from app.main import app


def test_edge_comparison_uses_recorded_weekend_sample_without_recording(monkeypatch):
    monkeypatch.setenv("LATTICE_FIXTURES", "1")
    monkeypatch.delenv("LATTICE_SNAPSHOT", raising=False)
    client = TestClient(app)
    reply = client.post("/studies/run", json={
        "studyId": "weekend_gap", "params": {"asset": "nvdax"}, "record": True, "workspaceId": "edge",
        "range": {"from": "2025-06-01T00:00:00Z", "to": "2026-12-11T00:00:00Z"},
    })
    assert reply.status_code == 200, reply.text
    ledger = client.get("/ledger", params={"workspaceId": "edge"}).json()
    sample = ledger["runs"][0]["range"]
    assert sample == reply.json()["range"]
    check = client.post("/studies/run", json={
        "studyId": "edge_change", "params": {"x": "nvdax_weekend_move", "y": "nvdax_monday_gap", "window": 26},
        "range": sample, "workspaceId": "edge",
    })
    assert check.status_code == 200, check.text
    latest = check.json()["payload"]["data"]["latest"]
    assert latest["previous"]["to"] < latest["current"]["from"] <= sample["to"]
    assert client.get("/ledger", params={"workspaceId": "edge"}).json() == ledger
