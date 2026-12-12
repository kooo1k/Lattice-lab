# Architecture

## Stack
| Layer | Choice |
| --- | --- |
| Web app | Next.js 15, TypeScript, React (`apps/web`), deployed on Vercel |
| Charts | TradingView Lightweight Charts (time-series panes, crosshair, price scales); Plotly.js for lenses |
| API | Python, FastAPI (`services/api`), deployed on Fly.io (Docker, port 8080, health check `/health`) |
| Quant engine | `lattice_quant` (`services/quant`): numpy, pandas, scipy, statsmodels, arch, ruptures |
| Data | `lattice_data` (`services/data`): adapters, cleaning pipeline, DuckDB + Parquet store |
| Results | Local results database under `/data/` (saved results, research ledger); never committed |
| Solana | Wallet adapter (sign-in, holdings), Solana Actions (Blinks) |

## Folders and owners
See the ownership table in `AGENTS.md`.

## Data flow
1. **Adapters** (`services/data`) fetch CoinGecko (coins, market charts, RWA/tokenized assets, categories, onchain pools, megafilter, token info, pool trades and OHLCV, wallets) and FRED (with release times), map everything to `Series` with `Provenance`, and run the **cleaning pipeline**: causal gap fill, trailing-MAD outlier capping, stale-quote filtering, calendar and time-zone alignment, honeypot exclusion, wash-trade and thin-pool filters, implausible-liquidity flags. Each step is a `CleaningStep` in the value's provenance.
2. The **store** keeps series in DuckDB/Parquet with per-value provenance and backfills ranges on demand.
3. The **API** loads inputs, aligns them causally on the outcome's dates, applies unit transforms (bp for yields, % log returns for prices, % change for levels) and calls models through `lattice_quant.registry`.
4. **Models** return `StudyResult`: plain label, method name and detail, stats with intervals and p/q values, verdict, units, finding, provenance.
5. The **web app** renders results by kind and groups panes by unit.

## Main studies
`model_fit` (general regression with HAC errors, diagnostics, model comparison, collinearity guard), `weekend_gap` and its robustness tests, `compass` (universe in one call), hypothesis battery, regimes and change points, edges and correlation lenses, pool depth, exit liquidity, exposure, move decomposition, `onchain_screen`. In progress: `signal_backtest`, execution costs, research ledger, reproducibility keys.

## Research ledger and pipeline (in progress)
Every study run is logged (study, parameters, data hash, code version, time, p, verdict). Results show a workspace-level q-value corrected for all tests run, and the deflated Sharpe uses the ledger's variant count. The pipeline stages Hypothesis → Robustness → Backtest → Paper unlock in order from verdicts.

## Execution costs (in progress)
Constant-product pools: exact price impact from reserves. Concentrated-liquidity pools: impact per dollar estimated from CoinGecko pool trades with an interval; the full-range reserve formula as an upper bound.

## Modes
`LATTICE_FIXTURES=1` recorded data (sample), `LATTICE_FIXTURES=0` live, `LATTICE_SNAPSHOT=1` read-only demo snapshot with its capture time. Demo studies are precomputed at startup.

## Monday-open proxy
Monday open = tokenized price at 09:35 ET; Friday close = tokenized price at 16:00 ET; weekend move = Friday 16:00 to Monday 08:00 ET. Stated in each study's assumptions.

## Running locally
API: set `PYTHONPATH=contracts/python;services/data;services/quant;services/api` and `LATTICE_FIXTURES=1`, then `python -m uvicorn app.main:app --app-dir services/api --port 8000`. Web: `pnpm dev` in `apps/web` with `NEXT_PUBLIC_API_URL` set.
