import json
import subprocess

from scripts.export_recorded import RecordedRequest, capture_browser_requests


def test_get_key_ignores_workspace_and_record_query_values():
    request = RecordedRequest("GET", "/ledger", {"workspaceId": "macro", "limit": "500", "record": "false"})
    assert request.canonical() == '{"method":"GET","path":"/ledger","query":{"limit":"500"}}'
    assert request.key() == "49af586acd4f23e24b4af636a2a7a265cf9300a966625f30ebe4677c1a466b12"


def test_post_key_sorts_nested_objects_and_strips_nested_record_fields():
    request = RecordedRequest("POST", "/studies/run-batch", body={
        "workspaceId": "macro", "record": False, "items": [
            {"studyId": "adf", "workspaceId": "macro", "record": True,
             "params": {"z": 2, "label": "Bai–Perron", "workspaceId": "test", "record": True}},
        ],
    })
    assert request.canonical() == (
        '{"body":{"items":[{"params":{"label":"Bai–Perron","z":2},"studyId":"adf"}]},'
        '"method":"POST","path":"/studies/run-batch"}'
    )
    assert request.key() == "60c8aee41bca295b463fdf9ec4f52c2239ae171611bc6bb1d02d68b7e792b35a"


def test_identity_strips_nested_array_fields_without_reordering_or_mutating_the_body():
    body = {"items": [[{"studyId": "kpss", "record": False}], [{"workspaceId": "macro", "studyId": "adf"}]]}
    request = RecordedRequest("POST", "/studies/run-batch", {"record": "false"}, body)
    assert request.identity() == {"method": "POST", "path": "/studies/run-batch",
                                  "body": {"items": [[{"studyId": "kpss"}], [{"studyId": "adf"}]]}}
    assert body["items"][0][0]["record"] is False


def test_passes_frontend_and_snapshot_api_origins_to_browser_capture(monkeypatch):
    def run(command, *, input, **kwargs):
        assert command[0] == "node"
        assert command[1].endswith("capture_recorded_requests.cjs")
        config = json.loads(input)
        assert config["webUrl"] == "https://demo.example.org"
        assert config["apiUrl"] == "http://127.0.0.1:8001"
        assert config["executablePath"] is None
        return subprocess.CompletedProcess(command, 0, '[{"method":"GET","path":"/health"}]')

    monkeypatch.setattr(subprocess, "run", run)
    assert capture_browser_requests("https://demo.example.org", "http://127.0.0.1:8001", None) == [
        {"method": "GET", "path": "/health"},
    ]
