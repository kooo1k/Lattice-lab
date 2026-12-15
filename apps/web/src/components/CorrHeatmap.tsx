'use client';

// VW-04: the correlation matrix of a set of series, from the API's corr_heatmap study. A diverging scale centred on
// zero (blue positive, orange negative, neutral grey at zero). Cells that survive the Benjamini–Hochberg correction
// across the matrix are filled with their value; the rest are faded with the value muted. The window is chosen from
// the correlation surface's own windows. Hover or focus a cell for both series, the correlation with its 95%
// interval, p and q.
import { plainError } from '@/lib/provenance';
import type { StudyDef, StudyResult } from '@contracts';
import { useEffect, useMemo, useState } from 'react';
import { api, describeError } from '@/lib/api';
import { cachePerEngine, NEEDS_ENGINE } from '@/lib/engineMode';
import { useEngineOffline } from './EngineBoundary';
import { corrWindows, readCorrMatrix, type CorrCell } from '@/lib/corrMatrix';
import { fmtP } from '@/lib/format';
import { Term } from './Term';

type Load = { status: 'idle' } | { status: 'loading' } | { status: 'error'; error: string } | { status: 'ok'; result: StudyResult };

const cacheFor = cachePerEngine(() => ({ defs: null as Promise<StudyDef[]> | null, runs: new Map<string, Promise<StudyResult>>() }));

function run(ids: string[], window: number, range: { from: string; to: string }, workspaceId: string): Promise<StudyResult> {
  const cache = cacheFor().runs;
  const key = JSON.stringify([ids, window, range, workspaceId]);
  let hit = cache.get(key);
  if (!hit) {
    hit = api.runStudy({ studyId: 'corr_heatmap', params: { series: ids.join(','), window }, range, workspaceId, record: false });
    cache.set(key, hit);
    hit.catch(() => cache.delete(key));
  }
  return hit;
}

const signed = (v: number, d = 2) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`;

/** The cell's fill: the diverging colour at the cell's strength; faded when the pair does not survive correction. */
function fill(c: CorrCell): string | undefined {
  if (c.rho == null || c.i === c.j) return undefined;
  const pct = Math.round(Math.min(1, Math.abs(c.rho)) * (c.significant ? 100 : 30));
  return `color-mix(in oklab, var(${c.rho >= 0 ? '--div-pos' : '--div-neg'}) ${pct}%, var(--div-mid))`;
}

export function CorrHeatmap({
  ids,
  nameOf,
  range,
  title,
  workspaceId,
}: {
  ids: string[];
  nameOf: (id: string) => string;
  range: { from: string; to: string } | null;
  title: string;
  workspaceId: string;
}) {
  const offline = useEngineOffline();
  const [windows, setWindows] = useState<number[]>([]);
  const [win, setWin] = useState<number | null>(null);
  const [load, setLoad] = useState<Load>({ status: 'idle' });
  const [tip, setTip] = useState<{ c: CorrCell; x: number; y: number } | null>(null);

  useEffect(() => {
    let live = true;
    const cache = cacheFor();
    (cache.defs ??= api.studies())
      .then((defs) => {
        if (!live) return;
        const ws = corrWindows(defs);
        setWindows(ws);
        setWin((w) => w ?? ws[0] ?? null);
      })
      .catch(() => (cache.defs = null));
    return () => {
      live = false;
    };
  }, []);

  const key = ids.join(',');
  useEffect(() => {
    if (!range || win == null || ids.length < 2) return;
    let live = true;
    setLoad({ status: 'loading' });
    run(ids, win, range, workspaceId)
      .then((result) => live && setLoad({ status: 'ok', result }))
      .catch((e: unknown) => live && setLoad({ status: 'error', error: describeError(e) }));
    return () => {
      live = false;
    };
  }, [key, win, range?.from, range?.to]); // eslint-disable-line react-hooks/exhaustive-deps

  const m = useMemo(() => (load.status === 'ok' ? readCorrMatrix(load.result) : null), [load]);
  const method = load.status === 'ok' && typeof load.result.params?.methodName === 'string' ? load.result.params.methodName : null;
  // The pairs the correction covers: the API's own per-pair statistics.
  const tests = load.status === 'ok' ? load.result.stats.filter((s) => / rho$/.test(s.name)).length : 0;
  const show = (c: CorrCell, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    setTip({ c, x: Math.min(r.left, window.innerWidth - 300), y: r.bottom + 6 });
  };

  return (
    <div className="hm" data-term-scope>
      <div className="hm-head">
        <h3>{title}</h3>
        {windows.length > 0 && (
          <div className="seg-group" role="group" aria-label="Correlation window">
            {windows.map((w) => (
              <button key={w} type="button" aria-pressed={win === w} onClick={() => setWin(w)} disabled={offline && win !== w} title={offline && win !== w ? NEEDS_ENGINE : `${w} trading days`}>
                {w}D
              </button>
            ))}
          </div>
        )}
      </div>
      {ids.length < 2 && <p className="dim small">Pick at least two series for a correlation matrix.</p>}
      {load.status === 'loading' && <p className="dim small">Computing the correlation matrix…</p>}
      {load.status === 'error' && <p className="dim small">The correlation matrix did not load: <span title={load.error}>{plainError(load.error)}</span></p>}
      {m && (
        <>
          <div className="hm-scroll">
            <table className="hm-grid" style={{ ['--hm-n' as string]: m.ids.length }}>
              <thead>
                <tr>
                  <th aria-hidden="true" />
                  {m.ids.map((id) => (
                    <th key={id} scope="col" className="hm-col">
                      <span>{nameOf(id)}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {m.cells.map((row, i) => (
                  <tr key={m.ids[i]}>
                    <th scope="row" className="hm-row">
                      {nameOf(m.ids[i])}
                    </th>
                    {row.map((c) =>
                      c.i === c.j ? (
                        <td key={c.j} className="hm-cell hm-diag" aria-label={`${nameOf(m.ids[i])} with itself`} />
                      ) : (
                        <td
                          key={c.j}
                          className={`hm-cell${c.significant ? ' sig' : ' faded'}${c.rho != null && Math.abs(c.rho) >= 0.6 && c.significant ? ' strong' : ''}`}
                          style={{ background: fill(c) }}
                          tabIndex={0}
                          aria-label={`${nameOf(m.ids[c.i])} and ${nameOf(m.ids[c.j])}: correlation ${c.rho != null ? signed(c.rho) : 'not available'}${c.q != null ? `, q ${fmtP(c.q)}` : ''}`}
                          onMouseEnter={(e) => show(c, e.currentTarget)}
                          onMouseLeave={() => setTip(null)}
                          onFocus={(e) => show(c, e.currentTarget)}
                          onBlur={() => setTip(null)}
                        >
                          {c.rho != null ? signed(c.rho) : '—'}
                        </td>
                      ),
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="hm-legend" aria-label="Legend">
            <span className="hm-scale">
              <span>−1</span>
              <i aria-hidden="true" />
              <span>0</span>
              <i aria-hidden="true" className="pos" />
              <span>+1</span>
            </span>
            <span>
              <i className="hm-sw sig" aria-hidden="true" /> filled: survives correction (<Term k="q">q</Term> &lt; 0.05 across {tests} pairs)
            </span>
            <span>
              <i className="hm-sw faded" aria-hidden="true" /> faded: does not
            </span>
          </div>
          {method && (
            <p className="dim small hm-method">
              {method}
              {m.window != null ? ` · ${m.window}-day window` : ''}
              {load.status === 'ok' ? ` · ${load.result.range.from.slice(0, 10)} to ${load.result.range.to.slice(0, 10)}` : ''}
            </p>
          )}
        </>
      )}
      {tip && m && (
        <div role="tooltip" className="term-tip hm-tip" style={{ left: tip.x, top: tip.y }}>
          <b>
            {nameOf(m.ids[tip.c.i])} and {nameOf(m.ids[tip.c.j])}
          </b>
          <span>
            Correlation {tip.c.rho != null ? signed(tip.c.rho) : '—'}
            {tip.c.ci ? ` [${signed(tip.c.ci[0])}, ${signed(tip.c.ci[1])}]` : ''}
          </span>
          <span className="term-why">
            p {tip.c.p != null ? fmtP(tip.c.p) : '—'} · q {tip.c.q != null ? fmtP(tip.c.q) : '—'} · {tip.c.significant ? 'survives correction' : 'does not survive correction'}
          </span>
        </div>
      )}
    </div>
  );
}
