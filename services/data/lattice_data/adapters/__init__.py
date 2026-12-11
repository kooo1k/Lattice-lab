"""Data source adapters."""
from lattice_data.adapters.base import Adapter
from lattice_data.adapters.coingecko import (
    MAJOR_COINS,
    RWA_INSTRUMENTS,
    CoinGeckoAdapter,
)
from lattice_data.adapters.fred import (
    FRED_INSTRUMENTS,
    FredAdapter,
    FredObservation,
)

__all__ = [
    "FRED_INSTRUMENTS",
    "MAJOR_COINS",
    "RWA_INSTRUMENTS",
    "Adapter",
    "CoinGeckoAdapter",
    "FredAdapter",
    "FredObservation",
]
