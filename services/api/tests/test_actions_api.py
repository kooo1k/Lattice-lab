from pathlib import Path

from fastapi.testclient import TestClient
from lattice_contracts.models import HypothesisResult

from app import actions
from app.main import app


def test_blink_serves_saved_evidence_and_opens_same_result(tmp_path, monkeypatch):
    monkeypatch.setattr(actions, "RESULT_DB", tmp_path / "results.sqlite3")
    root = Path(__file__).resolve().parents[3]
    result = HypothesisResult.model_validate_json((root / "contracts/fixtures/hypothesis_result.json").read_bytes())
    result.spec.claim = "<script>Does weekend trading predict the open?</script>"
    actions.save_result(result)
    client = TestClient(app, base_url="https://api.lattice.test")
    url = f"/actions/hypothesis/{result.id}"
    missing = client.get("/actions/hypothesis/unknown")
    assert missing.status_code == 404 and "message" in missing.json()
    get = client.get(url, headers={"Origin": "https://dial.to"})
    assert get.status_code == 200
    assert get.headers["access-control-allow-origin"] == "*"
    assert get.json()["title"] == result.spec.claim
    assert "Verdict:" in get.json()["description"] and result.tests[0].stats[0].name in get.json()["description"]
    assert client.get(get.json()["icon"]).status_code == 200
    assert get.json()["links"]["actions"][0]["type"] == "external-link"
    post = client.post(get.json()["links"]["actions"][0]["href"], json={}).json()
    assert post == {"type": "external-link", "externalLink": f"https://api.lattice.test/results/{result.id}"}
    view = client.get(post["externalLink"])
    assert view.status_code == 200 and "&lt;script&gt;" in view.text
    assert "<script>" not in view.text
    assert client.get("/actions.json").json()["rules"][0]["apiPath"] == "/actions/hypothesis/*"
    for path in (url, "/actions.json"):
        preflight = client.options(path, headers={"Origin": "https://dial.to", "Access-Control-Request-Method": "POST"})
        assert preflight.status_code == 204 and preflight.headers["access-control-allow-origin"] == "*"
