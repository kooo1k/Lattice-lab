'use client';

// Runs the live model_fit whenever the model, the estimation settings, the selected range or Run change: the
// toolbar's model (outcome ~ driver + terms), or a workspace's fixed model such as the Weekend gap. Only when the
// API cannot be reached does the page fall back to the example model shipped in contracts/fixtures, labelled.
import type { StudyResult } from '@contracts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, describeError, type RunRequest } from '@/lib/api';
import { estimationOf } from '@/lib/model';
import { modelRequest, withOutcomeLabel, type ModelTermSpec } from '@/lib/modelFit';
import { seriesMetadata } from '@/lib/units';
import type { FormulaTerm, ItemRef } from '@/lib/workspace';
import { currentPair } from '@/lib/workspace';
import type { SelectedRange } from './StackedChart';
import sample from '../../../../contracts/fixtures/study_model_fit.json';

/** The offline fallback: the example model the API ships, never shown as a live fit. */
const raw = sample as unknown as StudyResult;
export const SAMPLE_MODEL = withOutcomeLabel(raw, seriesMetadata(raw)[String(raw.params.y)]?.label ?? String(raw.params.y));

export type ModelRun =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ok'; result: StudyResult }
  /** offline: the API could not be reached at all (as opposed to answering with an error). */
  | { status: 'error'; error: string; offline: boolean };

export interface FixedModel {
  y: string;
  terms: ModelTermSpec[];
  lags?: number;
  window?: number;
  /** Start of the model's default sample; otherwise the last 365 days. */
  from?: string;
}

const NO_TERMS: readonly FormulaTerm[] = [];
const iso = (sec: number) => new Date(sec * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z');

export function useModelFit(
  items: readonly ItemRef[] | null,
  terms: readonly string[],
  selection: SelectedRange | null,
  seq: number,
  opts: { fixed?: FixedModel | null; /** Custom formula terms, fitted after the model's own terms. */ formulaTerms?: readonly FormulaTerm[]; labelOf?: (id: string) => string; workspaceId?: string; /** The user's hypothesis, sent with the run and kept in the ledger. */ hypothesis?: () => string } = {},
) {
  const pair = useMemo(() => (items ? currentPair({ items: [...items] }) : { y: null, x: null }), [items]);
  const est = useMemo(() => (items ? estimationOf(items) : { window: null, lags: null }), [items]);
  const regressors = useMemo(() => [pair.x, ...terms].filter((v, i, a): v is string => !!v && v !== pair.y && a.indexOf(v) === i), [pair, terms]);
  const fixed = opts.fixed ?? null;
  const labelOf = opts.labelOf;
  const custom = opts.formulaTerms ?? NO_TERMS;
  const labels = regressors.map((id) => labelOf?.(id) ?? id).join('|');
  const recordedSeq = useRef(0);
  const key = JSON.stringify([items != null, fixed, pair.y, regressors, labels, custom, est, selection?.from, selection?.to, seq]);
  const [run, setRun] = useState<ModelRun>({ status: 'idle' });
  const [request, setRequest] = useState<RunRequest | null>(null);

  useEffect(() => {
    if (!items || (!fixed && (!pair.y || (!regressors.length && !custom.length)))) {
      setRun({ status: 'idle' });
      setRequest(null);
      return;
    }
    let alive = true;
    setRun({ status: 'loading' });
    const now = Math.floor(Date.now() / 86_400_000) * 86_400;
    const range = selection
      ? { from: iso(selection.from), to: iso(selection.to) }
      : { from: fixed?.from ?? iso(now - 365 * 86_400), to: iso(now) };
    const window = est.window ? parseInt(est.window, 10) : undefined;
    const customSpecs: ModelTermSpec[] = custom.map((t) => ({ id: t.id, label: t.label, formula: t.formula }));
    const req = fixed
      ? modelRequest(fixed.y, [...fixed.terms, ...customSpecs], { window: fixed.window, lags: fixed.lags, range })
      : modelRequest(
          pair.y!,
          [...regressors.map((id) => ({ id, label: labelOf?.(id) ?? id })), ...customSpecs],
          { window: window ?? 60, lags: est.lags ?? undefined, range },
        );
    setRequest(req);
    // Recorded only when Run model asked for this fit, not when the page fitted it on load or a setting changed.
    const record = seq > 0 && seq !== recordedSeq.current;
    recordedSeq.current = seq;
    api
      .runStudy({ ...req, record, ...(opts.workspaceId ? { workspaceId: opts.workspaceId } : {}), ...(opts.hypothesis?.().trim() ? { hypothesis: opts.hypothesis().trim() } : {}) })
      .then((result) => alive && setRun(result.payload.kind === 'model' ? { status: 'ok', result } : { status: 'error', error: `The fit returned a ${result.payload.kind}, not a model.`, offline: false }))
      .catch((e) => alive && setRun({ status: 'error', error: describeError(e), offline: e instanceof ApiError && e.status === 0 }));
    return () => {
      alive = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  return { run, request, y: fixed ? fixed.y : pair.y, regressors };
}
