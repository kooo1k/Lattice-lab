'use client';

// Runs the live model_fit for the workbench's model (outcome ~ driver + terms) whenever the model, the estimation
// settings, the selected range or Run change. When the live fit fails, the page can show the sample model the
// API ships in contracts/fixtures, always labelled as such and never as the user's model.
import type { StudyResult } from '@contracts';
import { useEffect, useMemo, useState } from 'react';
import { api, describeError } from '@/lib/api';
import { modelRequest } from '@/lib/modelFit';
import type { ItemRef } from '@/lib/workspace';
import type { SelectedRange } from './StackedChart';
import { currentPair } from '@/lib/workspace';
import { estimationOf } from '@/lib/model';
import sample from '../../../../contracts/fixtures/study_model_fit.json';

export const SAMPLE_MODEL = sample as unknown as StudyResult;

export type ModelRun =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ok'; result: StudyResult }
  | { status: 'error'; error: string };

const iso = (sec: number) => new Date(sec * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

export function useModelFit(items: readonly ItemRef[] | null, terms: readonly string[], selection: SelectedRange | null, seq: number) {
  const pair = useMemo(() => (items ? currentPair({ items: [...items] }) : { y: null, x: null }), [items]);
  const est = useMemo(() => (items ? estimationOf(items) : { window: null, lags: null }), [items]);
  const regressors = useMemo(() => [pair.x, ...terms].filter((v, i, a): v is string => !!v && v !== pair.y && a.indexOf(v) === i), [pair, terms]);
  const key = JSON.stringify([pair.y, regressors, est, selection?.from, selection?.to, seq]);
  const [run, setRun] = useState<ModelRun>({ status: 'idle' });

  useEffect(() => {
    if (!pair.y || !regressors.length) {
      setRun({ status: 'idle' });
      return;
    }
    let alive = true;
    setRun({ status: 'loading' });
    const now = Math.floor(Date.now() / 86_400_000) * 86_400;
    const range = selection ? { from: iso(selection.from), to: iso(selection.to) } : { from: iso(now - 365 * 86_400), to: iso(now) };
    const window = est.window ? parseInt(est.window, 10) : undefined;
    api
      .runStudy(modelRequest(pair.y, regressors, { window, lags: est.lags ?? undefined, range }))
      .then((result) => alive && setRun(result.payload.kind === 'model' ? { status: 'ok', result } : { status: 'error', error: `The fit returned a ${result.payload.kind}, not a model.` }))
      .catch((e) => alive && setRun({ status: 'error', error: describeError(e) }));
    return () => {
      alive = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  return { run, y: pair.y, regressors };
}
