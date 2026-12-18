import type { ModelPayload, StudyResult } from '@contracts';

export type Fit = StudyResult & { payload: ModelPayload };
export const drivers: Record<string, string> = {
  us10y_real: '10-year real yield', reserves: 'Fed bank reserves', usd_broad: 'Broad US dollar',
};
export const unit = (id: string) => id === 'us10y_real' ? 'bp' : '%';

export function scale(c: ModelPayload['coefficients'][number], delta: number) {
  const limits = [delta * c.ciLow, delta * c.ciHigh];
  return { estimate: c.estimate * delta, low: Math.min(...limits), high: Math.max(...limits) };
}

export function specification(study: Fit) {
  const { spec } = study.payload;
  return {
    outcome: spec.y, drivers: spec.terms.map(t => t.id),
    start: study.range.from.slice(0, 10), end: study.range.to.slice(0, 10), hac_lags: spec.hacLags,
  };
}

export function asFit(result: StudyResult): Fit {
  if (result.refusal) throw new Error(result.refusal.reason);
  if (result.payload.kind !== 'model' || !result.payload.series.length ||
      !result.payload.coefficients.some(c => c.term !== 'intercept')) {
    throw new Error('This sample has no model estimates.');
  }
  return { ...result, payload: result.payload };
}
