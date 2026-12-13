"""Static validation tests for the QA-06 Locust load-test script."""
from __future__ import annotations

import ast
from pathlib import Path

LOCUSTFILE = Path(__file__).resolve().parents[1] / "loadtest" / "locustfile.py"


def test_loadtest_script_parses_and_uses_isolated_loadtest_workspace():
    src = LOCUSTFILE.read_text(encoding="utf-8")
    tree = ast.parse(src, filename=str(LOCUSTFILE))
    assert tree.body
    assert 'LATTICE_LOADTEST_WORKSPACE", "loadtest"' in src
    assert 'LATTICE_LOADTEST_URL' in src
    assert '"workspaceId": LOADTEST_WORKSPACE' in src
    # Never hard-code production workspace names in the load test
    assert '"workspaceId": "weekend"' not in src
    assert '"workspaceId": "macro"' not in src
    assert '"workspaceId": "default"' not in src
