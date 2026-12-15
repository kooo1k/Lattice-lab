import type { StudyResult } from '@contracts';
import model from '../../public/recorded/22b4648d682969237e28c80e8f36f4ec97c59b226844f081b9474a818a41a526.json';
import gap from '../../public/recorded/4007fa084ebc0864c8004adde64fe725247c14e11287b4c67cd3bd7efecc731c.json';
import signal from '../../public/recorded/8b53ca879e2b958187793b15e6f3ccab6e0c14a2735dba907dda521120d6d6ac.json';
import { ALPHA } from './ledger';
import { weekendContrast } from './weekend';

const answer = (result: boolean | null) => result === null ? 'untested' : result ? 'yes' : 'no';

/** The same NVDAx recordings used by the default Weekend and Signal check pages. */
export function landingEvidence() {
  const fit = model.payload;
  const regressor = fit.spec.terms.find(({ role }) => role === 'regressor');
  const coefficient = fit.coefficients.find(({ term }) => term === regressor?.id);
  const edge = weekendContrast(gap as unknown as StudyResult)?.edge;
  const costReturnLowerBound = signal.payload.data.costRange.upper.totalReturnCi[0];

  return [
    { label: 'Tracks the Monday gap', result: answer(coefficient ? coefficient.p < ALPHA : null) },
    { label: 'Beats the pre-open price', result: answer(edge == null ? null : edge === 'some') },
    { label: 'Survives trading costs', result: answer(Number.isFinite(costReturnLowerBound) ? costReturnLowerBound > 0 : null) },
  ];
}
