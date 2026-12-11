# Architecture

## Stack
| Layer | Choice | Why |
| --- | --- | --- |
| Web app | Next.js 15, TypeScript, React | One deploy on Vercel for the landing page and the app |
| Time-series panes | TradingView Lightweight Charts | Fast stacked panes with a shared time axis and crosshair |
| Lenses (3D, distributions, heatmaps) | Plotly.js | 3D surfaces and statistical charts out of the box |
| API server | Python 3.11, FastAPI | Same language as the quant engine |
| Quant engine | Python package `lattice_quant`: numpy, pandas, scipy, statsmodels, arch, ruptures | Mature, tested libraries |
| Storage | DuckDB + Parquet files | Fast analytics, no database server |
| Solana | `@solana/wallet-adapter` (sign-in), Solana Actions spec (Blinks) | Wallet sign-in and shareable results |
| Hosting | Vercel (web), Fly.io (API) | Free tiers are enough for judging |

## Folders and owners
| Folder | Owner |
| --- | --- |
| `contracts/` | Lead (frozen) |
| `apps/web/` | Agent B: frontend (Claude Code) |
| `services/quant/` | Agent C: quant (Codex) |
| `services/data/`, `services/api/` | Agent A: data and API (Gemini) |
| `docs/`, CI, deploy config | Lead |

## Data flow
1. Adapters in `services/data` fetch from CoinGecko, FRED, New York Fed, US Treasury and Solana, map everything to `Series` with `Provenance`, run the cleaning pipeline, and store Parquet files.
2. `services/api` loads series from storage and calls models registered in `services/quant` through the registry (`lattice_quant.registry`).
3. Models return `StudyResult` objects (see `contracts/`). The API returns them as JSON.
4. The web app renders a `StudyResult` by its `payload.kind`: `pane`, `overlay`, `lens` or `test`.

## Placement of a study
- **pane**: a new stacked chart on the shared time axis.
- **overlay**: drawn on an existing pane (regime shading, break markers, events, a compared series).
- **lens**: shown in the right-hand lens panel, computed on the selected time range.
- **test**: a row in the bottom "Tests" tab with statistic, p or q value and verdict.

## Running locally
- `make api`: FastAPI on port 8000, serving fixtures until real adapters exist (`LATTICE_FIXTURES=1`).
- `make web`: Next.js on port 3000, pointing at `NEXT_PUBLIC_API_URL`.
- `make test`: all Python and TypeScript tests.

## Monday-open proxy (weekend-gap study)
CoinGecko's tokenized-stock data reflects the on-chain market, not the exchange. The Monday open is taken as the tokenized price 5 minutes after the NYSE open (09:35 ET); the Friday close as the tokenized price at 16:00 ET. The study states this method in its `method.assumptions`.
