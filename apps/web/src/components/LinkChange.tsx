'use client';

// Ledger › a tested link (a run with an outcome and a driver), opened: has the link changed? The API's edge_change
// study compares the latest window with the one before it, over the run's own archived sample (the last year when the
// run has none); weekly links use windows that fit twice in that sample. This panel places the API's numbers.
import { useEffect, useState } from 'react';
import { api, dataEnd, describeError, type Range } from '@/lib/api';
import { fmtNum, fmtP } from '@/lib/format';
import { LINK_STATUS, linkMetric, linkWindow, readLinkChange, type RunLink, type WindowEstimate } from '@/lib/linkChange';
import { plainError } from '@/lib/provenance';
import { rangeEnding } from '@/lib/regimeMap';
import { dataCutoff, formatDay } from '@/lib/time';
import type { Load } from './RiskStudies';
import { Term } from './Term';

const signed = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmtNum(Math.abs(v), 3)}`;
const interval = (ci: [number, number] | null) => (ci ? ` [${signed(ci[0])}, ${signed(ci[1])}]` : '');
const span = (w: WindowEstimate) => `${formatDay(w.from)} – ${formatDay(w.to)}`;

export function LinkChange({
  studyId,
  link,
  range,
  nameOf,
  workspaceId,
}: {
  studyId: string;
  link: RunLink;
  /** The run's archived sample; without one, the last year. */
  range: Range | null | undefined;
  nameOf: (id: string) => string;
  workspaceId: string;
}) {
  const { x, y } = link;
  const metric = linkMetric(studyId);
  const window = linkWindow(link, range);
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const from = range?.from;
  const to = range?.to;
  useEffect(() => {
    let live = true;
    setLoad({ status: 'loading' });
    const sample = from && to ? Promise.resolve({ from, to }) : dataEnd().then((end) => rangeEnding(dataCutoff(end), 365));
    sample.then((range) => live ? api.runStudy({ studyId: 'edge_change', params: { x, y, metric, window }, range, workspaceId, record: false }) : null)
      .then((result) => live && result && setLoad({ status: 'ok', result }))
      .catch((e: unknown) => live && setLoad({ status: 'error', error: describeError(e) }));
    return () => {
      live = false;
    };
  }, [x, y, metric, window, from, to, workspaceId]);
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
              {nameOf(y)} on {nameOf(x)} · {word} in two windows of {c.window ?? window} {link.weekly ? 'weekends' : 'observations'}
              {range ? ', within the run’s sample' : ', over the last year'}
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
