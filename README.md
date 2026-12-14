# Lattice

Lattice is a research workstation for testing questions about Bitcoin, tokenized stocks, Solana markets, and US macro data. It aligns source data, runs statistical checks, and shows the evidence behind each verdict without requiring users to write code.

## What it does

- **Weekend gap.** Tests whether NVDAx trading from Friday close to Monday pre-open improves a forecast of the tokenized opening-price proxy. Shows the slope, uncertainty, and performance against carrying forward the pre-open price.
- **Macro and compass.** Fits models such as BTC returns against the change in the US 10-year real yield and bank reserves. The compass compares assets on driver beta, correlation to BTC, and volatility percentile, with 15- and 30-day trails.
- **Solana pools and portfolios.** Screens pools by liquidity, age, concentration, and honeypot checks. Shows wallet holdings, and estimates pool depth and exit costs when the pool state supports a quote.
- **Evidence and sharing.** Shows source endpoints, timestamps, cleaning steps, and statistical checks. Saved studies and hypothesis results can be shared as Blinks.

## What makes it different

- Tests report uncertainty and explain what supports the verdict. Grouped analyses correct for multiple tests.
- Results link to provenance, including the source endpoint, fetch time, and applicable cleaning steps.
- A workspace research ledger tracks variants and adjusts primary-test significance. Reproducibility keys retrieve the original result. Backtests use dated pool costs and report a deflated Sharpe probability.

## Run locally

With Python 3.12, Node.js, pnpm, and Make installed, run the first line from the repo root, then run the two servers in separate terminals. Open `http://localhost:3000`. The API defaults to fixture mode on port `8000` and needs no keys in that mode.

```sh
make setup && pnpm --dir apps/web install --frozen-lockfile
make api
make web
```

### Windows (PowerShell)

From the repo root, install the Python and web dependencies.

```powershell
py -3.12 -m venv .venv
.venv\Scripts\python.exe -m pip install -r requirements.txt
pnpm --dir apps/web install --frozen-lockfile
```

Run the fixture API in one terminal and `pnpm --dir apps/web dev` in a second.

```powershell
$env:PYTHONPATH = 'contracts/python;services/quant;services/data;services/api'
$env:LATTICE_FIXTURES = '1'
.venv\Scripts\python.exe -m uvicorn app.main:app --app-dir services/api --reload --port 8000
```

For live data, provide `COINGECKO_API_KEY` and `FRED_API_KEY` in the environment or a local `.env` and start the API with `LATTICE_FIXTURES=0 make api`. A hosted frontend uses `NEXT_PUBLIC_API_URL`, and the API takes its allowed browser origins from `CORS_ORIGINS`.

### Recorded demo snapshot

Capture the public market inputs ahead of the demo, then start the API in snapshot mode. The second command uses the read-only archive at `data/demo-snapshot.json.gz` and serves the capture time on `/health`, in response headers, and with demo study results. Saved Blinks still use a separate result database.

```sh
PYTHONPATH=contracts/python:services/quant:services/data:services/api python services/api/capture_demo_snapshot.py
LATTICE_SNAPSHOT=1 make api
```

Add `--recorded` to package the checked-in upstream recordings offline with their original capture time. That archive includes NVDAx hourly prices, daily BTC and SOL prices, the compass universe, FRED yields and reserves, and the pool screen. Live capture also records hourly BTC and SOL. For container use, place the archive under `/app/data` before enabling snapshot mode. The API warms the weekend gap, weekend-only HAC fit, macro fit, and 60-day compass at startup. `GET /demo/studies` returns the request bodies for these cached results. The recorded weekend fit uses one regressor because the snapshot contains only two stressed weekends.

## How the CoinGecko API is used

These are the REST endpoints called by the application and its data adapters. [CoinGecko API reference](https://docs.coingecko.com/)

| Endpoint | What it feeds | Where |
| --- | --- | --- |
| `GET /key` | Plan quota and usage percentage for source health checks (`GET /sources`). | `services/data/lattice_data/coingecko_client.py` |
| `GET /coins/categories/list` | Category names and IDs for tokenized-stock and tokenized-gold discovery. | `services/data/lattice_data/adapters/coingecko.py` |
| `GET /coins/markets` | Market snapshots and coin IDs for `tokenized-stock`, `xstocks-ecosystem`, and `tokenized-gold` categories. | `services/data/lattice_data/adapters/coingecko.py` |
| `GET /coins/{id}/market_chart/range` | Two-year daily and 90-day-chunked hourly USD prices and volumes for crypto majors and xStocks (`GET /series`, Regime map, macro and weekend studies, `model_fit`). | `services/data/lattice_data/adapters/coingecko.py` |
| `GET /rwas/list` | CoinGecko catalogue of real-world assets and underlying ticker resolution. | `services/data/lattice_data/adapters/coingecko.py` |
| `GET /rwas/markets` | Live market snapshots for tokenized stocks, ETFs, and gold. | `services/data/lattice_data/adapters/coingecko.py` |
| `GET /rwas/{id}/market_chart` | Tokenized-asset daily, hourly, and 5-minute price and volume history (DA-28 Monday-open proxy and ≤100-day `weekend_gap` window). | `services/data/lattice_data/adapters/coingecko.py` |
| `GET /onchain/pools/megafilter` | Solana DEX pool screening (`GET /onchain/screen` and `onchain_screen` study), including `quote_token_preset=rwa_stock` and honeypot checks. | `services/data/lattice_data/onchain.py` |
| `GET /onchain/networks/solana/pools` | Ranked Solana DEX liquidity pool list. | `services/data/lattice_data/onchain.py` |
| `GET /onchain/networks/solana/new_pools` | Newly created Solana DEX pools with honeypot screening. | `services/data/lattice_data/onchain.py` |
| `GET /onchain/networks/solana/pools/{address}` | Pool prices, liquidity, and fee metadata for `pool_depth`, `exit_liquidity`, and `execution_cost`. | `services/data/lattice_data/onchain.py`, `services/api/app/pool_inputs.py` |
| `GET /onchain/networks/solana/pools/{address}/trades` | Observed trade sizes, sides, and prices for concentrated-pool `execution_cost` estimates. | `services/api/app/pool_inputs.py` |
| `GET /onchain/networks/solana/pools/{address}/ohlcv/{timeframe}` | Historical pool OHLCV candles for Solana pool price and volume series. | `services/data/lattice_data/onchain.py` |
| `GET /onchain/networks/solana/tokens/{address}/pools` | Solana DEX pools trading a given SPL token mint (pool discovery and long-tail SPL price series). | `services/data/lattice_data/onchain.py` |
| `GET /onchain/networks/solana/tokens/{address}` | SPL token identity, decimals, reserves, volume, FDV, and market cap. | `services/data/lattice_data/onchain.py` |
| `GET /onchain/networks/solana/tokens/{address}/info` | SPL token security, honeypot status, GeckoTerminal score, and top-10 holder share for pool checks. | `services/data/lattice_data/onchain.py` |
| `GET /onchain/networks/{network}/tokens/multi/{addresses}` | Batched on-chain USD fallback marks for unquoted SPL wallet holdings in `GET /portfolio/{wallet}`. | `services/data/lattice_data/wallets.py` |
| `GET /onchain/wallets/{address}/balances` | Solana wallet token holdings and USD valuations for `GET /portfolio/{wallet}`. | `services/data/lattice_data/wallets.py` |
| `GET /onchain/wallets/{address}/pnl` | Per-token and aggregate realized and unrealized wallet P&L. | `services/data/lattice_data/wallets.py` |
| `GET /onchain/networks/{network}/wallets/{address}/trades` | Recent on-chain DEX swap history for a Solana wallet. | `services/data/lattice_data/wallets.py` |
| `GET /onchain/networks/{network}/wallets/{address}/transfers` | Recent on-chain SPL and native SOL transfer history for a wallet. | `services/data/lattice_data/wallets.py` |

## How Solana is used

- **Wallet sign-in.** The wallet signs a plain message. The API verifies its Ed25519 signature and issues a temporary session without creating an account.
- **Holdings.** The API uses the public Solana wallet address to look up SPL-token balances and price them with CoinGecko. Available liquidity estimates use the pool's reserves or supplied concentrated-liquidity state.
- **Blinks.** Solana Actions return the label, verdict, and headline statistic of a saved result. The action opens the result in Lattice and moves no funds. [Solana Actions specification](https://github.com/solana-developers/solana-actions/blob/main/packages/actions-spec/index.d.ts)

## Statistical methods

- Rolling correlation and OLS beta, multivariate OLS, and Newey–West HAC intervals. Compass significance uses Benjamini–Hochberg correction across assets.
- Walk-forward forecasts fitted only on earlier observations, circular-shift placebo comparisons, and paired stationary-block bootstrap intervals. The weekend study compares against pre-open persistence and reports a HAC interval alongside its bootstrap interval.
- Markov volatility regimes, structural-break and residual diagnostics, and claim-specific batteries for prediction, association, and cointegration. Short or poorly identified samples can produce a conditional verdict or an unavailable fit.

## Data cleaning

- Normalize timestamps to UTC and align with trading calendars and data availability. FRED models use initial releases and restrict regressors to observations known by the forecast cutoff.
- Track gaps and outliers in provenance. Chart series can fill short gaps. Point-in-time models use observed inputs and omit incomplete rows. Yield changes are measured in basis points, price moves in percent log returns, and macro-level changes in percent.
- Use the observed Friday 16:00 ET close and the Monday 10:00 ET hourly bar (30 minutes after the NYSE open) as the opening proxy. The outcome measures an on-chain tokenized price.
- Screen pools for thin liquidity, suspicious activity, and honeypot flags where the source supplies enough information. Record cleaning rules and exclusions with the result.

## Roadmap

| Target | Planned work |
| --- | --- |
| Months 0–3 | Python SDK, scheduled snapshot refreshes, longer test samples, cost-aware backtests, alerts and model monitoring, team workspaces and single sign-on, wider point-in-time macro coverage. |
| Months 3–9 | Team-wide research ledger, evidence gates for paper trading, options positioning, factor risk, bring-your-own data, and compliance controls. |
| Months 9–18 | Private deployment, portfolio optimisation and execution analysis, broader licensed coverage, and an assistant that cites research evidence. |

## Related work

CoinGecko's 2026 tokenized-stocks report and Cong, Landsman, Rabetti, Zhang, and Zhao study weekend price discovery. Goldsky documents the on-chain feeds that make this kind of analysis possible. Lattice makes the question testable with a stated proxy, forecast baseline, and sample. [CoinGecko report](https://assets.coingecko.com/reports/2026/CoinGecko-Tokenized-Stocks-Report-Nov-2026.pdf), [Tokenized Stocks](https://papers.ssrn.com/sol3/papers.cfm?abstract_id=5937314), [Goldsky tokenized stock prices and flows](https://goldsky.com/library/tokenized-stock-prices)

## Credits

- **Data by CoinGecko API.** Coin and tokenized-market prices, DEX pools, and wallet data. [CoinGecko API](https://docs.coingecko.com/)
- **FRED and ALFRED, Federal Reserve Bank of St. Louis.** Yield and macro observations, including release vintages. [FRED API](https://fred.stlouisfed.org/docs/api/fred/series_observations.html)
- **TradingView Lightweight Charts.** Time-series charts. [Lightweight Charts documentation](https://tradingview.github.io/lightweight-charts/)
- Built for the Long Tail hackathon, CoinGecko API × Superteam, Analytics track.
