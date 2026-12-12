# Agent C: quant engine and study APIs (Codex)

**Owns:** `services/quant/` and the quant-owned API files listed in `AGENTS.md`. **Branch:** `agent/quant`.
**Libraries:** numpy, pandas, scipy, statsmodels, arch, ruptures. Models fetch nothing; inputs arrive cleaned and aligned.

Saved studies are shared through `/studies/share` and `/actions/study/{id}`. Hypothesis Blinks use `/actions/hypothesis/{id}`. `/sources/calls` tracks requests and replay; `/sources` serves a status fixture except in snapshot mode, where it reports capture time and age.

## Done
Registry and verdict gates with family FDR; bootstrap, correlation suite, rolling OLS with HAC; unusualness; Granger, structural breaks, walk-forward, placebo, residual ADF; Markov volatility regimes, change points, regime-conditional statistics; universe edges with FDR, correlation lenses, eigen spectrum; AMM maths, pool depth, exit liquidity; exposure regression and X-ray; hypothesis battery and runner; move decomposition; weekend_gap (HAC primary interval); model_fit (collinearity guard, units, plain labels, no-look-ahead stress regime); compass study (universe in one call); share-any-result Blinks; auth; source-call reporting; demo snapshot mode; startup cache; API end-to-end tests; README draft; Docker and Fly config.

## Recent tasks
1. RL-01 research ledger: log every run (study, parameters, data hash, code version, time, p, verdict); workspace-level q-values; `GET /ledger`; the deflated Sharpe uses the ledger's variant count.
2. BT-04 execution costs: exact AMM impact from reserves; for concentrated pools, impact estimated from CoinGecko pool trades with a 95% interval, full-range formula as an upper bound; method stated per pool.
3. BT-01 signal backtest using BT-04 costs: walk-forward only, no look-ahead, Sharpe with bootstrap CI, deflated Sharpe, cost sensitivity, verdict and finding.
4. Reproducibility keys on computed API results; `POST /studies/rerun` returns the archived result.
5. Weekend rolling window adapts to the selected sample size, with a floor of 20 at 60 or more weekends.

## Definition of done
`ruff` and the full suite pass; each study validates against `StudyResult` and has a reference test; any study under 2 seconds on 2 years of daily data.

## Do not
Report a result without uncertainty; call a weak result significant; put method notes in labels.
