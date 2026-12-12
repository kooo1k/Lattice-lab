# Quant API handoff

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

The quant engine and DA-28 extraction are implemented. The shared API evaluator
currently fetches every instrument at `freq="1d"` and converts it to daily
changes. `weekend_gap` needs raw intraday prices, so this generic path cannot
evaluate it. Feeding daily changes into the model correctly fails validation.

The required API-owner change is a `weekend_gap` branch at the beginning of
`StudyEvaluator._build_context` in `services/api/app/studies.py`:

```python
if model.definition.id == "weekend_gap":
    asset = str(params["asset"])
    series = provider.load_or_fetch_series(
        asset, field="price", freq="1h", start=start_dt, end=end_dt,
    )
    prices = pd.Series(
        [value for _, value in series.points],
        index=pd.to_datetime([stamp for stamp, _ in series.points], utc=True),
        dtype=float,
    )
    return ModelContext(
        inputs={asset: prices}, params=params,
        range_from=range_from_iso, range_to=range_to_iso,
        provenance=[series.provenance],
    )
```

The existing API test that uses `weekend_gap` as an *unimplemented* fixture
fallback should then verify the computed hourly result instead: 14 complete
weekends on the recorded 100-day NVDAx snapshot, six held-out forecasts,
`conditional` verdict, CoinGecko source provenance and nonempty bootstrap CIs.
DA-28 calendar/fallback behaviour is covered in the quant reference tests.

Universe jobs operate on every series supplied in ModelContext. The generic API
can bind the default x/y pair; a larger universe requires the API owner to load
all requested `params.series` members before calling the same quant job.
