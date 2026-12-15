import type { StudyResult } from '@contracts';
import { api, dataEnd } from './api';
import { modelRequest, WEEKEND_MODEL, weekendModel, withOutcomeLabel } from './modelFit';
import { dataCutoff, secToIso } from './time';
import { DEFAULT_WEEKEND_ASSET } from './workspaces';

export interface WeekendExample {
  model: StudyResult;
  gap: StudyResult;
  asset: string;
  symbol: string;
}

/** Uses the active API source for both results so the example follows the rest of the page. */
export async function weekendExample(): Promise<WeekendExample> {
  const [list, end] = await Promise.all([api.weekendAssets(), dataEnd()]);
  const row = list.assets.find((a) => a.asset === DEFAULT_WEEKEND_ASSET && a.eligible) ?? list.assets.find((a) => a.eligible);
  if (!row) throw new Error('The API did not list an eligible Weekend gap asset.');
  const m = weekendModel(row.asset, { symbol: row.symbol, underlying: row.underlying });
  const range = { from: WEEKEND_MODEL.from, to: secToIso(dataCutoff(end) / 1000) };
  const [model, gap] = await Promise.all([
    api.runStudy(modelRequest(m.y, m.terms, { lags: m.lags, window: m.window, range })),
    api.runStudy({ studyId: 'weekend_gap', params: { asset: row.asset }, range }),
  ]);
  if (model.payload.kind !== 'model' || gap.studyId !== 'weekend_gap') throw new Error('The example study did not return its expected result.');
  return { model: withOutcomeLabel(model, m.yLabel), gap, asset: row.asset, symbol: row.symbol };
}
