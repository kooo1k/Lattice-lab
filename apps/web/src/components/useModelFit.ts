'use client';

// Runs the live model_fit whenever the model, the estimation settings, the selected range or Run change: the
// toolbar's model (outcome ~ driver + terms), or a workspace's fixed model such as the Weekend gap.
import type { StudyResult } from '@contracts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, describeError, type RunRequest } from '@/lib/api';
import { estimationOf } from '@/lib/model';
import { modelRequest, type ModelTermSpec } from '@/lib/modelFit';
import type { FormulaTerm, ItemRef } from '@/lib/workspace';
import { currentPair } from '@/lib/workspace';
import type { SelectedRange } from './StackedChart';
import { useDataAsOf } from './useDataAsOf';
import { useEngineOffline } from './EngineBoundary';

export type ModelRun =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ok'; result: StudyResult }
  | { status: 'error'; error: string };

export interface FixedModel {
  y: string;
  terms: ModelTermSpec[];
  lags?: number;
  window?: number;
  /** Start of the model's default sample; otherwise the last 365 days. */
  from?: string;
}

interface ModelFitOptions {
  fixed: FixedModel | null;
  labelsReady: boolean;
  labelsError: string | null;
  formulaTerms?: readonly FormulaTerm[];
  labelOf: (id: string) => string;
  workspaceId?: string;
  /** The user's hypothesis, sent with the run and kept in the ledger. */
  hypothesis: () => string;
}

const NO_TERMS: readonly FormulaTerm[] = [];
const iso = (sec: number) => new Date(sec * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

export function useModelFit(
  items: readonly ItemRef[] | null,
  terms: readonly string[],
  selection: SelectedRange | null,
  seq: number,
  { fixed, labelsReady, labelsError, formulaTerms, labelOf, workspaceId, hypothesis }: ModelFitOptions,
) {
  const asOf = useDataAsOf();
  const offline = useEngineOffline();
  const pair = useMemo(() => (items ? currentPair({ items: [...items] }) : { y: null, x: null }), [items]);
  const est = useMemo(() => (items ? estimationOf(items) : { window: null, lags: null }), [items]);
  const regressors = useMemo(() => [pair.x, ...terms].filter((v, i, a): v is string => !!v && v !== pair.y && a.indexOf(v) === i), [pair, terms]);
  const custom = formulaTerms ?? NO_TERMS;
  const driverTerms = !fixed && labelsReady ? regressors.map((id) => ({ id, label: labelOf(id) })) : [];
  const recordedSeq = useRef(0);
  const key = JSON.stringify([items != null, labelsReady, labelsError, fixed, pair.y, regressors, driverTerms, custom, est, selection?.from, selection?.to, asOf, offline, seq]);
  const [run, setRun] = useState<ModelRun>({ status: 'idle' });
  const [request, setRequest] = useState<RunRequest | null>(null);

  useEffect(() => {
    if (!items || (labelsReady && !fixed && (!pair.y || (!driverTerms.length && !custom.length)))) {
      setRun({ status: 'idle' });
      setRequest(null);
      return;
    }
    // A provisional label would change the study's recorded request key and its coefficient labels.
    if (!labelsReady) {
      setRequest(null);
      setRun(labelsError ? { status: 'error', error: labelsError } : { status: 'loading' });
      return;
    }
    let alive = true;
    setRun({ status: 'loading' });
    if (asOf == null && !selection) return;
    const end = Math.floor((asOf ?? 0) / 1000);
    const range = selection
      ? { from: iso(selection.from), to: iso(selection.to) }
      : { from: fixed?.from ?? iso(end - 365 * 86_400), to: iso(end) };
    const window = est.window ? parseInt(est.window, 10) : undefined;
    const customSpecs: ModelTermSpec[] = custom.map((t) => ({ id: t.id, label: t.label, formula: t.formula }));
    const req = fixed
      ? modelRequest(fixed.y, [...fixed.terms, ...customSpecs], { window: fixed.window, lags: fixed.lags, range })
      : modelRequest(
          pair.y!,
          [...driverTerms, ...customSpecs],
          { window: window ?? 60, lags: est.lags ?? undefined, range },
        );
    setRequest(req);
    // Recorded only when Run model asked for this fit, not when the page fitted it on load or a setting changed.
    const record = seq > 0 && seq !== recordedSeq.current;
    recordedSeq.current = seq;
    api
      .runStudy({ ...req, record, ...(workspaceId ? { workspaceId } : {}), ...(!offline && hypothesis().trim() ? { hypothesis: hypothesis().trim() } : {}) })
      .then((result) => alive && setRun(result.payload.kind === 'model' ? { status: 'ok', result } : { status: 'error', error: `The fit returned a ${result.payload.kind}, not a model.` }))
      .catch((e) => alive && setRun({ status: 'error', error: describeError(e) }));
    return () => {
      alive = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  return { run, request, y: fixed ? fixed.y : pair.y, regressors };
}
