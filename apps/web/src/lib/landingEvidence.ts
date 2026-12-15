import type { StudyResult } from '@contracts';
import model from '../../public/recorded/22b4648d682969237e28c80e8f36f4ec97c59b226844f081b9474a818a41a526.json';
import gap from '../../public/recorded/4007fa084ebc0864c8004adde64fe725247c14e11287b4c67cd3bd7efecc731c.json';
import signal from '../../public/recorded/8b53ca879e2b958187793b15e6f3ccab6e0c14a2735dba907dda521120d6d6ac.json';
import { ALPHA } from './ledger';
import { weekendContrast } from './weekend';

/** The same NVDAx recordings used by the default Weekend and Signal check pages. */
export function landingEvidence() {
  const fit = model.payload;
  const regressor = fit.spec.terms.find(({ role }) => role === 'regressor');
  const coefficient = fit.coefficients.find(({ term }) => term === regressor?.id);
  const forecast = weekendContrast(gap as unknown as StudyResult);
  const costs = signal.payload.data.costRange.upper;
  if (!coefficient || forecast?.gain?.p == null || forecast.heldOut == null ||
      forecast.edge == null || costs.totalReturnCi.length !== 2 || fit.series.length !== fit.fit.n) {
    throw new Error('Incomplete NVDAx example in the recorded snapshot');
  }

  return {
    points: fit.series,
    weekends: fit.fit.n,
    coefficient,
    tracks: coefficient.p < ALPHA,
    beatsPreOpen: forecast.edge === 'some',
    forecastP: forecast.gain.p,
    heldOut: forecast.heldOut,
    survivesCosts: costs.totalReturnCi[0] > 0,
    netReturn: costs.totalReturnPct,
    netInterval: costs.totalReturnCi,
  };
}
