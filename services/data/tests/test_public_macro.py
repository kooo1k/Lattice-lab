from datetime import UTC, datetime

import pytest

from lattice_data.adapters.public_macro import reference_observations, repo_observations


def test_sofr_release_day_and_revision_clock_follow_ny_fed_schedule():
    rows = [
        {"effectiveDate": "2026-03-06", "percentRate": 4.10, "revisionIndicator": ""},
        {"effectiveDate": "2026-03-09", "percentRate": 4.12, "revisionIndicator": "R"},
        {"effectiveDate": "2026-03-10", "percentRate": 4.14, "revisionIndicator": ""},
    ]
    points = reference_observations(rows, "sofr")
    assert points == [
        (datetime(2026, 3, 9, 12, tzinfo=UTC), 4.10),
        (datetime(2026, 3, 10, 18, 30, tzinfo=UTC), 4.12),
        (datetime(2026, 3, 11, 12, tzinfo=UTC), 4.14),
    ]


def test_daily_repo_totals_wait_for_last_result_and_exclude_exercises():
    transaction = {"auctionStatus": "Results", "term": "Overnight", "operationDate": "2026-12-11",
                   "operationType": "Repo", "note": ""}
    first = {**transaction, "operationId": "AM", "closeTime": "08:30", "lastUpdated": "2026-12-11 08:30:37",
             "totalAmtAccepted": 2_000_000}
    second = {**transaction, "operationId": "PM", "closeTime": "13:45", "lastUpdated": "2026-12-11 13:45:33",
              "totalAmtAccepted": 1_000_000}
    excluded = {**second, "operationId": "test", "totalAmtAccepted": 99_000_000, "note": "Small-Value Exercise"}
    when, amount = repo_observations([first, second, excluded, second], reverse=False)[0]
    assert when == datetime(2026, 12, 11, 18, 45, 33, tzinfo=UTC)
    assert amount == pytest.approx(.003)
    assert repo_observations([first, second, excluded], reverse=True) == []


def test_treasury_cash_matches_official_statement_and_availability():
    rows = [{"record_date": "2026-12-10", "account_type": "Treasury General Account (TGA) Closing Balance",
             "open_today_bal": "805541", "close_today_bal": "null"}]
    assert reference_observations(rows, "treasury_cash") == [(datetime(2026, 12, 11, 21, tzinfo=UTC), 805.541)]
