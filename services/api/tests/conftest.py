import pytest

from app import ledger
from app.security import RATE_LIMITER


@pytest.fixture(autouse=True)
def isolated_research_ledger(tmp_path, monkeypatch):
    RATE_LIMITER.clear()
    monkeypatch.setattr(ledger, "LEDGER_DB", tmp_path / "research-ledger.sqlite3")
