'use client';

// API calls panel (UI-11, PF-10): every CoinGecko / FRED / ... call behind what is on screen, from the provenance
// each number carries, with the counts and failures from the API's call log (GET /sources/calls). The status-bar
// button shows the logged total for this screen; the log is read again whenever what is on screen changes.
import { feedLabel, plainError } from '@/lib/provenance';
import { reasonLabel } from '@/lib/reasons';
import { usePathname } from 'next/navigation';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ApiError, api, describeError } from '@/lib/api';
import { callRows, callsBySource, derivedCount, logTotals, offScreenCalls, screenOf, type LoggedCall } from '@/lib/apiCalls';
import { sourceName } from '@/lib/inspector';
import { formatClock, formatDay, formatSnapshot } from '@/lib/time';
import { useProvenanceUsage } from './ProvenanceProvider';

type Log = { status: 'loading' } | { status: 'ok'; calls: LoggedCall[] } | { status: 'missing' } | { status: 'error'; error: string };

/** The API's call log for this screen, read again (after a short pause) whenever the data on screen changes. */
function useCallLog(screen: string, version: string, open: boolean): Log {
  const [log, setLog] = useState<Log>({ status: 'loading' });
  useEffect(() => {
    let alive = true;
    const t = setTimeout(() => {
      api
        .sourceCalls(screen)
        .then((calls) => alive && setLog({ status: 'ok', calls: Array.isArray(calls) ? calls : [] }))
        .catch((e) => {
          if (!alive) return;
          if (e instanceof ApiError && (e.status === 404 || e.status === 405)) setLog({ status: 'missing' });
          else setLog({ status: 'error', error: describeError(e) });
        });
    }, 600);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [screen, version, open]);
  return log;
}

export function ApiCallsButton({ snapshotAt }: { snapshotAt?: string }) {
  const usage = useProvenanceUsage();
  const path = usePathname();
  const screen = screenOf(path);
  const rows = useMemo(() => callRows(usage), [usage]);
  const version = useMemo(() => usage.map((u) => `${u.usedBy}@${u.provenance.fetchedAt}`).sort().join('|'), [usage]);
  const [open, setOpen] = useState(false);
  const log = useCallLog(screen, version, open);
  const totals = logTotals(log.status === 'ok' ? log.calls : null);
  if (!usage.length) return snapshotAt ? <time dateTime={snapshotAt}>{formatSnapshot(snapshotAt)}</time> : null;
  const n = totals ? totals.calls : rows.length;
  return (
    <>
      <button
        type="button"
        className="sb-btn"
        aria-expanded={open}
        aria-controls="api-calls"
        onClick={() => setOpen((o) => !o)}
        title={snapshotAt ? 'View source calls for this snapshot' : totals ? `${totals.calls} upstream requests logged by the API for this screen${totals.failed ? `, ${totals.failed} failed` : ''}` : `${rows.length} feeds behind this screen`}
      >
        {snapshotAt ? (
          <time dateTime={snapshotAt}>{formatSnapshot(snapshotAt)}</time>
        ) : (
          <>
            {n} API {n === 1 ? 'call' : 'calls'}
            {totals && totals.replayed > 0 && totals.replayed === totals.calls && <span> · from the recorded snapshot</span>}
            {totals && totals.failed > 0 && <span className="sb-failed"> · {totals.failed} failed</span>}
          </>
        )}
      </button>
      {open && <ApiCallsPanel onClose={() => setOpen(false)} log={log} />}
    </>
  );
}

/** The same list inline, for a page's own "API calls" tab. */
export function ApiCallsInline() {
  const usage = useProvenanceUsage();
  const screen = screenOf(usePathname());
  const version = useMemo(() => usage.map((u) => `${u.usedBy}@${u.provenance.fetchedAt}`).sort().join('|'), [usage]);
  const log = useCallLog(screen, version, true);
  return <ApiCallsPanel log={log} inline />;
}

function ApiCallsPanel({ onClose, log, inline = false }: { onClose?: () => void; log: Log; inline?: boolean }) {
  const usage = useProvenanceUsage();
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    if (inline || !onClose) return;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      // Focus goes back to the control that opened the panel.
      if (opener?.isConnected) opener.focus();
    };
  }, [onClose, inline]);

  const calls = log.status === 'ok' ? log.calls : null;
  const rows = useMemo(() => callRows(usage, calls), [usage, calls]);
  const off = useMemo(() => offScreenCalls(calls, rows), [calls, rows]);
  const totals = logTotals(calls);
  const bySource = callsBySource(rows);
  const derived = derivedCount(usage);

  return (
    <section id={inline ? undefined : 'api-calls'} className={inline ? 'calls calls-inline' : 'calls'} aria-label="API calls behind this screen" tabIndex={-1} ref={ref}>
      <div className="calls-head">
        <h2>API calls behind this screen</h2>
        <span className="muted">
          {rows.length} {rows.length === 1 ? 'feed' : 'feeds'}
          {bySource.map((s) => ` · ${sourceName({ source: s.source }).replace('Data by ', '')} ${s.n}`).join('')}
          {totals && ` · ${totals.calls} upstream ${totals.calls === 1 ? 'request' : 'requests'} logged${totals.failed ? `, ${totals.failed} failed` : ''}`}
        </span>
        {!inline && onClose && (
          <button type="button" className="btn-x calls-close" onClick={onClose} aria-label="Close API calls">
            ×
          </button>
        )}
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
              {r.live && (
                <span className="tag-live" title="Read live from the source now, not replayed from the recorded snapshot">
                  live
                </span>
              )}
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
              {r.failed > 0 && <span className="calls-failed"> · {r.failed} failed</span>}
            </span>
          </div>
        ))}
        {rows.length === 0 && <div className="muted pad">Nothing on screen came from an upstream API call.</div>}
      </div>
      <div className="calls-foot small dim">
        {derived > 0 && <span>{derived} computed by Lattice from these calls (rolling betas, tests, lenses). </span>}
        {calls && <span>The Calls column counts requests the API sent upstream for this screen since it started; answers from its cache are not counted. </span>}
        {off.length > 0 && (
          <span>
            Other requests logged for this screen, behind nothing listed above:{' '}
            {off
              .slice(0, 3)
              .map((c) => `${feedLabel({ source: c.source as never, endpoint: c.endpoint })} ${c.count}${c.failed ? ` (${c.failed} failed${c.lastFailure ? `, last ${reasonLabel(c.lastFailure)}` : ''})` : ''}`)
              .join('; ')}
            {off.length > 3 ? `; ${off.length - 3} more` : ''}.{' '}
          </span>
        )}
        {log.status === 'missing' && <span>Call counts appear once the API keeps a call log; until then the list comes from the sources on screen.</span>}
        {log.status === 'error' && <span className="error" title={log.error}>Could not read the call log: {plainError(log.error)}</span>}
        {log.status === 'loading' && <span>Reading the call log…</span>}
      </div>
    </section>
  );
}
