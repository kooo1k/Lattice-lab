# API contract (FROZEN)

Base URL: `NEXT_PUBLIC_API_URL` (local `http://localhost:8000`). JSON, camelCase. Types are in `contracts/ts/index.ts`.
With `LATTICE_FIXTURES=1` every route answers from `contracts/fixtures/` so the frontend never waits for the back end.

| Method | Path | Body or query | Returns |
| --- | --- | --- | --- |
| GET | `/health` | | `{ ok: true, version }` |
| GET | `/instruments` | | `Instrument[]` |
| GET | `/series` | `ids=btc,nvdax&field=price&freq=1d&from=&to=` | `Series[]` |
| GET | `/studies` | | `StudyDef[]` (the catalogue) |
| POST | `/studies/run` | `{ studyId, params, range: {from,to} }` | `StudyResult` |
| POST | `/studies/run-batch` | `{ items: [{ studyId, params, range }] }` | `StudyResult[]` (same order) |
| POST | `/hypothesis/parse` | `{ claim }` | `HypothesisSpec` |
| POST | `/hypothesis/run` | `HypothesisSpec` | `HypothesisResult` |
| GET | `/hypothesis/{id}` | | `HypothesisResult` |
| GET | `/portfolio/{wallet}` | | `Portfolio` |
| POST | `/portfolio/{wallet}/exposure` | `{ range }` | `StudyResult` (lens `table`) |
| POST | `/portfolio/{wallet}/exit-liquidity` | `{ maxImpactPct }` | `StudyResult` (lens `table`) |
| GET | `/onchain/screen` | `minLiquidityUsd=&minAgeHours=&maxTop10Pct=&excludeHoneypots=true` | `StudyResult` (lens `table`) |
| GET | `/sources` | | `SourceHealth[]` |
| GET | `/sources/calls` | `screen=workstation` | `{ endpoint, source, count, lastAt }[]` (API calls panel) |
| POST | `/auth/solana` | `{ wallet, message, signature }` | `{ token }` |
| GET | `/actions/hypothesis/{id}` | | Solana Actions GET response (Blink card) |
| POST | `/actions/hypothesis/{id}` | Solana Actions POST | Actions POST response |
| GET | `/actions.json` | | Solana Actions rules file |

Errors: `{ error: { code, message } }` with HTTP 4xx/5xx. A study that cannot run on the given range returns 422 with `code: "insufficient_data"` and the minimum sample size in `message`.

## Study ids the demo needs (v1)
Panes: `price_log`, `rolling_beta`, `rolling_corr_multi`, `realized_vol_garch`, `level` (any series), `pool_depth`.
Overlays: `regime_shading`, `structural_breaks`, `events`, `compare_series`.
Lenses: `regime_scatter`, `return_distribution`, `corr_surface`, `eigen_spectrum`, `corr_heatmap`, `scenario_fan`, `lead_lag`, `weekend_gap`, `exit_liquidity`, `onchain_screen`.
Tests: `granger`, `structural_break_test`, `adf_residuals`, `walk_forward`, `placebo`, `cointegration`, `regime_conditional`.
