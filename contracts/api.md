# API

Base URL: `NEXT_PUBLIC_API_URL`. JSON, camelCase. Types in `contracts/ts/index.ts` and `contracts/python/lattice_contracts/models.py`. Changes need an exception from the lead.
Domain errors use `{ error: { code, message } }`. Insufficient data returns 422; invalid parameters and collinearity refusals return 400. FastAPI request validation uses its standard 422 response. Public Solana Actions use `{ message }` for missing results.

| Method | Path | Purpose | Status |
| --- | --- | --- | --- |
| GET | `/health` | Health and mode | Built |
| GET | `/instruments` | Instruments | Built |
| GET | `/series` | Series with provenance (`ids, field, freq, from, to`) | Built |
| GET | `/studies` | Full study catalogue | Built |
| GET | `/demo/studies` | Request bodies for the four demo studies warmed at startup | Built |
| POST | `/studies/run` | Run one study (`studyId, params, range`) | Built |
| POST | `/studies/run-batch` | Run several | Built |
| POST | `/studies/share` | Save the submitted `StudyResult`; returns `id` and `blinkUrl` | Built |
| GET | `/studies/shared/{id}` | Public JSON for a saved study snapshot | Built |
| POST | `/studies/rerun` | Return the archived result for `reproducibilityKey`, with its original numbers | Built |
| GET | `/ledger` | Workspace research ledger (`workspaceId`, `limit`, `before`) | Built |
| POST | `/hypothesis/parse` | Claim to editable spec | Built |
| POST | `/hypothesis/run` | Run the test battery | Built |
| GET | `/hypothesis/{id}` | Saved hypothesis result | Built |
| GET | `/portfolio/{wallet}` | Holdings priced via CoinGecko onchain | Built |
| GET | `/onchain/screen` | Pool screen | Built |
| GET | `/weekend/assets` | Tokenized stocks with weekend counts, liquidity checks, and eligibility | Built |
| GET | `/derivatives/snapshot` | Point-in-time perpetual derivatives snapshot (BTC, ETH, SOL funding rate, open interest, basis across top venues) | Built |
| GET | `/weekend/assets` | Tokenized stocks with weekend count, liquidity check, pool/fee metadata, and eligibility | Built |
| GET | `/sources` | Checked-in source-status fixture in live and fixture modes; snapshot age and capture time in snapshot mode | Built |
| GET | `/sources/calls` | Recent CoinGecko and FRED requests and their consumers, optionally filtered by `screen`; snapshot replay is labelled | Built |
| POST | `/auth/solana` | Verify an ed25519-signed message; session token | Built |
| GET, POST | `/actions/hypothesis/{id}`, `/actions/study/{id}` | GET returns the Blink metadata; POST returns an `external-link` to the saved result page | Built |
| GET | `/actions/icon.svg` | Blink icon | Built |
| GET | `/actions.json` | Solana Actions rules file | Built |
| GET | `/results/{id}`, `/study-results/{id}` | Public read-only HTML pages for a saved hypothesis and study, respectively | Built |

Study ids: the catalogue from `GET /studies` is the source of truth.

`/studies/run` and `/studies/run-batch` accept a top-level `workspaceId`.
New study results carry `params.workspaceQ`, `params.workspaceTestCount`,
and `params.reproducibilityKey`. The workspace correction uses the primary
p-value from each distinct computed test. Results retain their own p and q values.

`POST /studies/rerun` returns the stored result at its original precision. It
increments `GET /ledger` → `runs[].rerunCount` on the first entry for the key.
`rerunCount` defaults to zero. Replay leaves the number of runs, distinct
variants, and workspace p-value correction unchanged.

## Evidence notes

| Result | Field |
| --- | --- |
| `weekend_gap` and `signal_backtest` | `payload.data.evidenceNote` |
| `model_fit` | JSON string in `params.evidenceNote` |
| Hypothesis run and saved hypothesis | Top-level `evidenceNote` |

The object has `text`, `measure`, `unit`, `sampleSize`, `alpha` (0.05),
`power` (0.8), `observedEffect`, `minimumDetectableEffect`,
`additionalObservations`, and `closestCheck`. The planning estimate assumes
similar noise and a comparable sample. `additionalObservations` is an integer,
`"already detectable"`, or `null` when it cannot be estimated. The effect and
minimum may be `null`. `closestCheck` is `null` or an object with `label`,
`value`, `threshold`, and `direction` (`at_least` or `at_most`).

## Weekend and backtest results

- `weekend_gap` returns `payload.data.detectedBreak` as `{date, p}` or `null`.
- `signal_backtest` returns `payload.data.breakSplit` as `null` or
  `{date, p, sufficient, text, before, after}`. The split uses the break in
  the input weekend-gap study. Each side reports `observations` (held-out
  periods) and `trades`. If both sides have at least 10 trades, each also
  reports `totalReturnPct`, `totalReturnCi`, `sharpe`, `sharpeCi`, `hitRate`,
  and `hitRateCi`. Sharpe and its interval can be `null` for flat returns.
  Intervals are 95% and `hitRate` is a fraction. The `after` sample includes
  exits at the break timestamp.
- `payload.data.sensitivity[]` reports `costMultiplier`, `totalReturnPct`,
  and `totalReturnCi` (95%, in percent) at 0×, 1×, and 2× costs.
- `payload.data.direction` is `positive`, `negative`, or `null`. A positive
  0× return interval followed by a negative 1× interval is `conditional`. If
  either the Sharpe or 1× interval contains zero, the verdict is
  `not_significant`, except when the 0× interval is positive (`conditional`).
  Positive Sharpe and 1× intervals give `significant` with positive direction.
  Negative Sharpe and 1× intervals with a 0× interval that includes zero give
  `significant` with negative direction.
- `payload.data.variantCount` is the distinct strategy count for the
  workspace. `deflationApplied` says whether the probability uses a
  multiple-variant adjustment. At one variant `deflatedSharpe` carries the
  probabilistic Sharpe value and `deflationNote` reads
  `1 variant tested, no deflation applied`.

## Execution cost bounds

`execution_cost` supplies per-leg `payload.data.feeBps`, `impactBoundBps`,
and `appliedCostBoundBps` (the sum). `costLabel` presents the breakdown. The
table's `impactPct` and interval cells describe price impact, while `costUsd`
includes the fee when a point estimate and fee are available. Constant-product
impact is the exact reserve shortfall attributable to the swap after the fee.

For concentrated pools, `ciUpperBoundBps` is the trade-based 95% upper impact
endpoint, and `reserveBoundBps` is the full-range reserve impact bound. The
smaller available value is `impactBoundBps`. Outside the observed size range,
only the reserve impact bound applies. When in-range impact is indistinguishable
from zero, the point and two-sided interval cells are `null`, `unavailableReason`
explains why, and `boundLabel` reports the trade-based upper endpoint.

`feeKnown` indicates whether the pool fee was available. Fees can come from
CoinGecko pool metadata or on-chain Solana pool/config accounts. On-chain fee
quotes include `solana` provenance, `feeSource`, and `feeFetchedAt`. When the fee is
unknown, `feeKnown` is `false`, `feeBps`, `costUsd`, and `appliedCostBoundBps`
are `null`, and `feeReason` explains why. `costLabel` says `fee unknown` and
describes the available impact bound.

In fixture mode (`LATTICE_FIXTURES=1`), if recorded pool trade timestamps are
shifted to align with `RECORDED_AS_OF`, a `calendar_align` entry on the trades
provenance records the exact offset.

`signal_backtest` adds the known fee to the price-impact bound for each leg.
`feeAsOf`, when available, is the observation time of the fee. A calibration
can only be used after both the fee and the impact inputs were observed.
When a dated calibration is unavailable before the first held-out entry, the
weekend strategy uses the known fee as a fixed scenario assumption and adds
`params.fallbackImpactBps` (default 10 bp). The payload shows `feeBps`,
`impactAllowanceBps`, `fixedCostBps` (the total per leg), `costBasis`, and
`costFallbackReason`. The legacy request field `fallbackCostBps` still sets
the total per leg when `fallbackImpactBps` is absent and must cover the fee.
If the fee is unknown the backtest returns 422 without a costed result.

## Derivatives snapshot

`GET /derivatives/snapshot` (optional `topVenues` cap on excluded display rows, default all rows) reads CoinGecko `/derivatives?include_tickers=unexpired` and returns a point-in-time snapshot (`snapshot: true`, `snapshotKind: "point_in_time"`, `label`, `aggregationMethod: "open_interest_weighted"`, `aggregationDetail`, `majorVenues`, `fundingRateUnit: "percent_per_8h"`, `fetchedAt`, `provenance`) with no history or statistical inference. `assets[]` reports `BTC`, `ETH`, and `SOL` perpetual contracts:
- **Units**: `fundingRate` is normalized to **percent per 8 hours** (`percent_per_8h`) consistently across all assets and venues. Each venue row carries `fundingIntervalHours` (8h for Binance, OKX, Bybit, Deribit, Bitget; 1h for Hyperliquid, scaled 8× with `rawFundingRate` and `fundingIntervalNote`).
- **Aggregation & venues**: `openInterestUsd` (sum), `fundingRate` and `basis` (open-interest-weighted averages) are aggregated exclusively across `majorVenues` (`Binance`, `OKX`, `Bybit`, `Deribit`, `CME` where present, `Bitget`, `Hyperliquid`), listed in `venuesUsed`. All other venues appear only in `venues[]` with `includedInAggregate: false` and `exclusionReason`, and are listed in `excludedVenues`. Cached at startup and included in the demo snapshot.

## Weekend assets

`GET /weekend/assets` lists every tokenized stock in the instrument universe with its weekend-gap eligibility (`minWeekends`, `strongVerdictMinWeekends`, `minActiveWeekendRatio`, `asOf`, `eligibleCount`, `assets[]`). Each entry in `assets[]` returns `asset`, `symbol`, `name`, `underlying`, `poolAddress`, `poolLabel`, `feeBps`, `feeKnown`, `poolUnavailableReason` (`"no on-chain pool"` when no usable Solana pool exists), `weekendCount`, `activeWeekendCount`, `activeWeekendRatio`, `medianAbsWeekendMovePct`, `liquidityCheck` (`{passed, activeWeekends, totalWeekends, minActiveRatio, medianAbsWeekendMovePct}`), `eligible`, `strongVerdictReady`, `ineligibleReason`, and `provenance`.


## Event calendar (MO-01)

`GET /events` (optional query params `types` comma-separated from `cpi,fomc,payrolls`, `from`, `to`) returns US macro release events (`cpi`, `fomc`, `payrolls`) for event studies across full data history plus scheduled upcoming dates. Response shape: `asOf`, `types`, `counts`, `total`, `dateRange` (`{from, to}`), `events[]` (`id`, `type`, `name`, `date`, `timestamp` in UTC, `releaseTimeEt`, `scheduled`, `source`), and `provenance[]`. Release minutes follow official schedules with `America/New_York` DST: `08:30 ET` (`13:30Z` EST / `12:30Z` EDT) for CPI and nonfarm payrolls, and `14:00 ET` (`19:00Z` EST / `18:00Z` EDT) for FOMC decisions.


## Copy as Python (QE-31)

`GET /studies/code/{reproducibilityKey}` (optional `?format=text` for `text/x-python`) returns `{reproducibilityKey, studyId, filename, language, code}` containing a self-contained Python script that reproduces the archived ledger run from public CoinGecko and FRED APIs using the user's own environment variables (`COINGECKO_API_KEY`, `FRED_API_KEY`), with expected output values embedded as comments and zero embedded keys or Lattice data. Returns `404 unknown_reproducibility_key` when no archived run matches.


## Study hypothesis notes

`POST /studies/run` (and `POST /studies/run-batch`) accept an optional top-level `"hypothesis"` plain-text field (maximum 500 characters; control characters stripped and HTML special characters escaped; oversized or non-string values return `400 invalid_params`). The note is stored with the run in the research ledger and returned on each entry of `GET /ledger` as `runs[].hypothesis` (`string | null`).


## Monday-open proxy

Weekend-gap studies (`weekend_gap`, weekend `model_fit`, and weekend `signal_backtest`) measure the Monday open using the **10:00 ET hourly bar, 30 minutes after the NYSE open** (paired with the Friday 16:00 ET close and the latest observed pre-open bar before 09:30 ET; NYSE holidays shift to adjacent sessions and `America/New_York` DST is respected).

## Study admission and result fields

- `/studies/run`, `/studies/run-batch`, and `/hypothesis/run` can return
  `503 study_queue_full` (`Retry-After: 5`) or `504 study_timeout`
  (`Retry-After: 10`). The request deadline includes queue time.
- Pass `workspaceId` with a study request. A batch item can override the batch
  workspace. Requests without a workspace go to `unassigned`, which is excluded
  from workspace correction. `/ledger` provides `distinctTestCount` for tests
  with usable p-values and `survivorCount` for adjusted q-values below 0.05.
- A study with too few observations can return HTTP 200 with `refusal` containing
  `reason`, `observationCount`, and `minimumRequired`. A regime refusal can also
  include `regime` and `regimeCounts` (`calm`, `normal`, and `stressed`). These
  results carry no coefficient estimates and do not enter the ledger's test family.
- `model_fit.payload.regimeCounts` counts the aligned sample before filtering when
  regime labels are available. `model_fit.payload.exposure` uses `tradeSizeUsd`,
  `accountSizeUsd`, `accountSharePct`, and `label` for requests specifying costs
  or a position. This is sizing metadata for the regression.
- `granger.payload.lagEffects` lists `lag`, `beta`, `ciLow`, `ciHigh`, and
  `selected` for the driver coefficients in the full requested VAR. Intervals
  are pointwise 95% intervals and `selected` marks lags included by BIC.
- `execution_cost.payload.data.impactPoints` carries `tradeSizeUsd`, signed
  `impactBps`, and `side` for each trade used by the regression. `impactBand`
  gives `tradeSizeUsd`, `fitBps`, `ciLowBps`, and `ciHighBps` within the observed
  size range. Constant-product quotes have empty empirical arrays.
- `/sources` includes a Solana RPC row with pool fee calls. `/sources/calls`
  also lists those requests under `solana:getAccountInfo` and omits RPC URLs
  and account keys.

### Visitor workspace IDs

Legacy undotted workspace IDs retain their existing validation. A visitor-specific
ID has the form `<base>.<visitorId>`, with a base matching `^[a-z0-9_-]{1,40}$`
and a visitor ID matching `^[0-9a-f-]{36}$`. The full ID identifies a separate
ledger and correction family. An omitted ID still selects `unassigned`.
Invalid IDs return HTTP 200 with `refusal.code = "invalid_workspace"` and a
human-readable `refusal.reason`. Reruns still use the archived run's workspace.

### Snapshot source health

In `GET /sources`, CoinGecko, FRED and Solana RPC use `status: "snapshot"` and
`capturedAt` when their responses are recorded. If an archive contains no
responses for one of these sources, its status is `not_in_snapshot` and
`capturedAt` is null. The existing live response remains supported.

When the snapshot contains NY Fed or Treasury Fiscal Data responses, the
corresponding source also reports `status: "snapshot"` and `capturedAt`.
`GET /series` replays NY Fed observations for `sofr`, `reverse_repo`, and
`standing_repo`, and Treasury observations for `treasury_cash`.

### Hypothesis parse route removed

`POST /hypothesis/parse` has been removed. Submit the structured `HypothesisSpec`
from the Lab controls directly to `POST /hypothesis/run`.
