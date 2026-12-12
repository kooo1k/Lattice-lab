import pytest

from app import ledger


@pytest.fixture(autouse=True)
def isolated_research_ledger(tmp_path, monkeypatch):
    monkeypatch.setattr(ledger, "LEDGER_DB", tmp_path / "research-ledger.sqlite3")
