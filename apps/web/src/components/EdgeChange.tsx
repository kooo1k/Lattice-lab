'use client';

import { useMemo, useState } from 'react';
import { api, describeError, type LedgerRun, type RunRequest } from '@/lib/api';
import { fmtNum, fmtP } from '@/lib/format';
import { plainError } from '@/lib/provenance';
import { formatDay } from '@/lib/time';
import { useReportProvenance } from './ProvenanceProvider';
import type { Load } from './RiskStudies';
import { Term } from './Term';

const PAIR_STUDIES = new Set(['rolling_beta', 'rolling_corr_multi', 'granger', 'regime_scatter',
  'regime_conditional', 'structural_break_test', 'structural_breaks', 'walk_forward', 'placebo', 'adf_residuals']);

export function edgeRequest(run: LedgerRun): RunRequest | null {
  if (run.p == null || !run.range) return null;
  const params = run.params;
  let { x, y } = params;
  if (run.studyId === 'weekend_gap') {
    const asset = params.asset ?? params.x ?? params.y ?? 'nvdax';
    x = `${asset}_weekend_move`;
    y = `${asset}_monday_gap`;
  } else if (run.studyId === 'model_fit') {
    let terms = params.terms;
    try { if (typeof terms === 'string') terms = JSON.parse(terms); } catch { return null; }
    if (!Array.isArray(terms) || terms.length !== 1 || (params.regime && params.regime !== 'all')) return null;
    const term = terms[0];
    x = typeof term === 'string' ? term
      : term && !term.formula && (!term.role || term.role === 'regressor') ? (term.source ?? term.id) : null;
    if (x === 'weekend' && typeof y === 'string' && y.endsWith('_monday_gap')) x = y.replace(/_monday_gap$/, '_weekend_move');
  } else if (!PAIR_STUDIES.has(run.studyId)) return null;
  if (typeof x !== 'string' || typeof y !== 'string' || x === y) return null;
  return { studyId: 'edge_change', range: run.range, record: false, params: {
    x, y, metric: run.studyId === 'rolling_corr_multi' || params.metric === 'correlation' ? 'correlation' : 'beta',
    window: y.endsWith('_monday_gap') ? 26 : 60,
  } };
}

type Estimate = { from: string; to: string; estimate: number; ci: [number, number] };
type Change = { previous: Estimate; current: Estimate; change: number; ci: [number, number]; p: number; status: string; directionReversed: boolean };

export function EdgeChange({ run, nameOf }: { run: LedgerRun; nameOf: (id: string) => string }) {
  const request = edgeRequest(run);
  const [load, setLoad] = useState<Load | null>(null);
  const result = load?.status === 'ok' ? load.result : null;
  const latest = result?.payload.kind === 'lens' ? result.payload.data.latest as Change | undefined : null;
  useReportProvenance(`edge-change-${run.id}`, useMemo(() => result ?
    [{ usedBy: 'Link change', provenance: result.provenance }] : [], [result]));
  if (!request) return null;
  const { x, y, metric, window } = request.params;
  return (
    <section className="ledger-edge" aria-label="Link change">
      <div className="mw-card-head">
        <h3><Term k="edgeChange">Link change</Term></h3>
        <span className="dim">{nameOf(String(x))} → {nameOf(String(y))} · {String(window)} observations per window</span>
        {!latest && <button type="button" className="quiet-button" disabled={load?.status === 'loading'} onClick={() => {
          setLoad({ status: 'loading' });
          void api.runStudy(request).then((value) => setLoad({ status: 'ok', result: value }))
            .catch((err) => setLoad({ status: 'error', error: describeError(err) }));
        }}>{load?.status === 'loading' ? 'Checking…' : 'Check link change'}</button>}
      </div>
      {load?.status === 'error' && <p className="dim" role="alert">{plainError(load.error)}</p>}
      {result?.refusal && <p className="dim" role="status">{result.refusal.reason}</p>}
      {latest && (
        <>
          <table className="mw-kv small">
            <thead><tr><th>Window</th><th>Dates</th><th>{metric === 'beta' ? 'Beta' : 'Correlation'}</th><th>95% interval</th></tr></thead>
            <tbody>
              {(['previous', 'current'] as const).map((id) => {
                const row = latest[id];
                return <tr key={id}><th>{id === 'previous' ? 'Earlier' : 'Later'}</th>
                  <td>{formatDay(row.from)} to {formatDay(row.to)}</td><td>{fmtNum(row.estimate)}</td>
                  <td>{fmtNum(row.ci[0])} to {fmtNum(row.ci[1])}</td></tr>;
              })}
            </tbody>
          </table>
          <p><strong>{latest.directionReversed ? 'Reversed direction' : latest.status.charAt(0).toUpperCase() + latest.status.slice(1)}</strong>
            {' · '}Change {fmtNum(latest.change)} (95% interval {fmtNum(latest.ci[0])} to {fmtNum(latest.ci[1])}) · p {fmtP(latest.p)}</p>
        </>
      )}
    </section>
  );
}
