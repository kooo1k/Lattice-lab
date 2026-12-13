// The landing page's example: the Weekend gap model and its out-of-sample test, live from the API when it answers
// (on the same one-year range the workspace uses, so the API's cache is shared), otherwise the same two responses
// as the API returned them on RECORDED_ON, labelled as recorded. Nothing here computes a statistic.
import type { StudyResult } from '@contracts';
import { api, API_CONFIGURED } from './api';
import { modelRequest, WEEKEND_MODEL, weekendModel, withOutcomeLabel } from './modelFit';
import { DEFAULT_WEEKEND_ASSET } from './workspaces';
import recordedModel from '../data/weekend-model.json';
import recordedGap from '../data/weekend-gap.json';

export const RECORDED_ON = '2026-12-12';

export interface WeekendExample {
  model: StudyResult;
  gap: StudyResult;
  live: boolean;
  /** The asset, as the API lists it (GET /weekend/assets); the recorded example's own asset otherwise. */
  asset: string;
  symbol: string;
}

const iso = (sec: number) => new Date(sec * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

export async function weekendExample(waitMs = 8000): Promise<WeekendExample> {
  const now = Math.floor(Date.now() / 86_400_000) * 86_400;
  const range = { from: WEEKEND_MODEL.from, to: iso(now) };
  // No API address (e.g. a build without one): use the recorded responses straight away.
  if (API_CONFIGURED) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const [model, gap, m] = await Promise.race([
        api.weekendAssets().then((list) => {
          const row = list.assets.find((a) => a.asset === DEFAULT_WEEKEND_ASSET && a.eligible) ?? list.assets.find((a) => a.eligible);
          if (!row) throw new Error('no eligible asset');
          const m = weekendModel(row.asset, { symbol: row.symbol, underlying: row.underlying });
          return Promise.all([
            // The landing page's own ledger: rendering it (by visitors or scripted checks) never adds tests to a research workspace.
            api.runStudy({ ...modelRequest(m.y, m.terms, { lags: m.lags, window: m.window, range }), workspaceId: 'landing' }),
            api.runStudy({ studyId: 'weekend_gap', params: { asset: row.asset }, range, workspaceId: 'landing' }),
            Promise.resolve({ ...m, asset: row.asset, symbol: row.symbol }),
          ] as const);
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), waitMs);
        }),
      ]);
      if (model.payload.kind === 'model' && gap.studyId === 'weekend_gap') return { model: withOutcomeLabel(model, m.yLabel), gap, live: true, asset: m.asset, symbol: m.symbol };
    } catch {
      // Unreachable, slow or failing: fall through to the recorded responses.
    } finally {
      clearTimeout(timer);
    }
  }
  // The recorded responses are for the recorded model's own asset (its weekend-gap study parameter).
  const gap = recordedGap as unknown as StudyResult;
  const asset = typeof gap.params?.asset === 'string' ? gap.params.asset : DEFAULT_WEEKEND_ASSET;
  const symbol = WEEKEND_MODEL.terms[0]?.label?.split(' ')[0] ?? asset;
  return { model: withOutcomeLabel(recordedModel as unknown as StudyResult, WEEKEND_MODEL.yLabel), gap, live: false, asset, symbol };
}
