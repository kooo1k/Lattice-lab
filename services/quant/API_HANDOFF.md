# Quant API handoff

## Formula series

Send `studyId: "formula_series"` to `POST /studies/run`, with a date range and
`params.expression` such as `btc_ret - 0.5 * lag(sol_ret, 1)`. Optionally set
`params.name` for the pane title. The series is in `payload.lines[0].points`
with a unit in `params.unit` and provenance for each input.

Use catalogue IDs for levels and prices, `_ret` for price log returns, and
`_change` for changes in the instrument's established units. Derived IDs such
as `nvdax_weekend_move` also work. The grammar supports `+ - * /`, parentheses,
`lag`, and `rolling_mean`, `rolling_sum`, `rolling_std`, `rolling_min`, and
`rolling_max`. Windows count observed rows and end at the current row.
Cross-series operations use matching timestamps.

## Link changes and wallet stress

Use `edge_change` with `x`, `y`, `metric` (beta or correlation) and an
observation `window`. The lens contains `latest` and `points` with adjacent-window
estimates, intervals, difference tests and link status.

Use `portfolio_stress` with the connected Solana `wallet`, reference `x`
(default BTC), and `windows` (default five). The lens contains the daily
`lossDistribution`, `topContributors` overall and in each replay window,
`pricedCoverage`, and `excludedHoldings`. Positive loss contributions denote
losses. Daily attribution uses fixed weights. Window attribution uses the
change in value from holding the positions through that window. Coverage is
a share of the wallet's priced value. Wallet holdings are public and the
study reads balances without submitting a transaction.

Every study response provides `params.modelId` (stable study ID) and
`params.modelVersion` (the registered implementation version). The display
name remains in `method.model`, and `params.methodName` describes the method.
`params.codeVersion` identifies the source revision for reproducibility.

## Market compass

Send one `POST /studies/run` with `studyId: "compass"`, an inclusive history
range and `params.driver` (default `us10y_real`). The API loads every eligible
asset plus BTC and the driver. It also accepts a comma-separated asset subset
in `params.series` and a reference override in `params.btc`. The snapshot date
is midnight UTC on the range's end date. The server caches by driver, window
and UTC snapshot date, with separate entries for different history starts,
universes, BTC references, and provider instances. Concurrent identical misses
share one computation.

The table has one row per asset, window, and offset (0, 15, 30 calendar days
before range end). The default windows are 30, 60 and 120 observations.
The beta, correlation and volatility as-of fields show the last observation
used for each measure. The study applies BH across the entire requested
universe per offset and window, separately for beta and correlation. Pass
enough history for the chosen windows and the volatility percentile, which
uses up to 252 prior rolling volatility estimates. Provenance covers all
supplied series. Requests use the actual observed timestamps and assign each
daily value to the first UTC day boundary at or after that timestamp.

## Study display labels

Registered quant results carry a plain-language `params.label` and a separate
`params.methodName` for Prove. Use the label for study and test names, with
`payload.question` on tests and `payload.title` on panes. Keep `studyId` as the
stable key and retain `method.model`, `method.formula`, and method assumptions
for provenance and technical detail. Older static fixtures may lack the two
display fields.

## Model fit

`POST /studies/run` accepts `studyId: "model_fit"` and an inclusive range. The
API loads the outcome and all sources referenced by terms. It uses the latest
observation available at each outcome cutoff, with a seven-day freshness
limit and same-week matching for weekend inputs. Each source records the
alignment as a `calendar_align` cleaning step.

Set `params.y` to the target key and `params.terms` to a list or JSON-encoded
list. A term can be a string naming a source column or an object:

```json
[
  {"id": "weekend", "source": "nvdax_weekend_move", "label": "NVDAx weekend move"},
  {"id": "stress", "role": "regime", "state": "stressed"},
  {"id": "stress_weekend", "role": "interaction", "inputs": ["stress", "weekend"]}
]
```

An optional `source` overrides the regressor's source key. Interactions can
reference source columns, earlier terms, or a dummy such as `regime:stressed`.
The API supplies separate BTC return history by default for QE-15 and labels
each weekend using history strictly before Friday close. Set `params.regime`
to `all`, `calm` or `stressed`. Drop terms made redundant by the selected
filter. `params.estimator` is `OLS` or `HAC`, with
`params.hacLags` the nonnegative Newey–West lag count. The default 30-row
`params.rollingWindow` tracks the first main regressor when one is present.
For a weekend gap model with at least 60 selected weekends, the standard
window becomes one third of the sample rounded down, capped at 60. Other
requested windows use a minimum of 20 weekends on those longer samples.

The result serializes directly to the `model` payload in the shared contract.
Study results expose input units in `params.seriesMetadata` as a JSON string,
keyed by series name or model term ID after parsing. Each entry has a display
`label` and a separate `unit`.
Model term labels also show their units. Yield changes are basis points
(`100 × difference` of quoted percentage yields), price changes are percent
log returns, and macro levels such as bank reserves use ordinary percent
change. Level-based tests retain level inputs.
Null diagnostic fields indicate unavailable statistics or calibration. Null
rolling fields indicate a short or rank-deficient window. The walk-forward
check fits on past targets and requires the current row's regressors to be
available at prediction time.

Use `nvda_monday_gap` for the DA-28 tokenized opening gap and
`nvdax_weekend_move` for its pre-open return. The recorded fixture fits the
weekend move with HAC lag 3 over 14 complete weekends. Only two weekends
were stressed, so the stress interaction is unavailable for that sample.
`sol_weekend_move` and `btc_weekend_move` use observed hourly prices at or
within one hour before the Friday 16:00 and Monday 08:00 ET anchors.
`us10y_real_friday_change` is the Friday-minus-prior-observation yield
change in basis points, available after the first public release. A
release after the forecast cutoff leaves that row incomplete.

## QE-19: move decomposition

`move_decomposition` takes the same portfolio/target and explicit factor return
or change inputs as QE-28. Pass `event_from` and `event_to` as timezone-aware
timestamps within the full selected history. Training observations must be
strictly before `event_from`; supply at least max(30, factors+10) such observations.
An optional integer `training_window` limits the historical fit. The event itself
must contain observations. Source provenance covers both training and event data.
Contributions are **arithmetic sums**, not compounded returns: alpha + factor
contributions + unexplained equals the observed arithmetic move. The explained
component's interval uses the full HAC coefficient covariance, including cross-
factor terms. These are conditional attribution intervals, not causal effects or
prediction bands. QE-24 scenario propagation is not part of this implementation.

## HL-03: hypothesis execution

Call `run_hypothesis(validated_spec, context)` from `lattice_quant.hypothesis_runner`.
This returns the frozen `HypothesisResult` directly. The API passes raw aligned
source Series keyed by cause/effect instrument ID (or x/y); the runner applies
the spec's level/diff/return transform causally. A prior observation before the
selected sample may be loaded for return/diff warm-up. If inputs are already
transformed, set `params.inputs_transformed=True` to avoid transforming twice.
Weekend claims instead require raw hourly tokenized prices and DA-28 provenance.

The runner adjusts every computed primary p-value in one BH family, preserves
test roles, applies requested sign and alpha, and does not treat a break as
support. Unavailable tests are explicit nonnumeric table results; required
missing/short-history checks leave the overall verdict conditional. Cointegration
interpretation additionally requires independently checked I(1) levels via
`params.integration_orders_checked=True`; failure to reject a unit root does not
establish that assumption. `would_change` reports concrete failed/missing gates.
The deterministic result ID hashes the spec and computed results. Persistence,
HTTP endpoints and share/Blink links remain API responsibilities.

To share an individual study, post the `StudyResult` from `/studies/run` as the
body of `POST /studies/share`. The API saves the submitted snapshot and returns
`id` and `blinkUrl`. The public Solana Action is `/actions/study/{id}`. Its button
opens `/study-results/{id}`, with the full saved study at `/studies/shared/{id}`.

## Snapshot regime fits

The snapshot capture CLI writes a `.regimes.json` file next to the archive.
Upload both files together. A saved label is used only when the archive's
SHA-256, the QE-15 version, and the pre-cutoff return history match. Otherwise
the model fits that history and memoizes the resulting label in-process.
Clearing the API's study cache during refresh preserves these labels.

## BT-04 and BT-01: execution costs and backtest

Run `execution_cost` with a Solana pool address in `params.pool`, a dated
range spanning the live pool observation, and a USD `notionalUsd`. Supply
normalized constant-product `poolState` and `as_of` when actual reserves are
available. The concentrated-liquidity estimate uses recent pool trades. A
known fee can be supplied as `feeBps`. The output includes method, quote,
interval, full-range cap, and the dated `payload.data.calibration`.

Run `signal_backtest` with `params.pool`, price instrument `y`, and driver
`x`. Use `y=nvdax_monday_gap` for the weekend strategy. `trainSize`,
`capitalUsd`, and `positionFraction` are optional. A historical run needs a
BT-04 calibration recorded before the first held-out entry. Pass that object
as `historicalCost` and its source array as `costProvenance`. If earlier
calibration is missing, weekend runs use a later measured impact bound at the
size of each leg and identify its `impactMeasurementAsOf` in `costBasis`.
`impactAllowanceSource` is `measured` in that scenario and `fixedCostBps` is
null. Use `trades[].entryImpactBps` and `exitImpactBps` for the applied price
impact. With no measured bound, `impactAllowanceSource` is `assumed` and
`fallbackImpactBps` (default 10 bp) is added to the known pool fee.
`fixedCostBps` is the resulting total per leg. `feeAsOf` records when the fee
was observed, if known. Unknown fees prevent a costed backtest.

Dated calibrations add the fee to the impact bound on each leg. On an execution
quote render `payload.data.costLabel` and read `feeBps`, `impactBoundBps`, and
`appliedCostBoundBps` (the total). `ciUpperBoundBps` and `reserveBoundBps`
describe impact only. The trade upper endpoint applies when it is available and
below the reserve bound. For in-range impact indistinguishable from zero,
`boundLabel` shows the trade-based upper endpoint and `unavailableReason`
explains the missing point and two-sided interval cells. With an unknown fee,
the impact bound is still available, the total and fee are null, and `feeReason`
explains the missing fee.
The payload includes the equity path, drawdown, trades, uncertainty, and cost
sensitivity. Set the top-level `workspaceId` to group variants for deflated
Sharpe and workspace q-values. `GET /ledger?workspaceId=…` returns the audit log.

Each `sensitivity` row now has `totalReturnCi`. Render `finding` alongside
`verdict` and use `direction` to distinguish positive and negative significant
results. The verdict is conditional below 30 held-out periods or 20 round trips.
Use `costRange.lower` for fee only and `costRange.upper` for fee plus the 95%
trade-based impact bound. When the trade data cannot cover a leg, the upper
scenario uses the reserve bound. Both levels carry return, Sharpe, and hit-rate
intervals, a verdict, and a finding. The top-level verdict and finding summarize
both levels. The legacy 1× charts, trade list, and headline statistics show the
upper scenario. `referenceCostBps` is the per-leg quote at `referenceNotionalUsd`.
`upper.impactBoundBasis` describes the quote basis at that reference size.
Actual legs are priced by their own sizes. Weekend runs start from a $1,000
reference size and reduce it when necessary to fit the recorded trade range.
Starting equity defaults to $10,000. An explicit `notionalUsd` overrides the
trade size. `sizeNote` explains a default
adjustment or reserve-only pricing when the requested size or an exit is larger
than the recorded trades.
The result, cost levels, and cost sensitivity rows carry `exposure` with
`tradeSizeUsd`, `accountSizeUsd`, `accountSharePct`, and a display `label`.
This is initial exposure. Each executed trade gives its actual `notionalUsd`,
`accountSizeUsd`, and `accountSharePct`. `pnlPerDollarTraded` is net P&L
divided by `entryNotionalTradedUsd`. Each round trip contributes its entry
notional once. Values are null when no capital was traded. `costDriven` marks
a loss at a cost level when the 0× interval includes zero and the level's
return interval is fully negative. It can appear alongside a significant
negative verdict.
Use `deflationApplied` to label `deflatedSharpe`. At one variant show
it as probabilistic Sharpe with `deflationNote`.

For the weekend strategy, use `breakSplit` when present. Its `date` and `p`
come from the same NVDAx weekend-gap fit. `before` and `after` always give
`observations` and `trades`. If `sufficient` is false, show those counts and
the supplied `text`. Otherwise each side also gives `totalReturnPct`,
`totalReturnCi`, `sharpe`, `sharpeCi`, `hitRate`, and `hitRateCi`.

Weekly backtests include `payload.data.monteCarlo`. Its 2,000 stationary
bootstrap paths use a mean block length of three weeks and the held-out net
weekly returns at 1× costs. `equityFan` includes the initial equity and the
five requested percentiles per date. `lossProbabilityCi` measures conditional
simulation uncertainty. `maxDrawdownPct` includes percentiles and sorted draws.

Computed API results carry `params.reproducibilityKey`. Send that value as
`reproducibilityKey` in `POST /studies/rerun` to retrieve the archived result
with its original numbers and inference settings. The key includes the input
data hash, source-code version, effective parameters and workspace inference
state. Replay serves the saved result and increments `runs[].rerunCount` on
the original ledger entry. Re-submitting the same study, effective parameters,
and data in the same workspace also increments the count on that entry.
Workspace q-values and variant counts use distinct tests and strategies.
`originalHypothesis` preserves the first note and `hypothesis` gives the latest
submitted text. Editing the note leaves the test identity unchanged.

## HL-05 evidence notes

Read `payload.data.evidenceNote` on `weekend_gap` and `signal_backtest`, parse
the JSON in `params.evidenceNote` on `model_fit`, and read the top-level
`evidenceNote` on hypothesis results. Display `text` with the separate
`minimumDetectableEffect`, `unit`, `sampleSize`, and `additionalObservations`
fields. The last field can be a count, `"already detectable"`,
`"far beyond any available history"` when the required sample exceeds ten times
the current sample, or null. `directionMismatch` is true for a zero effect or
one against the claim. In that case `additionalObservations` is null. Weekend
gap planning uses the reduction in held-out squared forecast error relative to
carrying the pre-open price forward, in squared percentage points.
`betaMinimumDetectableEffect` gives the secondary slope calculation. Render
`closestCheck.label`, its `value`, and its `threshold` together when present.
`closestCheck.direction` states which way the value must move to pass.

## HL-02: claim-type battery planning

Pass a validated `HypothesisSpec` to `choose_battery(spec)`. This is deterministic
test selection, not claim parsing. Explicit weekend transforms select six
same-week proxy checks, not a past-week Granger test. Predictive claims require
explicit stationary transforms; raw-level claims must explicitly request
cointegration rather than receive a spurious-correlation test. Battery entries
label `support`, `stability` and `diagnostic` roles: a small stability-test p-value
means instability, not support. Correlation claims use contemporaneous bootstrap
and circular-placebo adapters. Cointegration requires raw levels and documented
I(1) assumptions. The runner in HL-03 is responsible for family adjustment and
overall interpretation, rather than counting every small p-value as a win.

## PF-03: exposure X-ray

`exposure_xray` requires `params.weights={asset_key: signed_weight}` summing to
one, a comma-separated `params.factors`, optional `params.groups={asset: label}`,
and aligned `ctx.inputs` for every asset return and factor. Asset and factor
keys must be separate. Include a cash return input with an explicit weight if
cash is held; the model does not invent a zero cash return or discard unpriced
holdings. Current weights are held fixed through the selected history, so this
is a look-through risk estimate rather than reconstructed historical wallet P&L.
Group regression covariance includes correlated holding residuals. The table's
BH family covers every displayed holding/group/portfolio factor loading. Variance
shares repeat across factor rows: count each holding once when aggregating them.

## QE-28: portfolio exposure regression

`portfolio_exposure` takes `ctx.inputs['portfolio']` (or `params.y` target key)
and one aligned Series per factor. `params.factors` is a comma-separated factor
key list, default all other inputs. Supply returns for the portfolio and explicit
factor changes/returns in the desired units; the model never transforms prices.
There must be at least max(30, factor count + 10) aligned finite UTC observations
and a full-rank factor design. Include all holding/price/factor provenance.
The API must construct the portfolio return series and load **every requested
factor**, rather than binding only a y instrument. Output is a table of alpha,
factor loadings, HAC intervals, p/q, plus joint-factor evidence and in-sample R².

## PF-05: exit liquidity

`exit_liquidity` needs `params.holdings=[{asset, amount, pool, quote_usd}, ...]`,
`params.maxImpactPct` (default 2), snapshot `as_of` and provenance for holdings,
pool state and USD marks. `pool` has the QE-27 shape below; `quote_usd` must be
provided, never assumed to equal one. Aggregate duplicate assets first. One pool
per asset is modeled; no smart routing or shared-pool simultaneous liquidation.
Missing pool/USD marks produce unknown rows and a conditional verdict. Finite
CL ranges may support only a partial exit. Full-exit proceeds are null if the
supplied ranges cannot fill the request. Permitted-exit proceeds are shown
separately. A `passes` verdict means the supplied static model meets the requested
all-in impact threshold, not guaranteed execution or a safety endorsement.

## QE-27: pool depth

`pool_depth` needs raw pool snapshots, not price returns. Pass `ctx.params.pool`
as `{kind: "constant_product", base_reserve, quote_reserve, fee}` or
`{kind: "concentrated", sqrt_price, fee, bands: [{sqrt_lower, sqrt_upper, liquidity}]}`.
Amounts are normalized token units; all prices are quote per base. `fee` is a
fraction, not basis points. CL bands must be sorted, nonoverlapping **aggregate
active-liquidity intervals**; combine overlapping LP positions in the data layer.
Missing intervals stop execution. Only base-token sells are quoted.

Pass explicit snapshot `as_of` within the selected range and source provenance.
For history, pass `params.snapshots=[{as_of, pool}, ...]` in strictly increasing
order, plus a current `as_of` for request validation. `impacts="1,5,10"` means
percent all-in average execution shortfall, including the pool fee. The pane
reports base-token capacities, not USD. The intervals are conditional exact
model values, not confidence in future execution. No model fetches tick data.

## HL-07 weekend-gap hourly context

`/studies/run` loads observed hourly tokenized-stock prices with gap filling
disabled. The quant model applies DA-28 to those prices in the requested range.
DA-28 uses the 10:00 ET hourly bar, 30 minutes after the NYSE open. Windows
without that bar are excluded. The full recorded NVDAx run uses 75 complete
weekends and reports the HAC interval. `payload.data.detectedBreak` identifies
the Bai–Perron break in the selected sample. `breakTests` names the method and
sample for each p-value. Only the selected sample can block a supportive verdict.
`sensitivity.fullFit`, `sensitivity.withoutFlaggedWeekend`, and
`sensitivity.huberFit` give named fits for rendering. The deletion fit picks the
flagged weekend with the largest slope shift and includes `excludedWeekend`
with its date and Cook's distance. That fit is null with no flagged dates.
`influence.flaggedWeekends` carries all flagged dates and their measurements.
A slope shift greater than one full-fit Newey–West standard error triggers the
flag. The selected sample and Huber fit keep the flagged weekends in the data.

Universe jobs operate on every series supplied in ModelContext. The generic API
can bind the default x/y pair; a larger universe requires the API owner to load
all requested `params.series` members before calling the same quant job.
## Snapshot browsing, research ledger and regimes

- Snapshot study responses are cached by snapshot content and canonical study request. Identical
  browse requests share work. Startup warms the default page requests, including each eligible
  weekend asset, Macro, the Regime map, the On-chain screen and pool cards, and Backtest.
- Send `record: true` at the top level of an explicit study run to add it to the research ledger.
  Batch items inherit the batch choice and can override it. Hypothesis runs accept the same body flag
  and the On-chain screen accepts `?record=true`. Browsing defaults to false. Preview keys support
  rerun and Copy as Python while in the server's 256-result preview cache. Recorded keys are durable.
  Ledger rows expose `question` as a JSON tuple of outcome,
  driver, and study ID. The workspace's `correctionTestCount` is the number of tests in its BH family.
- `regime_shading` uses filtered shading after calibration and smoothed shading before it. It exports
  three filtered and three smoothed
  probability lines in `payload.lines`. Parse `params.regimeSummary` for `currentState`,
  `currentProbability`, `currentSince`, `stayingProbability`, `transitionMatrix` (origin rows, destination
  columns), and `stateStats` with `volatility`, `meanReturn`, and `durationPeriods`.
  Filtered probabilities start on the 90th observation and use parameters calibrated on those
  first 90 observations. The current state comes from the last filtered row.
- `regime_comparison` accepts `pairs: [{x, y}, ...]` or a single `x` and `y`, with
  `metric: "beta"` or `"correlation"` and an optional `regimeSource` (defaults to BTC).
  Read `payload.data.pairs[].states` for estimates, 95% intervals and sample counts. Each
  `stressedMinusCalm` has the difference, interval, p-value and BH q-value across the supplied
  pairs. Estimates need 10 observations per state. Unavailable estimates or contrasts are null.
## Macro release event study

Run `event_study` with `asset`, `window` (`auto`, `hourly` or `daily`), and comma-separated
`types` (`cpi,fomc,payrolls`). Auto selects hourly data when there are at least eight complete
windows of one type. Read `payload.data.events` for the abnormal and cumulative returns,
pointwise intervals and the BH-adjusted terminal cumulative tests. A type with fewer than eight
events has a reason and no estimate. The API returns a structured refusal when no type qualifies.
## Stationarity and regression warnings

Run `adf` or `kpss` with instrument `y`, optional `transform: "level" | "change"`,
and `deterministic: "c" | "ct"` for an intercept or an intercept and trend. ADF tests
a unit-root null and KPSS tests a stationarity null. The result gives the selected lags,
critical values, p-value, verdict, and evidence note. KPSS p-values are limited to its
published reference table.

Decode `params.assumptionWarnings` as a JSON array. For lenses the same warning objects
are in `payload.data.assumptionWarnings`. The codes are `non_stationary_input`,
`too_few_observations`, and `heavy_residual_autocorrelation`. Every warning has a message
and identifies the fit. Autocorrelation is assessed on the reported fit or forecast errors.
Compass and pairwise edges check the strongest latest beta and label that scope explicitly.
## Volatility estimates and forecasts

Run `realized_volatility` with `asset`, the daily observation `window` and optional
`estimator`. Supply `pool` for observed Solana pool candles. Close-only requests report
unavailable range estimators explicitly. Read `payload.data.estimates` for the latest
per-bar estimates, percentile block-bootstrap intervals and historical points.

Run `garch` with `asset` (or `pool`), `model: "garch" | "gjr"` and `horizon` of 1–30
daily periods. The lens contains robust parameter intervals, persistence, standardized
residual checks, and analytic volatility forecasts with simulation bands. These bands
vary future shocks while holding fitted parameters fixed. The return bands use a normal
approximation.
## Verified releases, correlation windows, and public funding series

`GET /events` serves BLS first-publication dates and Fed policy-statement dates for
2024–2027. Its `source` is a display label and `sourceId` retains the upstream identifier.
The event study consumes this calendar and excludes scheduled future releases.
`corr_heatmap.payload.data.availableWindows` lists windows supported by the requested series
on their common calendar. If its selected window is unavailable, the matrix is empty and
`windowReason` explains why. `corr_surface` also exposes the windows it computed.

The catalogue includes `sofr`, `reverse_repo`, `standing_repo`, and `treasury_cash`.
Their daily timestamps mark availability. SOFR is a percentage rate and becomes basis points
in regressions. Repo usage and Treasury cash are billions of US dollars and become percent
changes. A change from zero repo usage is undefined and omitted. These adapters use the
released values in the source responses. The Treasury endpoint does not supply historical vintages.
# Model fit regressor robustness

`params.regressorRobustness` is JSON with `qByTerm` (BH across all non-intercept terms), `sofr` (aligned change-day counts and fits with only change days, without change days, and without the largest changes), and `evidenceNotes` (terms whose five largest deviations from the median account for at least half of the squared deviations). A subset reports its count and any constant terms that were excluded. It returns a reason if there are too few independent observations. A published SOFR change enters at the first eligible outcome cutoff.

## Study reruns and Blink destinations

`POST /studies/rerun` takes `reproducibilityKey` and returns the recomputed `StudyResult` plus `rerunComparison`. Read `dataHashMatches`, `codeVersionMatches`, `savedDataHash`, `recomputedDataHash`, `savedCodeVersion`, `recomputedCodeVersion`, and `outputs` (each `{output, matches}`). The rerun uses the saved study, parameters and sample range and compares each statistic and payload field at stored precision. An existing ledger test gets one more rerun count. A shared preview retains its spec in the database.

For a saved study Blink, the metadata's external link and the Action POST destination use `${LATTICE_WEB_ORIGIN}/study-results/<id>`. The default web origin is `https://latticelab.vercel.app`. The API's shared-study HTML also links to the frontend's `/rerun?key=<key>` when the result has a reproducibility key.

