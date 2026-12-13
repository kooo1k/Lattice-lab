// The landing page's example: the Weekend gap model and its out-of-sample test, live from the API when it answers
// (on the same one-year range the workspace uses, so the API's cache is shared), otherwise the same two responses
// as the API returned them on RECORDED_ON, labelled as recorded. Nothing here computes a statistic.
import type { StudyResult } from '@contracts';
import { api, API_CONFIGURED } from './api';
import { modelRequest, WEEKEND_MODEL, withOutcomeLabel } from './modelFit';
import recordedModel from '../data/weekend-model.json';
import recordedGap from '../data/weekend-gap.json';

export const RECORDED_ON = '2026-12-12';

export interface WeekendExample {
  model: StudyResult;
  gap: StudyResult;
  live: boolean;
}

const iso = (sec: number) => new Date(sec * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

export async function weekendExample(waitMs = 8000): Promise<WeekendExample> {
  const now = Math.floor(Date.now() / 86_400_000) * 86_400;
  const range = { from: WEEKEND_MODEL.from, to: iso(now) };
  // No API address (e.g. a build without one): use the recorded responses straight away.
  if (API_CONFIGURED) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const [model, gap] = await Promise.race([
        Promise.all([
          // The landing page's own ledger: rendering it (by visitors or scripted checks) never adds tests to a research workspace.
          api.runStudy({ ...modelRequest(WEEKEND_MODEL.y, WEEKEND_MODEL.terms, { lags: WEEKEND_MODEL.lags, window: WEEKEND_MODEL.window, range }), workspaceId: 'landing' }),
          api.runStudy({ studyId: 'weekend_gap', params: { asset: 'nvdax' }, range, workspaceId: 'landing' }),
        ]),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), waitMs);
        }),
      ]);
      if (model.payload.kind === 'model' && gap.studyId === 'weekend_gap') return { model: withOutcomeLabel(model, WEEKEND_MODEL.yLabel), gap, live: true };
    } catch {
      // Unreachable, slow or failing: fall through to the recorded responses.
    } finally {
      clearTimeout(timer);
    }
  }
  return { model: withOutcomeLabel(recordedModel as unknown as StudyResult, WEEKEND_MODEL.yLabel), gap: recordedGap as unknown as StudyResult, live: false };
}
