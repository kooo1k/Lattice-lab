'use client';

// API calls panel (UI-11): every CoinGecko / FRED / ... call behind what is on screen, from the provenance each
// number carries; call counts come from GET /sources/calls when the API has its call log.
import { feedLabel, plainError } from '@/lib/provenance';
import { usePathname } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api, describeError } from '@/lib/api';
import { callRows, callsBySource, derivedCount, screenOf, type LoggedCall } from '@/lib/apiCalls';
import { sourceName } from '@/lib/inspector';
import { formatClock, formatDay } from '@/lib/time';
import { useProvenanceUsage } from './ProvenanceProvider';

type Log = { status: 'loading' } | { status: 'ok'; calls: LoggedCall[] } | { status: 'missing' } | { status: 'error'; error: string };

export function ApiCallsButton() {
  const usage = useProvenanceUsage();
  const rows = useMemo(() => callRows(usage), [usage]);
  const [open, setOpen] = useState(false);
  if (!usage.length) return null;
  return (
    <>
      <button type="button" className="sb-btn" aria-expanded={open} aria-controls="api-calls" onClick={() => setOpen((o) => !o)}>
        {rows.length} API {rows.length === 1 ? 'call' : 'calls'}
      </button>
      {open && <ApiCallsPanel onClose={() => setOpen(false)} />}
    </>
  );
}

function ApiCallsPanel({ onClose }: { onClose: () => void }) {
  const usage = useProvenanceUsage();
  const path = usePathname();
  const screen = screenOf(path);
  const [log, setLog] = useState<Log>({ status: 'loading' });
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    let alive = true;
    setLog({ status: 'loading' });
    api
      .sourceCalls(screen)
      .then((calls) => alive && setLog({ status: 'ok', calls }))
      .catch((e) => {
        if (!alive) return;
        if (e instanceof ApiError && (e.status === 404 || e.status === 405)) setLog({ status: 'missing' });
        else setLog({ status: 'error', error: describeError(e) });
      });
    return () => {
      alive = false;
    };
  }, [screen]);

  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const rows = useMemo(() => callRows(usage, log.status === 'ok' ? log.calls : null), [usage, log]);
  const bySource = callsBySource(rows);
  const derived = derivedCount(usage);

  return (
    <section id="api-calls" className="calls" aria-label="API calls behind this screen" tabIndex={-1} ref={ref}>
      <div className="calls-head">
        <h2>API calls behind this screen</h2>
        <span className="muted">
          {rows.length} {rows.length === 1 ? 'call' : 'calls'}
          {bySource.map((s) => ` · ${sourceName({ source: s.source }).replace('Data by ', '')} ${s.n}`).join('')}
        </span>
        <button type="button" className="btn-x calls-close" onClick={onClose} aria-label="Close API calls">
          ×
        </button>
      </div>
      <div className="calls-table" role="table" aria-label="API calls">
        <div className="calls-row calls-row-head" role="row">
          <span role="columnheader">Source</span>
          <span role="columnheader">Feed</span>
          <span role="columnheader">Behind</span>
          <span role="columnheader">Fetched</span>
          <span role="columnheader">Data as of</span>
          <span role="columnheader" className="right">
            Calls
          </span>
        </div>
        {rows.map((r) => (
          <div key={`${r.source} ${r.endpoint}`} className="calls-row" role="row">
            <span role="cell" className={r.source === 'coingecko' ? 'cg' : ''}>
              {sourceName(r)}
              {r.sample && <span className="tag-sample">sample</span>}
            </span>
            <span role="cell" title={`Request: ${r.endpoint}`}>
              {feedLabel(r)}
            </span>
            <span role="cell" className="muted" title={r.usedBy.join('\n')}>
              {r.usedBy.length <= 2 ? r.usedBy.join(', ') : `${r.usedBy.slice(0, 2).join(', ')} +${r.usedBy.length - 2} more`}
            </span>
            <span role="cell" className="mono small" title={r.fetchedAt}>
              {formatDay(r.fetchedAt, false)} {formatClock(r.fetchedAt)}
            </span>
            <span role="cell" className="mono small" title={r.asOf}>
              {formatDay(r.asOf, false)}
            </span>
            <span role="cell" className="mono right" title={r.lastAt ? `last call ${r.lastAt}` : undefined}>
              {r.count ?? '—'}
            </span>
          </div>
        ))}
        {rows.length === 0 && <div className="muted pad">Nothing on screen came from an upstream API call.</div>}
      </div>
      <div className="calls-foot small dim">
        {derived > 0 && <span>{derived} computed by Lattice from these calls (rolling betas, tests, lenses). </span>}
        {log.status === 'missing' && <span>Call counts appear once the API keeps a call log; until then the list comes from the sources on screen.</span>}
        {log.status === 'error' && <span className="error" title={log.error}>Could not read the call log: {plainError(log.error)}</span>}
        {log.status === 'loading' && <span>Reading the call log…</span>}
      </div>
    </section>
  );
}
