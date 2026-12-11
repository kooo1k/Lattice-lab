# Agent A: data, API and Solana (Gemini)

**Owns:** `services/data/` and `services/api/`. **Branch:** `agent/data`.
**Builds against:** `contracts/` (frozen), `services/data/lattice_data/adapters/base.py` (frozen adapter shape), and the quant registry `lattice_quant.registry` (call `get(study_id).run(ctx)`; never reimplement statistics).

## Tasks, in order
1. **DA-01** CoinGecko client: Pro API key from `COINGECKO_API_KEY`, retry with backoff on 429, response cache, call log for the API calls panel.
2. **DA-02, DA-25, DA-28** Coins (BTC, ETH, SOL and majors, 2 years daily), tokenized stocks and gold via the RWA endpoints, hourly tokenized-stock prices and the Monday-open proxy (see `docs/ARCHITECTURE.md`).
3. **DA-03, DA-27** Solana on-chain: pools, new pools, pool OHLCV, megafilter with honeypot checks and the tokenized-stock quote filter (`quote_token_preset=rwa_stock`).
4. **DA-05, DA-06** FRED (DFII10, DGS10, DGS2, broad dollar index, PCE, payrolls) and bank reserves (WRESBAL), with release timestamps.
5. **DA-10, DA-24** Calendars and the cleaning pipeline: gap fill, outlier cap, cross-pool price gaps, wash-trade and thin-pool filters, honeypot exclusion, 24/7 vs session alignment. Every step recorded as a `CleaningStep` in the series' provenance.
6. **DA-11, DA-14** Backfill into DuckDB and Parquet; provenance on every value.
7. **API**: implement every route in `contracts/api.md`, replacing the fixture answers in `services/api/app/main.py` one by one. Keep `LATTICE_FIXTURES=1` working for the frontend.
8. **BL-03** Study evaluation: load inputs, align them, build `ModelContext`, call the registry, cache results by (study, params, range).
9. **DA-26, PF-02** Wallet holdings and PnL from CoinGecko wallet endpoints; `GET /portfolio/{wallet}`.
10. **PF-10 (server side)** `POST /auth/solana`: verify the signed message (ed25519), issue a token.
11. **PF-11** Solana Actions for sharing a hypothesis: `GET/POST /actions/hypothesis/{id}` and `/actions.json` per the Solana Actions spec, CORS headers as the spec requires. A dial.to link must render the card.
12. **DA-12** Source health and usage → `GET /sources`, `GET /sources/calls`.
13. **DO-05** Recorded data snapshot: a command that saves current responses so the demo can run if an API is down; snapshot data is labelled.
14. **QA-03** Precompute the edge job on a schedule; cached API responses under 100 ms.

## Definition of done
- `pytest services/data services/api` passes using recorded responses (save real responses under `services/data/fixtures/` when the owner runs live, never invent them).
- Every route in `contracts/api.md` returns contract-valid JSON (`model_validate` in tests).
- No key in the repository; all from `.env`.

## Do not
- Change response shapes. Do not compute statistics yourself: call the quant registry.
