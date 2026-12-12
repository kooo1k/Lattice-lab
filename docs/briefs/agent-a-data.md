# Agent A: data and API (Gemini)

**Owns:** `services/data/` and `services/api/` except the quant-owned API files listed in `AGENTS.md`. **Branch:** `agent/data`.
**Calls statistics only through** `lattice_quant.registry`; never reimplement them.

## Done
CoinGecko client (retry, cache, call log); coins, RWA/tokenized stocks, hourly xStocks with the Monday-open proxy; categories and tokenized mapping; Solana onchain pools, new pools, token info, pool OHLCV; megafilter with honeypot checks and `quote_token_preset=rwa_stock`; FRED series with release times and bank reserves; cleaning pipeline with `CleaningStep` records; DuckDB/Parquet store with per-value provenance; `/instruments`, `/series`, full `/studies` catalogue, `/studies/run`, `onchain_screen` through `/studies/run`; wallet holdings, transfers, PnL, trades; `GET /portfolio/{wallet}`.

## Current tasks, in order
1. Commit the hourly xStocks backfill (90-day chunks from launch); report complete NVDAx weekends and which tickers trade on weekends.
2. Pool screen: correct `rwa_stock` filtering; flag implausible liquidity as a `CleaningStep`; fix or cleanly skip token-info 404s.
3. Compass prices (Last, 1D) served fast, in the compass response or from the startup cache.
4. Report which CoinGecko derivatives fields exist (funding rate, open interest, basis) for BTC, ETH and SOL perpetuals. Report only.

## Definition of done
`ruff`, the secret scan and `pytest -q services` pass with recorded responses; every route returns contract-valid JSON; no key in the repository.

## Do not
Change response shapes without an exception; compute statistics yourself; commit `/data/`.
