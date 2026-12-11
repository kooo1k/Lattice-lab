"""Lattice data package (owned by Agent A)."""
from lattice_data.adapters.coingecko import (
    MAJOR_COINS,
    RWA_INSTRUMENTS,
    RWA_MAX_HOURLY_DAYS,
    CoinGeckoAdapter,
)
from lattice_data.adapters.fred import (
    FRED_INSTRUMENTS,
    FredAdapter,
    FredObservation,
)
from lattice_data.coingecko_client import (
    PRO_BASE_URL,
    CoinGeckoAPIError,
    CoinGeckoClient,
    CoinGeckoRateLimitError,
    CoinGeckoResponse,
    load_dotenv,
)
from lattice_data.fred_client import (
    FRED_BASE_URL,
    FredAPIError,
    FredClient,
    FredRateLimitError,
    FredResponse,
)
from lattice_data.monday_open import (
    MONDAY_OPEN_ASSUMPTION,
    MondayOpenWindow,
    ProxyMetric,
    extract_monday_open_windows,
    is_nyse_trading_day,
    monday_open_proxy_series,
    nyse_holidays,
)

__all__ = [
    "FRED_BASE_URL",
    "FRED_INSTRUMENTS",
    "MAJOR_COINS",
    "MONDAY_OPEN_ASSUMPTION",
    "PRO_BASE_URL",
    "RWA_INSTRUMENTS",
    "RWA_MAX_HOURLY_DAYS",
    "CoinGeckoAPIError",
    "CoinGeckoAdapter",
    "CoinGeckoClient",
    "CoinGeckoRateLimitError",
    "CoinGeckoResponse",
    "FredAPIError",
    "FredAdapter",
    "FredClient",
    "FredObservation",
    "FredRateLimitError",
    "FredResponse",
    "MondayOpenWindow",
    "ProxyMetric",
    "extract_monday_open_windows",
    "is_nyse_trading_day",
    "load_dotenv",
    "monday_open_proxy_series",
    "nyse_holidays",
]
