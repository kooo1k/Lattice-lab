# Agent C: quant engine (Codex)

**Owns:** `services/quant/` only. **Branch:** `agent/quant`.
**Builds against:** `contracts/python/lattice_contracts/models.py` and `services/quant/lattice_quant/registry.py` (the `Model` and `ModelContext` shapes are frozen).
**Libraries:** numpy, pandas, scipy, statsmodels, arch, ruptures. No network access in models: inputs arrive cleaned and aligned.

## How a model works
Each study id in `contracts/api.md` is one `Model` registered in `lattice_quant`. `run(ctx)` returns a `StudyResult` with the right `payload.kind`, `stats` with intervals and p or q values, `verdict` from `verdict_from_q`, `method` (formula plus checked assumptions) and `pythonSnippet` that reproduces the main number. Pass `ctx.provenance` through unchanged.

## Tasks, in order
1. **QE-01** Package layout, registry wiring, shared helpers (alignment checks, bootstrap utility). **QE-29** verdict rules (already sketched in `registry.py`).
2. **QE-02, QE-03, QE-04** Bootstrap intervals (stationary bootstrap), correlation suite, rolling OLS with Newey-West errors → studies `rolling_beta`, `rolling_corr_multi`.
3. **QE-20** Unusualness (z-scores, empirical percentiles).
4. **QE-07, QE-08, QE-09, QE-33** Granger, structural breaks (Bai-Perron via ruptures, CUSUM), walk-forward validation, placebo → tests `granger`, `structural_break_test`, `walk_forward`, `placebo`, `adf_residuals`.
5. **QE-15, QE-16, QE-18** Volatility regimes, change points, regime-conditional statistics → `regime_shading` overlay, `regime_scatter` lens, `regime_conditional` test. Markov-switching via statsmodels `MarkovRegression` (3 states).
6. **GR-01, GR-02** Edge job: rolling correlations and betas for all pairs in the universe, p values, Benjamini-Hochberg q values → `corr_surface`, `corr_heatmap`, `eigen_spectrum` (with Marchenko-Pastur edge).
7. **QE-19, QE-24** Move decomposition and scenario propagation → `scenario_fan`.
8. **HL-01, HL-02, HL-03, HL-07** Hypothesis lab: rule-based claim parser to `HypothesisSpec` (no AI key needed), test battery by claim type, overall verdict, `would_change`; the weekend-gap study (`weekend_gap`) using the Monday-open proxy in `docs/ARCHITECTURE.md`.
9. **QE-27, QE-28, PF-03, PF-05** AMM pool maths (constant product and concentrated liquidity), portfolio exposure regression, exit liquidity → `exit_liquidity` lens.
10. **AI-03** Rule-based "Ask why": template sentences from the move decomposition.
11. **QE-32** Tests for every method against reference results (statsmodels or scipy on fixed seeds, or textbook values).

## Definition of done
- `pytest services/quant` passes; each study id in `contracts/api.md` assigned to you has a test that validates its output with `StudyResult.model_validate`.
- Runtime: any single study under 2 seconds on 2 years of daily data.

## Do not
- Fetch data or read files outside test fixtures.
- Report a result without uncertainty, or call a weak result significant.
