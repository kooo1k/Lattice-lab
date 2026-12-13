'use client';

// Regime map, question two: "Which relationships change with the regime?" For a few default pairs and any pair the
// user adds, the API's regime_conditional study: the β in calm and in stressed states side by side with their 95%
// intervals, and its equal-slopes test with p and q. A pair "changes with regime" only when that q is below 0.05.
import type { Instrument, StudyResult } from '@contracts';
import { useEffect, useMemo, useState } from 'react';
import { api, describeError } from '@/lib/api';
import { fmtNum, fmtP } from '@/lib/format';
import { ALPHA, rangeEnding } from '@/lib/regimeMap';

export interface Pair {
  y: string;
  x: string;
}
type Load = { status: 'loading' } | { status: 'error'; error: string } | { status: 'ok'; result: StudyResult };

/** Default pairs: crypto against real yields, and one crypto against another. */
export const DEFAULT_PAIRS: Pair[] = [
  { y: 'btc', x: 'us10y_real' },
  { y: 'sol', x: 'btc' },
];

const cache = new Map<string, Promise<StudyResult>>();
function runPair(p: Pair, asOf: number): Promise<StudyResult> {
  const key = `${p.y}|${p.x}|${asOf}`;
  let hit = cache.get(key);
  if (!hit) {
    hit = api.runStudy({ studyId: 'regime_conditional', params: { x: p.x, y: p.y }, range: rangeEnding(asOf, 365), workspaceId: 'regime-map', record: false });
    cache.set(key, hit);
    hit.catch(() => cache.delete(key));
  }
  return hit;
}

interface Read {
  calm: StudyResult['stats'][number] | null;
  stressed: StudyResult['stats'][number] | null;
  test: StudyResult['stats'][number] | null;
  q: number | null;
  refusal: string | null;
}

function readResult(r: StudyResult): Read {
  const s = (name: string) => r.stats.find((x) => x.name === name) ?? null;
  const test = r.stats.find((x) => /wald|equal/i.test(x.name)) ?? null;
  const wq = r.params?.workspaceQ;
  const refusal = (r as { refusal?: { reason?: string } | null }).refusal?.reason ?? null;
  return { calm: s('beta_calm'), stressed: s('beta_stressed'), test, q: typeof wq === 'number' ? wq : (test?.q ?? null), refusal };
}

export function RegimeRelations({ asOf, instruments }: { asOf: number | null; instruments: Instrument[] }) {
  const [pairs, setPairs] = useState<Pair[]>(DEFAULT_PAIRS);
  const [loads, setLoads] = useState<Record<string, Load>>({});
  const [pick, setPick] = useState<Pair>({ y: '', x: '' });
  const name = (id: string) => instruments.find((i) => i.id === id)?.symbol ?? id;
  const keyOf = (p: Pair) => `${p.y}|${p.x}`;

  useEffect(() => {
    if (asOf == null) return;
    let live = true;
    for (const p of pairs) {
      const k = keyOf(p);
      setLoads((l) => (l[k] ? l : { ...l, [k]: { status: 'loading' } }));
      runPair(p, asOf)
        .then((result) => live && setLoads((l) => ({ ...l, [k]: { status: 'ok', result } })))
        .catch((e: unknown) => live && setLoads((l) => ({ ...l, [k]: { status: 'error', error: describeError(e) } })));
    }
    return () => {
      live = false;
    };
  }, [asOf, pairs]);

  const reads = useMemo(() => pairs.map((p) => ({ p, load: loads[keyOf(p)], read: loads[keyOf(p)]?.status === 'ok' ? readResult((loads[keyOf(p)] as { result: StudyResult }).result) : null })), [pairs, loads]);
  // One axis for every row, fitted to the intervals drawn, with zero in view.
  const dom = useMemo(() => {
    const vs = reads.flatMap(({ read }) => [read?.calm, read?.stressed].flatMap((s) => (s ? [s.value, ...(s.ci ?? [])] : [])));
    const lo = Math.min(0, ...vs);
    const hi = Math.max(0, ...vs);
    const pad = (hi - lo || 1) * 0.06;
    return [lo - pad, hi + pad] as const;
  }, [reads]);
  const method = reads.map((r) => (r.load?.status === 'ok' ? r.load.result.params?.methodName : null)).find((m) => typeof m === 'string') as string | undefined;
  const testable = instruments.filter((i) => ['crypto', 'solana_token', 'tokenized_stock', 'tokenized_commodity', 'rate', 'fx', 'liquidity'].includes(i.assetClass));
  const canAdd = pick.y && pick.x && pick.y !== pick.x && !pairs.some((p) => p.y === pick.y && p.x === pick.x);

  return (
    <section className="card rm-card" aria-labelledby="rm-rel">
      <div className="rm-card-head">
        <h2 id="rm-rel">Which relationships change with the regime?</h2>
        <span className="dim small">β of each outcome to its driver in calm and in stressed states, 95% intervals</span>
      </div>
      <table className="rm-rel">
        <thead>
          <tr>
            <th>Outcome ~ driver</th>
            <th className="n">Calm β</th>
            <th className="n">Stressed β</th>
            <th className="rm-rel-plot-h">
              <span className="rm-key calm" /> calm <span className="rm-key stressed" /> stressed
            </th>
            <th className="n">Difference test</th>
            <th>Reading</th>
          </tr>
        </thead>
        <tbody>
          {reads.map(({ p, load, read }) => {
            const changes = read?.q != null && read.q < ALPHA;
            return (
              <tr key={keyOf(p)}>
                <th scope="row">
                  {name(p.y)} ~ {name(p.x)}
                  {!DEFAULT_PAIRS.some((d) => keyOf(d) === keyOf(p)) && (
                    <button type="button" className="wb-link rm-remove" aria-label={`Remove ${name(p.y)} ~ ${name(p.x)}`} onClick={() => setPairs((ps) => ps.filter((x) => keyOf(x) !== keyOf(p)))}>
                      ×
                    </button>
                  )}
                </th>
                {(!load || load.status === 'loading') && (
                  <td colSpan={5} className="dim">
                    Fitting by regime…
                  </td>
                )}
                {load?.status === 'error' && (
                  <td colSpan={5} className="dim">
                    Not run: {load.error}
                  </td>
                )}
                {read?.refusal && (
                  <td colSpan={5} className="dim">
                    Not run: {read.refusal}
                  </td>
                )}
                {read && !read.refusal && (
                  <>
                    <td className="n">{beta(read.calm)}</td>
                    <td className="n">{beta(read.stressed)}</td>
                    <td className="rm-rel-plot">
                      <MiniIntervals calm={read.calm} stressed={read.stressed} dom={dom} />
                    </td>
                    <td className="n">
                      {read.test?.p != null ? `p ${fmtP(read.test.p)}` : '—'}
                      {read.q != null ? ` · q ${fmtP(read.q)}` : ''}
                    </td>
                    <td>
                      <span className={`pill pill-sm ${changes ? 'pill-warn' : 'pill-ns'}`}>{changes ? 'changes with regime' : 'no evidence it changes'}</span>
                    </td>
                  </>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
      <form
        className="rm-add"
        onSubmit={(e) => {
          e.preventDefault();
          if (canAdd) setPairs((ps) => [...ps, pick]);
        }}
      >
        <label>
          <span>Outcome</span>
          <select name="pairY" value={pick.y} onChange={(e) => setPick((p) => ({ ...p, y: e.target.value }))}>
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
          <select name="pairX" value={pick.x} onChange={(e) => setPick((p) => ({ ...p, x: e.target.value }))}>
            <option value="">Pick a series</option>
            {testable.map((i) => (
              <option key={i.id} value={i.id}>
                {i.symbol} · {i.name}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" className="wb-ctl" disabled={!canAdd}>
          Add pair
        </button>
      </form>
      {method && <p className="dim small rt-method">{method}. States are estimated from each outcome&rsquo;s own volatility; the test asks whether the slopes are equal across states.</p>}
    </section>
  );
}

const sgn = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${fmtNum(Math.abs(v), 2)}`;
function beta(s: Read['calm']) {
  if (!s) return '—';
  return (
    <>
      {sgn(s.value)} {s.ci && <span className="dim">[{sgn(s.ci[0])}, {sgn(s.ci[1])}]</span>}
    </>
  );
}

function MiniIntervals({ calm, stressed, dom }: { calm: Read['calm']; stressed: Read['calm']; dom: readonly [number, number] }) {
  const W = 220;
  const H = 30;
  const sx = (v: number) => 4 + ((v - dom[0]) / (dom[1] - dom[0])) * (W - 8);
  const row = (s: Read['calm'], y: number, cls: string) =>
    s && (
      <g className={cls}>
        {s.ci && <line x1={sx(s.ci[0])} x2={sx(s.ci[1])} y1={y} y2={y} className="rm-ci" />}
        <circle cx={sx(s.value)} cy={y} r={3.5} />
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
