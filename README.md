# Lattice (beta)

Lattice transforms complicated market data into clean, aligned, verified signals that researchers can link, test and build on, across macro and crypto. It is built for researchers and PMs at small and mid-sized crypto funds whose returns are driven by macro.

Lattice is in beta: the hosted demo runs on a 14 Dec 2026 snapshot, and some features need the local engine. Results are statistical research, not investment advice.

## Why Lattice

Charting apps plot two lines and leave you to eyeball them. AI chatbots tell a convincing story after a move. Raw market data takes days to clean and align before you can test anything. Lattice cleans and aligns crypto, tokenized-stock, Solana and macro data, tests whether a market claim actually holds, records every test, and traces every number back to its source.

> Statistical association is not a trading recommendation. Lattice's only opinion is statistical: whether a relationship holds, how uncertain it is, and when it changed.

## Live app

[Open the hosted demo](https://latticelab.vercel.app)

The hosted demo serves real API responses recorded from the 14 Dec 2026 snapshot. The app labels the recordings with the snapshot date. Custom Lab tests, recording runs to the ledger, re-runs, and wallet features need the live engine. Run the engine locally using [Setup](#setup).

Demo video (link added at submission)

## What's in the workbench

- Workstation: Weekend gap, Macro liquidity, and On-chain Solana workspaces.
- Signal check: simulates trades using observed Raydium pool costs.
- Research ledger: corrects for multiple tests recorded in each workspace.
- Hypothesis lab: build a test from cause, effect, and sample.
- Regime map: asset exposures and Bitcoin’s calm, normal, and stressed regimes.
- On-chain: Solana pool screen, honeypot filter, wallet sign-in, and Blinks.
- Sources: endpoint catalogue, data freshness, and cleaning rules.

## How the hosted demo works

Lattice captures a dated snapshot from live data sources, then runs the demo against that snapshot and saves the API responses. The app uses the live engine when it can reach the API. If the API becomes unreachable, the app automatically shows those recorded responses and displays a banner with the snapshot date.

## Screenshots

<img src="docs/screenshots/landing.png" alt="Landing page" width="100%">

*Landing page*

| | |
| :---: | :---: |
| ![Weekend gap · NVDAx](docs/screenshots/weekend-gap.png)<br>Weekend gap · NVDAx | ![Signal check after costs](docs/screenshots/backtest.png)<br>Signal check after costs |
| ![Research ledger](docs/screenshots/ledger.png)<br>Research ledger | ![On-chain Solana](docs/screenshots/onchain.png)<br>On-chain Solana |

## How CoinGecko API is used

Data by CoinGecko API. The endpoint paths below are the ones used by the CoinGecko client, the market and on-chain adapters, and the pool study input loader.

| Endpoint | What for | Which screen |
| --- | --- | --- |
| `GET /key` | Account usage and quota | Sources |
| `GET /coins/categories/list` | Discover tokenized-stock and tokenized-gold categories | Instrument discovery |
| `GET /coins/markets` | Resolve coin IDs and obtain market snapshots for tokenized categories | Instrument discovery |
| `GET /coins/{id}/market_chart/range` | Daily and hourly prices and volumes | Weekend gap, Macro, Regime map, Backtest |
| `GET /rwas/list` | Resolve tokenized assets and underlying tickers | Tokenized-asset discovery |
| `GET /rwas/markets` | Market snapshots and metadata for tokenized stocks, ETFs, and gold | Tokenized-asset discovery |
| `GET /rwas/{id}/market_chart` | Tokenized-asset price and volume history | Weekend gap |
| `GET /derivatives` | Perpetual funding rates and open interest | On-chain |
| `GET /onchain/pools/megafilter` | Screen Solana pools by liquidity, sell flow and risk filters | On-chain |
| `GET /onchain/networks/solana/pools` | Ranked pool listings | On-chain adapter |
| `GET /onchain/networks/solana/new_pools` | Newly created pools | On-chain adapter |
| `GET /onchain/networks/solana/pools/{address}` | Reserves, token addresses and reported pool fees | On-chain, Backtest |
| `GET /onchain/networks/solana/pools/{address}/trades` | Observed trade prices and sizes used to estimate impact | On-chain, Backtest |
| `GET /onchain/networks/solana/pools/{address}/ohlcv/{timeframe}` | Historical pool candles | Volatility and pool history |
| `GET /onchain/networks/solana/tokens/{address}/pools` | Pools that trade a token | On-chain adapter |
| `GET /onchain/networks/solana/tokens/{address}` | Token details, price and volume | On-chain adapter |
| `GET /onchain/networks/solana/tokens/{address}/info` | Token risk flags and ownership concentration | On-chain |
| `GET /onchain/networks/{network}/tokens/multi/{addresses}` | Fallback prices for wallet holdings | On-chain wallet view |
| `GET /onchain/wallets/{address}/balances` | Public token balances and USD values | On-chain wallet view |
| `GET /onchain/wallets/{address}/pnl` | Wallet profit and loss | Wallet adapter |
| `GET /onchain/networks/{network}/wallets/{address}/trades` | Wallet swaps | Wallet adapter |
| `GET /onchain/networks/{network}/wallets/{address}/transfers` | Token and SOL transfers | Wallet adapter |

## How Solana is used

- Wallet sign-in verifies an Ed25519 signature over a message with a one-use nonce at `POST /auth/solana`. The API creates a temporary session without creating an account.
- Solana RPC `getAccountInfo` reads fee settings for supported pools. Depth estimates require reserves or active tick ranges.
- The signal check uses Raydium concentrated-liquidity pools for execution costs. It shows the pool fee and a measured impact bound when available for the trade size.
- Solana Actions and Blinks share tested results. `/actions.json` maps links to the Action routes, which open a result in Lattice without sending a transaction.

## Data and snapshot mode

The demo snapshot was captured from live APIs on 14 Dec 2026 at 10:49 UTC. The local API's snapshot mode replays that archive for market studies and reports the capture time. Wallet holdings and wallet studies use live CoinGecko data when a key is configured.

FRED provides the US 10-year real yield (`DFII10`), 10- and 2-year Treasury yields (`DGS10`, `DGS2`), broad dollar index (`DTWEXBGS`), PCE price index (`PCEPI`), payrolls (`PAYEMS`), bank reserves (`WRESBAL`), and release dates. The adapters use availability timestamps to align observations.

In snapshot mode, `GET /series` replays NY Fed responses for the Secured Overnight Financing Rate (`sofr`), overnight reverse repo usage (`reverse_repo`), and standing repo usage (`standing_repo`). It replays Treasury Fiscal Data responses for the Treasury General Account closing balance (`treasury_cash`). Sources shows the capture time for both providers.

The Weekend gap study uses the 10:00 ET tokenized hourly bar as its Monday open proxy. It compares forecasts with carrying forward the pre-open price.

When cleaning fills a short gap, it copies the last observed value. The next observation's timestamp determines the gap length. Gaps longer than the configured limit are left empty.

## Setup

Use Python 3.12, Node.js 22, and pnpm. Run commands from the repository root. Start the API and web app in separate terminals, then open [localhost:3000](http://localhost:3000). Fixture mode uses bundled sample data and requires no keys.

If you change the API port, set `NEXT_PUBLIC_API_URL` in the web terminal before starting the app. If you change the web port, set `CORS_ORIGINS` in the API terminal to the new web origin.

### Windows PowerShell

```powershell
py -3.12 -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
pnpm --dir apps/web install --frozen-lockfile
Copy-Item .env.example .env
```

```powershell
$env:PYTHONPATH = 'contracts/python;services/quant;services/data;services/api'
$env:LATTICE_FIXTURES = '1'
.venv\Scripts\python.exe -m uvicorn app.main:app --app-dir services/api --port 8000
```

Run the web app with `pnpm --dir apps/web dev`. From a terminal with the same `PYTHONPATH`, run `.venv\Scripts\python.exe -m pytest -q services`. On Windows, `$env:LATTICE_STUDY_TIMEOUT_SECONDS = '180'` in the test terminal gives the cold fixture warm-up test more time.

### macOS or Linux

```sh
python3.12 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
pnpm --dir apps/web install --frozen-lockfile
cp .env.example .env
```

```sh
export PYTHONPATH=contracts/python:services/quant:services/data:services/api
LATTICE_FIXTURES=1 .venv/bin/python -m uvicorn app.main:app --app-dir services/api --port 8000
```

Run the web app with `pnpm --dir apps/web dev`. From a terminal with the same `PYTHONPATH`, run `.venv/bin/python -m pytest -q services`.

For live mode, fill in `COINGECKO_API_KEY` and `FRED_API_KEY` in your local `.env` and set `LATTICE_FIXTURES=0` and `LATTICE_SNAPSHOT=0` before starting the API. On PowerShell use `$env:LATTICE_FIXTURES = '0'` and `$env:LATTICE_SNAPSHOT = '0'`. On macOS or Linux use `LATTICE_FIXTURES=0 LATTICE_SNAPSHOT=0` before the API command.

To replay a local snapshot, put it at `data/demo-snapshot.json.gz` and start the API with `LATTICE_SNAPSHOT=1`. To make a new snapshot with live credentials, run `services/api/capture_demo_snapshot.py` with the virtual environment's Python executable and `PYTHONPATH` set as above.

## .env.example

[.env.example](.env.example) lists environment settings. Fill in service keys only in your local, Git-ignored `.env`.

## Statistical methods

- HAC (Newey–West) intervals allow for time-dependent and unequal-variance errors.
- Benjamini–Hochberg q-values correct for the tests recorded in each workspace.
- Placebo checks compare the observed relationship with shifted timing.
- Walk-forward tests fit only on earlier observations before making each forecast.
- Bai–Perron checks for a single structural break in the sample.
- Cook’s distance flags influential weekends, and Huber regression checks sensitivity to them.
- The cost range compares pool fee only with pool fee plus the 95% impact bound.
- The Lab lead–lag chart shows descriptive correlations by offset. The chart has no effect on the test battery or its verdict.
- A re-run recomputes the study from its saved specification and compares each output, the data hash, and the code version with the saved result.

## Architecture

- `apps/web` — Next.js, React, TypeScript, and TradingView Lightweight Charts.
- `services/api` — FastAPI and Uvicorn, with a SQLite research ledger.
- `services/data` — HTTPX for API requests, with DuckDB and Parquet for storage.
- `services/quant` — NumPy, pandas, SciPy, statsmodels, arch, and scikit-learn.
- `contracts/` — Pydantic and TypeScript definitions for the shared API types.

## Limitations

- MSFTx and QQQx have no hourly history in the demo snapshot.
- Concentrated pool depth is unavailable when the snapshot has no active tick ranges.
- There are no accounts. Visitor-specific ledger workspaces use the browser’s ID to separate their recorded runs and corrections.

## Roadmap

Lattice today tests a claim on clean data and records every test. Next: turning claims that pass into verified signals a fund can rely on, and keeping them verified.

### Phase 2: verified signals

**Stronger verification**
- Pre-registration: lock the claim, sample, test and pass threshold before any result is shown.
- Robustness grid: rerun each test across windows, lags, frequencies and estimators, and show where it holds.
- Economic significance after costs: effect size, information coefficient, decay and turnover, not only p-values.
- Probability of backtest overfitting for every signal check.
- Checks for data that was unavailable when a model would have used it, based on series release times and revision history (point-in-time macro data).
- More methods: dynamic correlation, market impact, risk contribution and macro surprise indices.

**Signals that stay verified**
- Signal catalogue: every verified signal with its full lineage, from API call to verdict.
- Out-of-sample decay tracking, with re-test notices when a verified link weakens, breaks or changes regime (in-app, email, Telegram, Discord or webhook).
- Lead-lag, regime-aware and event-driven links between series.
- A verification report you can export for each result.

**More data**
- Crypto derivatives: funding, open interest, liquidations and Deribit options, with historical backfill.
- ETF and corporate treasury flows; stablecoin supply and net issuance.
- Other central banks' balance sheets, global rates and major currencies.
- Upload your own data (CSV, Parquet) and have it cleaned and aligned like everything else.

**Working with Lattice**
- Accounts and subscriptions.
- Python SDK: cleaned series with provenance, and studies run from code.
- Shareable live views, guided onboarding, keyboard shortcuts, and a Chinese and English interface.

### Phase 3: teams
- Team workspaces, with review and sign-off before a result moves to the next stage.
- Audit log of saved analyses.
- Signal and research API, after a data-licensing review.
- Tail-risk methods: extreme value theory and tail dependence.

### Later
- A Lattice MCP server would let other tools call the same verification engine. It is not yet scheduled. Lattice itself stays deterministic, with no AI inside the tests or the verdicts.

## Changelog since 1 Dec 2026

- **Data.** Added tokenized-stock weekend history and pool fees, verified macro release dates, and snapshot capture and coverage checks.
- **Research.** Added regime comparisons, stationarity and model warnings, event studies, realized and forecast volatility, link-change tests, and a custom formula grammar.
- **Risk.** Added fee and impact ranges for signal backtests, historical stress replay, wallet stress, VaR and Expected Shortfall, Kalman beta, impulse responses, and common factors.
- **API and sharing.** Bounded study execution, warmed demo defaults, added result reproducibility and Blinks, exposed snapshot source status, and separated visitor ledger families.

## Attribution and disclaimer

Market and on-chain data: CoinGecko API. US macro data: FRED, New York Fed and US Treasury Fiscal Data. Charts: TradingView Lightweight Charts. Lattice is a statistical research tool. Nothing it produces is investment advice or a recommendation to buy or sell any asset.
