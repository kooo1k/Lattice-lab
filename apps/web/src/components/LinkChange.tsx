'use client';

// Ledger › a tested link (a run with an outcome and a driver), opened: has the link changed since? The API's edge_change
// study compares the latest window with the one before it over the last year; this panel places its numbers.
import { useMemo } from 'react';
import { fmtNum, fmtP } from '@/lib/format';
import { LINK_STATUS, linkMetric, readLinkChange, type WindowEstimate } from '@/lib/linkChange';
import { plainError } from '@/lib/provenance';
import { formatDay } from '@/lib/time';
import { useStudy } from './RiskStudies';
import { Term } from './Term';

const WINDOW = 60;
const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmtNum(Math.abs(v), 3)}`;
const interval = (ci: [number, number] | null) => (ci ? ` [${signed(ci[0])}, ${signed(ci[1])}]` : '');
const span = (w: WindowEstimate) => `${formatDay(w.from, false)} – ${formatDay(w.to, false)}`;

export function LinkChange({ studyId, x, y, nameOf, workspaceId }: { studyId: string; x: string; y: string; nameOf: (id: string) => string; workspaceId: string }) {
  const metric = linkMetric(studyId);
  const params = useMemo(() => ({ x, y, metric, window: WINDOW }), [x, y, metric]);
  const load = useStudy('edge_change', params, 365, workspaceId);
  const c = load.status === 'ok' ? readLinkChange(load.result) : null;
  const word = metric === 'beta' ? 'β' : 'correlation';
  return (
    <div className="lc" aria-busy={load.status === 'loading'}>
      <span className="ledger-settings-k">
        <Term k="linkChange">Has the link changed?</Term>
      </span>
      {load.status === 'loading' && (
        <div className="ph-lines lc-ph" role="status">
          <span className="sr-only">Comparing the latest windows</span>
          <span className="ph" />
          <span className="ph" />
        </div>
      )}
      {load.status === 'error' && <p className="dim small">Not run: <span title={load.error}>{plainError(load.error)}</span></p>}
      {load.status === 'ok' && !c && <p className="dim small">The API returned no comparison for this pair.</p>}
      {c && (
        <div className="lc-body">
          <p className="lc-head">
            <span className={`pill pill-sm pill-${LINK_STATUS[c.status].tone}`}>
              <Term k="linkStatus">{LINK_STATUS[c.status].label}</Term>
            </span>
            {c.directionReversed && <span className="pill pill-sm pill-warn">sign flipped</span>}
            <span className="dim small">
              {nameOf(y)} on {nameOf(x)} · {word} in two {c.window ?? WINDOW}-observation windows
            </span>
          </p>
          <table className="mw-kv small lc-table">
            <tbody>
              <tr>
                <th>Window before</th>
                <td className="dim">{span(c.previous)}</td>
                <td className="n">
                  {signed(c.previous.estimate)}
                  <span className="dim">{interval(c.previous.ci)}</span>
                </td>
                <td className="n dim">p {fmtP(c.previous.p)}</td>
              </tr>
              <tr>
                <th>Latest window</th>
                <td className="dim">{span(c.current)}</td>
                <td className="n">
                  {signed(c.current.estimate)}
                  <span className="dim">{interval(c.current.ci)}</span>
                </td>
                <td className="n dim">p {fmtP(c.current.p)}</td>
              </tr>
              <tr className="lc-diff">
                <th>Change</th>
                <td />
                <td className="n">
                  <b>{signed(c.change)}</b>
                  <span className="dim">{interval(c.ci)}</span>
                </td>
                <td className="n">p {fmtP(c.p)}</td>
              </tr>
            </tbody>
          </table>
          {c.finding && <p className="dim small">{c.finding}</p>}
        </div>
      )}
    </div>
  );
}
