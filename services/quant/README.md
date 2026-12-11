# Quant engine: QE-01 through QE-04

Import `lattice_quant`, then call `lattice_quant.registry.get(study_id).run(ctx)`.
The package registers `rolling_corr_multi` and `rolling_beta` automatically.
No model reads files or accesses the network.

Inputs are already transformed observations: `x` is the regressor, `y` the
dependent variable. Use `params.x` / `params.y` to select instrument-keyed inputs,
or pass inputs named `x` / `y`. Models do not infer price returns or rate changes.
Inputs must be finite, aligned, ordered, unique UTC timestamps. The requested
range is inclusive and must contain at least 30 observations. Provenance passes
through to the validated `StudyResult`, including sample labels.

- Numeric `window` counts observations and requires a full window.
- Duration windows (`60D`, `24h`) are right-closed calendar intervals. Early
  windows can be partial: beta requires 30 observations; correlation requires 3.
- `rolling_corr_multi` defaults to `window="7D,30D,60D"`. Each line is Pearson
  correlation; latest-window statistics include paired stationary-bootstrap 95%
  percentile intervals (399 draws, seed 0, expected block length min(5,n)),
  centered two-sided bootstrap p-values with add-one correction, and BH q-values
  across horizons. The common verdict requires every horizon's interval to
  exclude zero and uses the largest q-value. Undefined latest windows fail.
- `correlation_suite` also exposes Pearson, Spearman and Kendall statistics with
  SciPy's nominal independent-observation p-values; these are not used as
  dependence-adjusted time-series inference in the pane.
- `rolling_beta` defaults to `window="60D"`. OLS includes an intercept. Bartlett
  Newey-West covariance uses finite-sample correction and
  `floor(4*(n/100)**(2/9))` lags. Bands use normal 95% intervals. The latest
  coefficient supplies p and q (one prespecified test). Historical singular
  windows are omitted and an undefined latest window fails.

Inference assumes local stationarity and weak dependence; these conditions are
explicitly marked as unestablished in method assumptions. Intervals and verdicts
are pointwise, with no adjustment across time and no causal interpretation.
The exported Python recipe expects the same range-filtered x/y observations.

Run from the repository root with the existing environment:

```powershell
$env:PYTHONPATH="contracts/python;services/quant"
.venv/Scripts/python.exe -m pytest services/quant -q
.venv/Scripts/ruff.exe check services/quant
```

Tests use synthetic observations and the shared fixture's `sample=true`
provenance. References cover arch percentile intervals, SciPy correlations,
pandas rolling correlations and statsmodels HAC regression. Both registered
studies validate against the frozen contract and must run in under two seconds
on 730 daily observations (after module imports).

## Additional registered studies

All tests preserve provenance and the selected inclusive range. Their `stats`
and test payload carry the same p, q and verdict. Each is a single prespecified
test (`q=p`); running several different studies does not provide family-wide
false-discovery control. Significance indicates rejection of the stated null,
not causation or proof of model assumptions. Unestablished calibration conditions
are explicit in `method.assumptions`. Snippets expect range-filtered inputs.

| Task | Study | Method and defaults |
| --- | --- | --- |
| QE-20 | `unusualness` | Latest y versus earlier observations; ddof=1 z-score, weak ECDF, conservative two-sided add-one tail p, exact binomial 95% percentile CI. Latest observation excluded from historical estimates. |
| QE-07 | `granger` | VAR with intercept; BIC selects lag 0..`maxlags=5`; directional X-to-Y F-test. Lag zero reports no lagged evidence (F=0, p=1). |
| QE-08 | `structural_break_test` | Bai-Perron fixed-count regression segmentation using installed ruptures Dynp/CostLinear; statsmodels residual CUSUM p-value. Defaults `n_breaks=1`, `min_segment=30`, `jump=5`. |
| QE-08 | `structural_breaks` | Same fit and CUSUM evidence, with overlay markers at the first observation of each new segment. |
| QE-09 | `walk_forward` | Expanding one-step forecasts; AR(1) versus AR(1)+lagged X. `train_size=120` usable lagged pairs and at least 30 held-out observations (151 total). One-sided Clark-West HAC test with normal 95% CI. Requires positive raw MSE improvement before assigning significant/weak verdict. |
| QE-33 | `placebo` | Lag-one Pearson correlation; enumerate circular shifts, excluding offsets within `guard=5` observations of zero in either direction. Absolute-tail add-one p; preserves series order, with intentional wraparound. |
| residual diagnostic | `adf_residuals` | OLS y~1+x, residual ADF without deterministic term, BIC up to `maxlags=5`; Engle-Granger/MacKinnon p-value accounts for estimated residuals. |

Granger's F p-values are nominal after lag selection and require stationary
transforms and suitable innovations. Lags count observations. Break locations
are descriptive fixed-count SSR minimizers, with no location confidence interval;
CUSUM supplies the separate global instability test and can miss pure slope
changes. A small CUSUM p means instability, not stability. Walk-forward training
uses only past targets. Placebo p-values use a stationary-shift surrogate null
and are approximate when nearby shifts are excluded. Residual ADF significance
means rejecting a unit root, while cointegration interpretation additionally
requires I(1) input levels. No model automatically differences supplied data.

Reference tests additionally cover brute-force multi-break OLS searches,
statsmodels CUSUM/VAR/ADF/Engle-Granger, per-origin statsmodels forecasts,
Clark-West HAC inference, exhaustive NumPy circular shifts, textbook z-scores,
SciPy ECDF and exact beta-distribution interval bounds. Every new registry entry
has contract, provenance, range/future-exclusion and two-second runtime checks.
