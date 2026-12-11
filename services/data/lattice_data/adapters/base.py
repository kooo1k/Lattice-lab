"""Adapter contract (TL-04). Owned by the data agent; the shape below is frozen.

Every source (CoinGecko, FRED, New York Fed, US Treasury, Solana) implements Adapter.
Adapters return raw-but-mapped Series; cleaning runs afterwards in lattice_data.cleaning.
"""
from __future__ import annotations

from abc import ABC, abstractmethod
from datetime import datetime

from lattice_contracts.models import Instrument, Series, SourceHealth


class Adapter(ABC):
    source: str  # one of SourceId

    @abstractmethod
    def instruments(self) -> list[Instrument]:
        """Instruments this adapter can serve."""

    @abstractmethod
    def fetch(self, instrument: Instrument, field: str, freq: str,
              start: datetime, end: datetime) -> Series:
        """Fetch one series. Must fill Provenance (source, endpoint, fetched_at, as_of).
        Must respect rate limits (retry with backoff on 429) and cache responses."""

    @abstractmethod
    def health(self) -> SourceHealth:
        """Freshness, usage of plan quota, status."""

    def calls(self) -> list[dict]:
        """Endpoints called since start, for the API calls panel: {endpoint, count, lastAt}."""
        return []
