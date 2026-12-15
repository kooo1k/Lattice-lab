import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { OverlayPayload, StudyDef, StudyResult } from '@contracts';
import manifest from '../../public/recorded/index.json';
import type { RunRequest, WeekendAssets } from './api';
import { backtestData, backtestRequest, strategyFor } from './backtest';
import { verdictInfo } from './format';
import { ALPHA } from './ledger';
import { firstRegressor, modelRequest, weekendModel } from './modelFit';
import { recordingKey, type RecordingIndex } from './recordings';
import { defaultParams } from './registry';
import { dataCutoff, secToIso } from './time';
import { weekendContrast } from './weekend';
import { influenceOf } from './weekendDiag';
import { DEFAULT_WEEKEND_ASSET } from './workspaces';

const archive: RecordingIndex = manifest;
export const landingSnapshotAt = archive.snapshotAt;

export interface LandingVerdict {
  label: string;
  value: string;
  tone?: 'positive' | 'warning';
}

async function readRecorded<T>(endpoint: string, request?: RunRequest): Promise<{ key: string; data: T }> {
  const init = request ? { method: 'POST', body: JSON.stringify(request) } : undefined;
  const key = await recordingKey(endpoint, init);
  const entry = archive.entries[key];
  if (entry?.path !== endpoint || entry.status !== 200 || entry.method !== (init?.method ?? 'GET')) {
    throw new Error(`Landing recording is missing for ${request?.studyId ?? endpoint}.`);
  }
  const contents = await readFile(path.join(process.cwd(), 'public', 'recorded', `${key}.json`), 'utf8');
  return { key, data: JSON.parse(contents) as T };
}

function check(label: string, passes: boolean | null): LandingVerdict {
  return { label, value: passes === null ? 'Untested' : passes ? 'yes' : 'no', tone: passes ? 'positive' : undefined };
}

function costVerdict(label: string, verdict: StudyResult['verdict'] | null): LandingVerdict {
  const info = verdictInfo(verdict);
  return { label, value: verdict === 'not_significant' ? 'No edge' : info?.label ?? 'Untested' };
}

/** Rebuild the default page requests at the archive's data cutoff. No network calls are needed. */
export async function landingExample() {
  const [assets, demo, studies] = await Promise.all([
    readRecorded<WeekendAssets>('/weekend/assets'),
    readRecorded<{ macroModel: RunRequest }>('/demo/studies'),
    readRecorded<StudyDef[]>('/studies'),
  ]);
  const asset = assets.data.assets.find((item) => item.asset === DEFAULT_WEEKEND_ASSET && item.eligible);
  const gapDefinition = studies.data.find((study) => study.id === 'weekend_gap');
  if (!asset || !gapDefinition) throw new Error('The landing asset or Weekend gap definition is missing from the archive.');
  const fixed = weekendModel(asset.asset, asset);
  const cutoff = dataCutoff(Date.parse(landingSnapshotAt));
  const range = { from: fixed.from, to: secToIso(cutoff / 1000) };
  const macroRequest = demo.data.macroModel;
  const run = (request: RunRequest) => readRecorded<StudyResult>('/studies/run', request);
  const [weekend, gap, macro, regime, signal] = await Promise.all([
    run(modelRequest(fixed.y, fixed.terms, { lags: fixed.lags, window: fixed.window, range })),
    run({ studyId: gapDefinition.id, params: { ...defaultParams(gapDefinition), asset: asset.asset }, range }),
    run(macroRequest),
    run({ studyId: 'regime_shading', params: { y: macroRequest.params.y }, range: macroRequest.range }),
    run(backtestRequest(strategyFor(asset), cutoff)),
  ]);

  const fit = weekend.data.payload;
  const macroFit = macro.data.payload;
  const shading: OverlayPayload['shading'] = regime.data.payload.kind === 'overlay' ? regime.data.payload.shading : undefined;
  const backtest = backtestData(signal.data);
  if (fit.kind !== 'model' || macroFit.kind !== 'model' || !shading?.length || !backtest?.monteCarlo || !backtest.costRange) {
    throw new Error('The landing recordings are missing expected model or backtest data.');
  }
  const regressor = firstRegressor(fit);
  const coefficient = fit.coefficients.find(({ term }) => term === regressor?.id);
  const points = fit.series.flatMap(({ date, x, y, fitted }) => {
    const move = regressor ? x[regressor.id] : undefined;
    return move != null && [move, y, fitted].every(Number.isFinite) ? [{ date, x: move, y, fitted }] : [];
  });
  if (!points.length) throw new Error('The landing recording has no weekend pairs.');

  const contrast = weekendContrast(gap.data);
  const { lower, upper } = backtest.costRange;
  const lowerBound = upper.totalReturnCi?.[0];
  const survivesCosts = lowerBound == null ? null : lowerBound > 0;
  const lossRange = backtest.monteCarlo.lossProbabilityCi;
  const drivers = macroFit.coefficients.flatMap(({ term, label, p }) => {
    if (term === 'intercept') return [];
    const name = { us10y_real: '10-year TIPS yield', reserves: 'Bank reserves', usd_broad: 'Broad US dollar' }[term] ?? label;
    return [{ label: name, value: p < ALPHA ? 'Significant' : 'Not significant', tone: p < ALPHA ? 'positive' as const : undefined }];
  });

  return {
    keys: { assets: assets.key, demo: demo.key, studies: studies.key, weekend: weekend.key, gap: gap.key, macro: macro.key, regime: regime.key, signal: signal.key },
    symbol: asset.symbol,
    points,
    weekendRows: [
      check('Tracks the Monday gap', coefficient ? coefficient.p < ALPHA : null),
      check('Beats the pre-open price', contrast?.edge ? contrast.edge === 'some' : null),
      check('Survives trading costs', survivesCosts),
    ],
    macroRows: drivers,
    signalRows: [
      costVerdict('Fee only', lower.verdict),
      costVerdict('Fee + price impact', upper.verdict),
      { label: 'Chance of a loss', value: !lossRange ? 'Uncertain' : lossRange[0] > 0.5 ? 'Likely' : lossRange[1] < 0.5 ? 'Unlikely' : 'Uncertain', tone: lossRange && lossRange[0] > 0.5 ? 'warning' as const : undefined },
    ],
    hookRows: [
      { label: 'Out of sample', value: contrast?.edge === 'none' ? 'fails' : contrast?.edge === 'some' ? 'passes' : 'untested' },
      { label: 'After costs', value: survivesCosts === null ? 'untested' : survivesCosts ? 'passes' : 'fails' },
      { label: 'One weekend drives it', value: (influenceOf(gap.data)?.flagged.length ?? 0) === 1 ? 'warning' : 'unconfirmed', tone: 'warning' as const },
    ],
    regimes: shading,
    fan: backtest.monteCarlo.equityFan,
    costs: { fee: lower.referenceCostBps, total: upper.referenceCostBps },
  };
}
