# Architecture

## Stack
| Layer | Choice |
| --- | --- |
| Web app | Next.js 15, TypeScript, React (`apps/web`), with Vercel configuration instructions |
| Charts | TradingView Lightweight Charts (time-series panes, crosshair, price scales); Plotly.js for lenses |
| API | Python, FastAPI (`services/api`), with Docker and Fly.io configuration (port 8080, health check `/health`) |
| Quant engine | `lattice_quant` (`services/quant`): numpy, pandas, scipy, statsmodels, arch, ruptures |
| Data | `lattice_data` (`services/data`): adapters, cleaning pipeline, DuckDB + Parquet store |
| Results | Local SQLite databases under `/data/` for saved studies, hypotheses, research runs, and reproducible results |
| Solana | Wallet adapter (sign-in, holdings), Solana Actions (Blinks) |

## Folders and owners
See the ownership table in `AGENTS.md`.

## Data flow
1. **Adapters** (`services/data`) fetch CoinGecko market and on-chain data and FRED observations with release times. Series and pool results carry source provenance. Applicable cleaning steps include short-gap handling, trailing-MAD outlier capping, stale-quote filtering, calendar alignment, and pool screening for liquidity, suspicious activity, and honeypot flags.
2. The **store** keeps series in DuckDB/Parquet with per-value provenance and backfills ranges on demand.
3. The **API** loads inputs, aligns them causally on the outcome's dates, applies unit transforms (bp for yields, % log returns for prices, % change for levels) and calls models through `lattice_quant.registry`.
4. **Models** return `StudyResult` with a plain label, separate method information and provenance. Statistics, uncertainty, verdicts and findings appear where the study supports them. The existing wire fields carry labels and serialized series metadata under `params`.
5. The **web app** renders results by kind and groups panes by unit.

## Main studies
`model_fit` (general regression with HAC errors, diagnostics, model comparison, collinearity guard), `weekend_gap` and its robustness tests, `compass` (universe in one call), hypothesis battery, regimes and change points, edges and correlation lenses, pool depth, exit liquidity, exposure, move decomposition, `onchain_screen`, `execution_cost`, and `signal_backtest`.

## Research ledger and reproducibility
The ledger retains every completed study request. Workspace FDR uses the primary p-value of each distinct test. Deflated Sharpe uses the number of backtest variants in the workspace. A reproducibility key binds input data, source-code version, parameters and workspace inference settings to an immutable result. The planned evidence-gated pipeline runs from hypothesis and robustness through backtest to paper trading.

## Execution costs
`services/api/app/pool_inputs.py` fetches CoinGecko pool trades. Constant-product costs follow the reserve curve exactly when reserves are supplied. The concentrated-liquidity model estimates impact per dollar with a 95% interval and caps the quote by the full-range reserve scenario. A historical backtest requires a calibration available before the first held-out entry.

## Modes
`LATTICE_FIXTURES=1` serves recorded data marked sample. `LATTICE_FIXTURES=0` uses live adapters. `LATTICE_SNAPSHOT=1` takes precedence and replays the read-only demo archive with its capture time. The API warms demo studies at startup; `GET /demo/studies` exposes the matching request bodies.

## Monday-open proxy
The NVDAx study uses the Friday 16:00 ET close and the latest observed pre-open price before 09:30 ET. Its Monday-open proxy uses the 10:00 ET hourly bar, 30 minutes after the NYSE open. NYSE holidays shift the sessions. The separate BTC and SOL weekend regressors use Monday 08:00 ET as their end anchor.

## Running locally
API: set `PYTHONPATH=contracts/python;services/data;services/quant;services/api` and `LATTICE_FIXTURES=1`, then `python -m uvicorn app.main:app --app-dir services/api --port 8000`. Web: `pnpm dev` in `apps/web` with `NEXT_PUBLIC_API_URL` set.
