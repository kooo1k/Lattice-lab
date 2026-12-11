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
