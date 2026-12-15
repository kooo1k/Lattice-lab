'use client';

// Regime map, question two: "Which relationships change with the regime?" For a few default pairs and any pair the
// user adds, one run of the API's regime_comparison study over every pair: each pair's β in calm and in stressed
// states with 95% intervals and day counts, and the stressed-minus-calm difference with its p and its q, corrected
// (Benjamini–Hochberg) across the pairs in the request. A pair "changes with regime" only when that q is below 0.05.
import type { Instrument, StudyResult } from '@contracts';
import { useEffect, useMemo, useState } from 'react';
import { api, describeError } from '@/lib/api';
import { cachePerEngine, NEEDS_ENGINE } from '@/lib/engineMode';
import { useEngineOffline } from './EngineBoundary';
import { plainError } from '@/lib/provenance';
import { fmtNum, fmtP } from '@/lib/format';
import { ALPHA, rangeEnding } from '@/lib/regimeMap';

import { Term } from './Term';
export interface Pair {
  y: string;
  x: string;
}

/** Default pairs: crypto against real yields, and one crypto against another. */
export const DEFAULT_PAIRS: Pair[] = [
  { y: 'btc', x: 'us10y_real' },
  { y: 'sol', x: 'btc' },
];
/** Two years, so each state holds the ten days the API needs for an estimate. */
const DAYS = 730;

interface StateEstimate {
  regime: string;
  estimate: number | null;
  n: number;
  ciLow: number | null;
  ciHigh: number | null;
}
interface Contrast {
  estimate: number;
  ciLow: number | null;
  ciHigh: number | null;
  p: number | null;
  q: number | null;
}
interface PairResult {
  x: string;
  y: string;
  states: StateEstimate[];
  stressedMinusCalm: Contrast | null;
}
interface Comparison {
  metric: string;
  regimeSource: string;
  pairs: PairResult[];
  testCount: number;
}
type Load = { status: 'loading' } | { status: 'error'; error: string } | { status: 'ok'; result: StudyResult; data: Comparison | null };

const cacheFor = cachePerEngine(() => new Map<string, Promise<StudyResult>>());
function runPairs(pairs: Pair[], asOf: number): Promise<StudyResult> {
  const cache = cacheFor();
  const key = `${JSON.stringify(pairs)}|${asOf}`;
  let hit = cache.get(key);
  if (!hit) {
    hit = api.runStudy({ studyId: 'regime_comparison', params: { pairs, metric: 'beta' }, range: rangeEnding(asOf, DAYS), workspaceId: 'regime-map', record: false });
    cache.set(key, hit);
    hit.catch(() => cache.delete(key));
  }
  return hit;
}

function comparisonOf(r: StudyResult): Comparison | null {
  const d = (r.payload as { data?: unknown }).data;
  return d && typeof d === 'object' && Array.isArray((d as Comparison).pairs) ? (d as Comparison) : null;
}

export function RegimeRelations({ asOf, instruments }: { asOf: number | null; instruments: Instrument[] }) {
  const offline = useEngineOffline();
  const [pairs, setPairs] = useState<Pair[]>(DEFAULT_PAIRS);
  const [load, setLoad] = useState<Load>({ status: 'loading' });
  const [pick, setPick] = useState<Pair>({ y: '', x: '' });
  // The ticker, or the instrument's name where the ticker is an internal code ("US10Y_real").
  const name = (id: string) => {
    const i = instruments.find((x) => x.id === id);
    return i ? (i.symbol.includes('_') ? i.name : i.symbol) : id;
  };
  const keyOf = (p: Pair) => `${p.y}|${p.x}`;

  useEffect(() => {
    if (asOf == null) return;
    let live = true;
    setLoad({ status: 'loading' });
    runPairs(pairs, asOf)
      .then((result) => live && setLoad({ status: 'ok', result, data: comparisonOf(result) }))
      .catch((e: unknown) => live && setLoad({ status: 'error', error: describeError(e) }));
    return () => {
      live = false;
    };
  }, [asOf, pairs]);

  const result = load.status === 'ok' ? load.result : null;
  const data = load.status === 'ok' ? load.data : null;
  const refusal = (result as { refusal?: { reason?: string } | null } | null)?.refusal?.reason ?? null;
  const rows = useMemo(
    () =>
      pairs.map((p) => {
        const r = data?.pairs.find((x) => x.x === p.x && x.y === p.y) ?? null;
        const st = (k: string) => r?.states.find((s) => s.regime === k) ?? null;
        return { p, r, calm: st('calm'), stressed: st('stressed') };
      }),
    [pairs, data],
  );
  // One axis for every row, fitted to the intervals drawn, with zero in view.
  const dom = useMemo(() => {
    const vs = rows.flatMap(({ calm, stressed }) => [calm, stressed].flatMap((s) => (s && s.estimate != null ? [s.estimate, s.ciLow ?? s.estimate, s.ciHigh ?? s.estimate] : [])));
    const lo = Math.min(0, ...vs);
    const hi = Math.max(0, ...vs);
    const pad = (hi - lo || 1) * 0.06;
    return [lo - pad, hi + pad] as const;
  }, [rows]);
  const method = typeof result?.params?.methodName === 'string' ? result.params.methodName : null;
  const stateNote = result?.method.assumptions.find((a) => /state/i.test(a.name))?.detail ?? null;
  const testable = instruments.filter((i) => ['crypto', 'solana_token', 'tokenized_stock', 'tokenized_commodity', 'rate', 'fx', 'liquidity'].includes(i.assetClass));
  const canAdd = pick.y && pick.x && pick.y !== pick.x && !pairs.some((p) => p.y === pick.y && p.x === pick.x);

  return (
    <section className="card rm-card" aria-labelledby="rm-rel">
      <div className="rm-card-head">
        <h2 id="rm-rel">Which relationships change with the regime?</h2>
        <span className="dim small">
          β of each outcome to its driver in calm and in stressed states, 95% intervals
          {data ? ` · states from ${name(data.regimeSource)}'s volatility` : ''}
          {result ? ` · ${result.range.from.slice(0, 10)} to ${result.range.to.slice(0, 10)}` : ''}
        </span>
      </div>
      {load.status === 'error' && <p className="dim">Not run: <span title={load.error}>{plainError(load.error)}</span></p>}
      {refusal && <p className="dim">Not run: {refusal}</p>}
      <div className="rm-rel-wrap">
      <table className="rm-rel">
        <thead>
          <tr>
            <th>Outcome ~ driver</th>
            <th className="n">
              Calm <Term k="beta">β</Term>
            </th>
            <th className="n">Stressed β</th>
            <th className="rm-rel-plot-h">
              <span className="rm-key calm" /> calm <span className="rm-key stressed" /> stressed
            </th>
            <th className="n">Stressed − calm</th>
            <th>Reading</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ p, r, calm, stressed }) => {
            const c = r?.stressedMinusCalm ?? null;
            const changes = c?.q != null && c.q < ALPHA;
            return (
              <tr key={keyOf(p)}>
                <th scope="row">
                  {instruments.length ? (
                    `${name(p.y)} ~ ${name(p.x)}`
                  ) : (
                    <span className="ph rm-ph-name"><span className="sr-only">Loading the series names</span></span>
                  )}
                  {!DEFAULT_PAIRS.some((d) => keyOf(d) === keyOf(p)) && (
                    <button type="button" className="wb-link rm-remove" aria-label={`Remove ${name(p.y)} ~ ${name(p.x)}`} onClick={() => setPairs((ps) => ps.filter((x) => keyOf(x) !== keyOf(p)))} disabled={offline} title={offline ? NEEDS_ENGINE : undefined}>
                      ×
                    </button>
                  )}
                </th>
                {load.status === 'loading' &&
                  [0, 1, 2, 3, 4].map((k) => (
                    <td key={k} className={k === 2 ? '' : 'n'} aria-hidden={k > 0 || undefined}>
                      {k === 0 && <span className="sr-only">Fitting by regime</span>}
                      <span className="ph rm-ph-cell" />
                    </td>
                  ))}
                {load.status === 'ok' && !r && !refusal && (
                  <td colSpan={5} className="dim">
                    The API returned no estimate for this pair.
                  </td>
                )}
                {r && (
                  <>
                    <td className="n">{beta(calm)}</td>
                    <td className="n">{beta(stressed)}</td>
                    <td className="rm-rel-plot">
                      <MiniIntervals calm={calm} stressed={stressed} dom={dom} />
                    </td>
                    <td className="n">
                      {c ? (
                        <>
                          {sgn(c.estimate)}
                          <span className="dim small">
                            {c.p != null ? ` · p ${fmtP(c.p)}` : ''}
                            {c.q != null ? ` · q ${fmtP(c.q)}` : ''}
                          </span>
                        </>
                      ) : (
                        '—'
                      )}
                    </td>
                    <td>
                      {c ? (
                        <span className={`pill pill-sm ${changes ? 'pill-warn' : 'pill-ns'}`}>{changes ? 'changes with regime' : 'no evidence it changes'}</span>
                      ) : (
                        <span className="dim small">too few days in a state to compare</span>
                      )}
                    </td>
                  </>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      </div>
      <form
        className="rm-add"
        onSubmit={(e) => {
          e.preventDefault();
          if (canAdd) setPairs((ps) => [...ps, pick]);
        }}
      >
        <label>
          <span>Outcome</span>
          <select name="pairY" value={pick.y} onChange={(e) => setPick((p) => ({ ...p, y: e.target.value }))} disabled={offline} title={offline ? NEEDS_ENGINE : undefined}>
            <option value="">Pick a series</option>
            {testable.map((i) => (
              <option key={i.id} value={i.id}>
                {i.symbol} · {i.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span>Driver</span>
          <select name="pairX" value={pick.x} onChange={(e) => setPick((p) => ({ ...p, x: e.target.value }))} disabled={offline} title={offline ? NEEDS_ENGINE : undefined}>
            <option value="">Pick a series</option>
            {testable.map((i) => (
              <option key={i.id} value={i.id}>
                {i.symbol} · {i.name}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="wb-ctl" disabled={offline || !canAdd} title={offline ? NEEDS_ENGINE : undefined}>
          Add pair
        </button>
      </form>
      {method && (
        <p className="dim small rt-method">
          {method}
          {data ? ` across ${data.testCount} ${data.testCount === 1 ? 'comparison' : 'comparisons'}` : ''}.{stateNote ? ` ${stateNote}` : ''}
        </p>
      )}
    </section>
  );
}

const sgn = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmtNum(Math.abs(v), 2)}`;
function beta(s: StateEstimate | null) {
  if (!s || s.estimate == null) return <span className="dim">{s ? `— (${s.n} days)` : '—'}</span>;
  return (
    <>
      {sgn(s.estimate)} {s.ciLow != null && s.ciHigh != null && <span className="dim">[{sgn(s.ciLow)}, {sgn(s.ciHigh)}]</span>}
      <div className="dim small">{s.n} days</div>
    </>
  );
}

function MiniIntervals({ calm, stressed, dom }: { calm: StateEstimate | null; stressed: StateEstimate | null; dom: readonly [number, number] }) {
  const W = 220;
  const H = 30;
  const sx = (v: number) => 4 + ((v - dom[0]) / (dom[1] - dom[0])) * (W - 8);
  const row = (s: StateEstimate | null, y: number, cls: string) =>
    s &&
    s.estimate != null && (
      <g className={cls}>
        {s.ciLow != null && s.ciHigh != null && <line x1={sx(s.ciLow)} x2={sx(s.ciHigh)} y1={y} y2={y} className="rm-ci" />}
        <circle cx={sx(s.estimate)} cy={y} r={3.5} />
      </g>
    );
  return (
    <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} aria-hidden="true">
      <line x1={sx(0)} x2={sx(0)} y1={2} y2={H - 2} className="rm-zero" />
      {row(calm, 10, 'rm-calm')}
      {row(stressed, 21, 'rm-stressed')}
    </svg>
  );
}
