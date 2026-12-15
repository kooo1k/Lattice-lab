import { labelWords } from './format';

const NAMES: Record<string, string> = {
  adf: 'ADF unit-root test',
  kpss: 'KPSS stationarity test',
  adf_residuals: 'Cointegration check (ADF on residuals)',
  structural_break_test: 'Structural break test',
  structural_breaks: 'Structural breaks',
  granger: 'Granger causality',
  placebo: 'Placebo test',
  walk_forward: 'Walk-forward test',
  regime_conditional: 'Regime-conditional test',
  regime_scatter: 'Regime scatter',
  regime_comparison: 'Calm vs stressed',
  edge_change: 'Link change test',
  event_study: 'Event study: macro releases',
  corr_surface: 'Correlation surface',
  corr_heatmap: 'Correlation heatmap',
  eigen_spectrum: 'Eigenvalue spectrum',
  correlation_test: 'Correlation test',
  correlation_placebo: 'Correlation placebo',
  weekend_sensitivity: 'Weekend gap: sensitivity',
  weekend_walk_forward: 'Weekend gap: walk-forward',
  weekend_placebo: 'Weekend gap: placebo',
  weekend_bootstrap: 'Weekend gap: bootstrap',
  unusualness: 'Latest observation vs history',
};

export function studyDisplayName(id: string, fallback = labelWords(id)): string {
  return Object.hasOwn(NAMES, id) ? NAMES[id] : fallback;
}
