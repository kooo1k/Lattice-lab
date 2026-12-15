import type { StudyResult } from '@contracts';
import model from '../../public/recorded/22b4648d682969237e28c80e8f36f4ec97c59b226844f081b9474a818a41a526.json';
import gap from '../../public/recorded/2c520c4ab3c223932540dca40e0d57124d3b4293befa0ec0b32809c26746ae04.json';
import backtest from '../../public/recorded/8b53ca879e2b958187793b15e6f3ccab6e0c14a2735dba907dda521120d6d6ac.json';
import catalogue from '../../public/recorded/b2be7724c5318593f8efb0b82a11ba816b2b3f78f0e00fc29366fc47e7a0083e.json';
import manifest from '../../public/recorded/index.json';
import { ALPHA } from './ledger';
import { weekendContrast } from './weekend';

export const landingSnapshotAt = manifest.snapshotAt;

const decision = (passes: boolean | null) => passes === null ? 'untested' : passes ? 'yes' : 'no';

/** The shipped NVDAx model, weekend study and default signal check, read on the server. */
export function landingExample() {
  const regressor = model.payload.spec.terms.find((term) => term.role === 'regressor');
  const coefficient = model.payload.coefficients.find(({ term }) => term === regressor?.id);
  const edge = weekendContrast(gap as unknown as StudyResult)?.edge;
  const returnLowerBound = backtest.payload.data.costRange.upper.totalReturnCi[0];

  return {
    symbol: catalogue.assets.find(({ asset }) => asset === gap.params.asset)?.symbol ?? gap.params.asset,
    tracks: decision(coefficient ? coefficient.p < ALPHA : null),
    beats: decision(edge == null ? null : edge === 'some'),
    survivesCosts: decision(Number.isFinite(returnLowerBound) ? returnLowerBound > 0 : null),
    mondayGaps: model.payload.series.map(({ y }) => y),
  };
}
