from scripts.export_recorded import RecordedRequest


def test_get_key_ignores_workspace_and_record_query_values():
    request = RecordedRequest("GET", "/ledger", {"workspaceId": "macro", "limit": "500", "record": "false"})
    assert request.canonical() == '{"method":"GET","path":"/ledger","query":{"limit":"500"}}'
    assert request.key() == "49af586acd4f23e24b4af636a2a7a265cf9300a966625f30ebe4677c1a466b12"


def test_post_key_sorts_nested_objects_and_preserves_nested_record_fields():
    request = RecordedRequest("POST", "/studies/run-batch", body={
        "workspaceId": "macro", "record": False, "items": [
            {"studyId": "adf", "workspaceId": "macro", "record": False,
             "params": {"z": 2, "label": "Bai–Perron"}},
        ],
    })
    assert request.canonical() == (
        '{"body":{"items":[{"params":{"label":"Bai–Perron","z":2},"record":false,'
        '"studyId":"adf","workspaceId":"macro"}]},"method":"POST","path":"/studies/run-batch"}'
    )
    assert request.key() == "fe9b2df14dcdcd4c31dc23949e0576eaa3fff1ca5bfaed2c5513c8455406cae1"
