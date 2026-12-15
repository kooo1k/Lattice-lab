from pathlib import Path
from urllib.parse import parse_qs, urlsplit

import pytest
from fastapi.testclient import TestClient
from lattice_contracts.models import HypothesisResult, StudyResult
from lattice_data.recorded_fixtures import make_recorded_coingecko_adapter

from app import actions
from app import ledger
from app.main import app
from app.provider import DataProvider
from app.studies import get_study_evaluator


def test_deployment_factory_places_both_databases_on_the_mounted_volume(tmp_path, monkeypatch):
    directory = tmp_path / "mount"
    monkeypatch.setenv("LATTICE_DATA_DIR", str(directory))
    monkeypatch.setattr(actions, "RESULT_DB", actions.RESULT_DB)
    monkeypatch.setattr(ledger, "LEDGER_DB", ledger.LEDGER_DB)
    assert actions.mounted_app() is app
    assert actions.RESULT_DB == directory / "shared-results.sqlite3"
    assert TestClient(app).get("/ledger").status_code == 200
    assert ledger.LEDGER_DB == directory / "research-ledger.sqlite3"
    assert ledger.LEDGER_DB.is_file()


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
    assert "Data by CoinGecko API · FRED" in get.json()["description"]
    assert client.get(get.json()["icon"]).status_code == 200
    assert get.json()["links"]["actions"][0]["type"] == "external-link"
    post = client.post(get.json()["links"]["actions"][0]["href"], json={}).json()
    assert post == {"type": "external-link", "externalLink": f"https://api.lattice.test/results/{result.id}"}
    assert "Data by CoinGecko API · FRED" in client.get(post["externalLink"]).text
    view = client.get(post["externalLink"])
    assert view.status_code == 200 and "&lt;script&gt;" in view.text
    assert "<script>" not in view.text
    assert client.get("/actions.json").json()["rules"][0]["apiPath"] == "/actions/hypothesis/*"
    for path in (url, "/actions.json"):
        preflight = client.options(path, headers={"Origin": "https://dial.to", "Access-Control-Request-Method": "POST"})
        assert preflight.status_code == 204 and preflight.headers["access-control-allow-origin"] == "*"


@pytest.mark.parametrize(("study_id", "params"), [
    ("weekend_gap", {"asset": "nvdax"}),
    ("model_fit", {"y": "nvda_monday_gap", "terms": ["weekend"], "estimator": "HAC", "hacLags": 3}),
])
def test_study_blink_round_trips_the_api_result(tmp_path, monkeypatch, study_id, params):
    provider = DataProvider([make_recorded_coingecko_adapter()], fixture_mode=True)
    monkeypatch.setattr("app.main.get_provider", lambda: provider)
    monkeypatch.setattr(actions, "RESULT_DB", tmp_path / "results.sqlite3")
    monkeypatch.delenv("LATTICE_WEB_ORIGIN", raising=False)
    if study_id == "model_fit":
        monkeypatch.setenv("LATTICE_WEB_ORIGIN", "https://web.lattice.test/")
    web_origin = "https://web.lattice.test" if study_id == "model_fit" else "https://latticelab.vercel.app"
    get_study_evaluator().clear_cache()
    client = TestClient(app, base_url="https://api.lattice.test")
    response = client.post("/studies/run", json={"studyId": study_id, "params": params,
                                               "range": {"from": "2026-09-02", "to": "2026-12-11"}})
    assert response.status_code == 200, response.text
    body = response.json()
    result = StudyResult.model_validate(body)
    share = client.post("/studies/share", json=body)
    assert share.status_code == 201, share.text
    result_id = share.json()["id"]
    assert client.post("/studies/share", json=body).json() == share.json()
    action_url = f"https://api.lattice.test/actions/study/{result_id}"
    assert parse_qs(urlsplit(share.json()["blinkUrl"]).query)["action"] == [f"solana-action:{action_url}"]

    response = client.get(action_url, headers={"Origin": "https://dial.to"})
    assert response.status_code == 200
    assert response.headers["access-control-allow-origin"] == "*"
    metadata = response.json()
    assert metadata["title"] == result.params["label"]
    assert "Verdict: conditional" in metadata["description"]
    assert "Sample data." in metadata["description"] and "Data by CoinGecko API · FRED" in metadata["description"]
    headline = f"R²: {result.payload.fit.r2:.4g}" if study_id == "model_fit" else f"Monday-gap beta: {result.stats[0].value:.4g}"
    assert headline in metadata["description"]
    button = metadata["links"]["actions"][0]
    assert button["type"] == "external-link"
    assert button["href"] == f"{web_origin}/study-results/{result_id}"
    opened = client.post(action_url).json()
    assert opened == {"type": "external-link", "externalLink": button["href"]}
    page = client.get(f"/study-results/{result_id}")
    assert page.status_code == 200 and headline in page.text and "Data by CoinGecko API · FRED" in page.text
    assert f'href="/studies/shared/{result_id}"' in page.text
    key = body["params"]["reproducibilityKey"]
    assert f'href="{web_origin}/rerun?key={key}"' in page.text
    with ledger._PREVIEW_LOCK:
        ledger._PREVIEWS.pop(key, None)
    replay = client.post("/studies/rerun", json={"reproducibilityKey": key})
    assert replay.status_code == 200, replay.text
    assert all(item["matches"] for item in replay.json()["rerunComparison"]["outputs"])
    assert client.get(f"/studies/shared/{result_id}").json() == body
    assert client.get(f"/actions/hypothesis/{result_id}").status_code == 404
    assert client.get("/actions/study/study_missing").status_code == 404
    preflight = client.options(action_url, headers={"Origin": "https://dial.to", "Access-Control-Request-Method": "POST"})
    assert preflight.status_code == 204 and preflight.headers["access-control-allow-origin"] == "*"
    assert {"pathPattern": "/study-results/*", "apiPath": "/actions/study/*"} in client.get("/actions.json").json()["rules"]


def test_study_without_stats_can_be_shared_without_inventing_a_number(tmp_path, monkeypatch):
    monkeypatch.setattr(actions, "RESULT_DB", tmp_path / "results.sqlite3")
    client = TestClient(app, base_url="https://api.lattice.test")
    root = Path(__file__).resolve().parents[3]
    result = StudyResult.model_validate_json((root / "contracts/fixtures/study_weekend_gap.json").read_bytes())
    result.stats.clear()
    result.params["label"] = "<script>My study</script>"
    response = client.post("/studies/share", json=result.model_dump(mode="json", by_alias=True))
    assert response.status_code == 201
    result_id = response.json()["id"]
    assert "No computed headline number." in client.get(f"/actions/study/{result_id}").json()["description"]
    page = client.get(f"/study-results/{result_id}")
    assert "&lt;script&gt;My study&lt;/script&gt;" in page.text and "<script>" not in page.text
