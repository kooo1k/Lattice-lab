'use client';

// Regime map, built around two questions: what state the market is in (Bitcoin's price over its volatility-regime
// timeline, the state now, each state's volatility) and which relationships change with the regime (calm vs stressed
// β per pair with the API's difference test). Below, the cross-asset snapshot: each asset's correlation to BTC and β
// to a driver as two interval plots, the asset table and a panel for the selected asset; a direction is named only
// when the β survives the correction. Every figure is the API's.
import type { AssetClass, Provenance, StudyResult } from '@contracts';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, describeError } from '@/lib/api';
import { NEEDS_ENGINE } from '@/lib/engineMode';
import { useEngineOffline } from './EngineBoundary';
import {
  ALPHA,
  byEvidence,
  CLASS_COLOR,
  CLASS_FILTERS,
  CLASS_WORDS,
  linkLabel,
  PAST_OFFSET,
  REGIME_MAP_WINDOWS,
  regimeMapCsv,
  correctionSummary,
  DRIVERS,
  cellKey,
  rangeEnding,
  significanceNote,
  significant,
  type RegimeMapPoint,
  type Edge,
} from '@/lib/regimeMap';
import { fmtNum, fmtP } from '@/lib/format';
import { daysBefore, labHref } from '@/lib/labSpec';
import { provenanceTitle } from '@/lib/freshness';
import { feedLabel, plainError } from '@/lib/provenance';
import { tickerQuote } from '@/lib/ticker';
import { formatDay } from '@/lib/time';
import { AppShell } from './AppShell';
import { AppPageHeader } from './AppPageHeader';
import { useReportProvenance } from './ProvenanceProvider';
import { MarketState } from './MarketState';
import { RegimeRelations } from './RegimeRelations';
import { State } from './State';
import { useRegimeMap } from './useRegimeMap';

import { CorrHeatmap } from './CorrHeatmap';
const signed = (v: number, d = 2) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`;
const ci = (e: Edge | null) => (e && e.lo != null && e.hi != null ? `[${signed(e.lo)}, ${signed(e.hi)}]` : '');

function pointsAt(data: ReturnType<typeof useRegimeMap>, window: number, offset: number): RegimeMapPoint[] {
  return data.universe.map((inst) => {
    const cell = data.table.get(cellKey(inst.id, window, offset));
    const corr: Edge | null = cell?.corr ?? (inst.id === 'btc' && data.run.status === 'ok' ? { value: 1, lo: 1, hi: 1, p: null, q: null } : null);
    return { id: inst.id, symbol: inst.symbol, name: inst.name, assetClass: inst.assetClass, corr, beta: cell?.beta ?? null, volPct: cell?.volPct ?? null };
  });
}

export function RegimeMap() {
  const offline = useEngineOffline();
  const [driverId, setDriverId] = useState<string>(DRIVERS[0].id);
  const [window, setWindow] = useState<number>(60);
  const [cls, setCls] = useState<AssetClass | 'all'>('all');
  const [selected, setSelected] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const data = useRegimeMap(driverId);
  const driver = DRIVERS.find((d) => d.id === driverId) ?? DRIVERS[0];

  const now = useMemo(() => pointsAt(data, window, 0), [data, window]);
  const past = useMemo(() => pointsAt(data, window, PAST_OFFSET), [data, window]);
  const visible = useMemo(() => now.filter((p) => cls === 'all' || p.assetClass === cls), [now, cls]);
  const correction = useMemo(() => correctionSummary(now), [now]);
  const ranked = useMemo(() => [...visible].sort(byEvidence), [visible]);
  const sel = now.find((p) => p.id === selected) ?? ranked.find((p) => p.beta && p.corr) ?? null;
  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const p of now) m.set(p.assetClass, (m.get(p.assetClass) ?? 0) + 1);
    return m;
  }, [now]);

  // Provenance: the regime map study (every series it used) and the price series on the page.
  const result = data.run.status === 'ok' ? data.run.result : null;
  const groups = useMemo(() => {
    const g: { usedBy: string; provenance: Provenance[] }[] = [];
    if (result) g.push({ usedBy: 'Regime map', provenance: [...result.provenance] });
    const prices = [...data.prices.values()].map((s) => s.provenance);
    if (prices.length) g.push({ usedBy: 'Regime map · latest prices', provenance: prices });
    return g;
  }, [result, data.prices]);
  useReportProvenance('regime-map', groups);
  const provOf = () => result?.provenance ?? [];

  const loading = data.run.status === 'loading';
  // Assets the study returned but could not place (no β or correlation at this window).
  const failures = result ? now.filter((p) => !p.beta || !p.corr) : [];

  const exportCsv = () => {
    const blob = new Blob([regimeMapCsv(ranked, driverId, window)], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `lattice-regime-map-${driverId}-${window}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  if (data.error)
    return (
      <AppShell>
        <State kind="error" title="The regime map could not load the asset list" error={data.error} />
      </AppShell>
    );

  return (
    <AppShell>
      <div className="rm">
        <AppPageHeader title="Regime map" metadata={data.asOf ? `Through ${formatDay(new Date(data.asOf - 86_400_000).toISOString())} · daily close UTC` : undefined} />
        <MarketState asOf={data.asOf} outcome="btc" outcomeName={data.instruments.find((i) => i.id === 'btc')?.name ?? 'btc'} />
        <RegimeRelations asOf={data.asOf} instruments={data.instruments} />

        <section className="rm-snap" aria-labelledby="rm-snap">
      <div className="cmp">
        <div className="cmp-main">
          <div className="cmp-intro">
            <div>
              <h2 id="rm-snap">Cross-asset snapshot</h2>
              <p>
                Each asset&rsquo;s correlation to BTC and its β to {driver.words}, with 95% intervals. Filled dots stay significant after correcting for
                testing every asset at once (q &lt; {ALPHA}); hollow dots do not.
              </p>
            </div>
            {loading && (
              <span className="cmp-asof cmp-progress" role="status">
                computing every asset…
              </span>
            )}
          </div>

          <div className="cmp-filters">
            <div className="seg-group" role="group" aria-label="Asset class">
              {CLASS_FILTERS.filter((f) => f.id === 'all' || counts.get(f.id)).map((f) => (
                <button key={f.id} type="button" aria-pressed={cls === f.id} onClick={() => setCls(f.id)}>
                  {f.label}
                  {f.id === 'all' && now.length ? ` ${now.length}` : ''}
                </button>
              ))}
            </div>
            <div className="seg-group" role="group" aria-label="Window">
              {REGIME_MAP_WINDOWS.map((w) => (
                <button key={w} type="button" aria-pressed={window === w} onClick={() => setWindow(w)} disabled={offline && window !== w} title={offline && window !== w ? NEEDS_ENGINE : `${w} trading days`}>
                  {w}D
                </button>
              ))}
            </div>
            <label className="cmp-select">
              <span>Y axis</span>
              <select name="driver" value={driverId} onChange={(e) => setDriverId(e.target.value)} disabled={offline} title={offline ? NEEDS_ENGINE : undefined}>
                {DRIVERS.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <div className="cmp-legend" aria-label="Legend" style={now.length ? undefined : { visibility: 'hidden' }}>
            {CLASS_FILTERS.filter((f) => f.id !== 'all' && counts.get(f.id)).map((f) => (
              <span key={f.id}>
                <i style={{ background: CLASS_COLOR[f.id as AssetClass] }} />
                {CLASS_WORDS[f.id as AssetClass]}
                {f.id === 'tokenized_commodity' ? '' : 's'}
              </span>
            ))}
            <span>
              <i className="hollow" />
              Not significant
            </span>
          </div>

          {!loading && correction.tested > 0 && (
            <p className="cmp-none" role="status" data-testid="significance-note">
              {significanceNote(correction, window)}
            </p>
          )}
          <IntervalPlots
            points={visible}
            selected={sel?.id ?? null}
            onSelect={setSelected}
            driverLabel={driver.label}
            window={window}
            loading={loading}
          />
          <section className="card hm-card" aria-label="Correlation matrix">
            {visible.length < 2 && (loading || !data.instruments.length) ? (
              <div className="rm-ph-hm" aria-busy="true">
                <span className="sr-only" role="status">
                  Waiting for the asset list
                </span>
                <div className="ph-lines" aria-hidden="true">
                  <span className="ph" />
                  <span className="ph" />
                  <span className="ph" />
                </div>
              </div>
            ) : (
            <CorrHeatmap
              title={`Correlations · ${CLASS_FILTERS.find((f) => f.id === cls)?.label ?? ''}`}
              ids={visible.map((p) => p.id)}
              nameOf={(id) => now.find((p) => p.id === id)?.symbol ?? id}
              range={data.asOf ? rangeEnding(data.asOf, 365) : null}
              workspaceId="regime-map"
            />
            )}
          </section>
          {failures.length > 0 && (
            <p className="cmp-note dim">
              {failures.length} {failures.length === 1 ? 'asset has' : 'assets have'} no {window}-day estimate yet: {failures.map((f) => f.symbol).join(', ')}.
            </p>
          )}

          <section className="cmp-table-wrap" aria-label="Assets, by strength of evidence">
            <div className="cmp-table-head">
              <h2>Assets, by strength of evidence</h2>
              {ranked.length > 9 && (
                <button type="button" className="wb-link" onClick={() => setShowAll((s) => !s)}>
                  {showAll ? 'Show fewer' : `Show all ${ranked.length}`}
                </button>
              )}
              <button type="button" className="wb-link" onClick={exportCsv}>
                Export CSV
              </button>
            </div>
            <table className="cmp-table">
              <thead>
                <tr>
                  <th scope="col">Asset</th>
                  <th scope="col" className="cmp-col-class">
                    Class
                  </th>
                  <th scope="col" className="n">
                    Last
                  </th>
                  <th scope="col" className="n">
                    1D
                  </th>
                  <th scope="col">Correlation to BTC</th>
                  <th scope="col" className="n">
                    {driver.label.replace('β to ', 'β to ')}
                  </th>
                  <th scope="col" className="n">
                    q
                  </th>
                  <th scope="col">Link to {driver.words}</th>
                  <th scope="col" className="n">
                    Verdict
                  </th>
                </tr>
              </thead>
              <tbody>
                {ranked.length === 0 &&
                  loading &&
                  [0, 1, 2, 3, 4, 5].map((k) => (
                    <tr key={`ph-${k}`} aria-hidden="true" className="rm-ph-row">
                      {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((c) => (
                        <td key={c} className={c === 1 ? 'cmp-col-class' : undefined}>
                          <span className="ph" />
                        </td>
                      ))}
                    </tr>
                  ))}
                {(showAll ? ranked : ranked.slice(0, 9)).map((p) => {
                  const s = data.prices.get(p.id);
                  const inst = data.universe.find((i) => i.id === p.id);
                  const quote = s && inst ? tickerQuote(inst, s) : null;
                  const title = provenanceTitle(provOf());
                  return (
                    <tr key={p.id} aria-selected={sel?.id === p.id} onClick={() => setSelected(p.id)} tabIndex={0} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setSelected(p.id))}>
                      <th scope="row">{p.symbol}</th>
                      <td className="dim2 cmp-col-class">{CLASS_WORDS[p.assetClass]}</td>
                      <td className="n" title={s ? provenanceTitle([s.provenance]) : undefined}>
                        {quote?.value ?? (data.prices.size ? '—' : <span className="ph rm-ph-num"><span className="sr-only">Loading</span></span>)}
                      </td>
                      <td className={`n ${quote?.change?.dir ?? ''}`}>{quote?.change?.text ?? (data.prices.size ? '—' : <span className="ph rm-ph-num"><span className="sr-only">Loading</span></span>)}</td>
                      <td title={title}>
                        {p.corr ? (
                          <span className="cmp-bar-cell">
                            <span className="cmp-bar">
                              <span style={{ width: `${Math.max(0, Math.min(1, p.corr.value)) * 100}%`, background: CLASS_COLOR[p.assetClass] }} />
                            </span>
                            <span className="cmp-bar-v">{fmtNum(p.corr.value, 2)}</span>
                          </span>
                        ) : (
                          loading ? <span className="ph rm-ph-num"><span className="sr-only">Loading</span></span> : <span className="dim">—</span>
                        )}
                      </td>
                      <td className="n" title={title}>
                        {p.beta ? (
                          <>
                            {signed(p.beta.value)} <span className="dim">{ci(p.beta)}</span>
                          </>
                        ) : (
                          loading ? <span className="ph rm-ph-num"><span className="sr-only">Loading</span></span> : <span className="dim">—</span>
                        )}
                      </td>
                      <td className="n" title={title}>
                        {p.beta?.q != null ? fmtP(p.beta.q) : '—'}
                      </td>
                      <td className="dim2">{linkLabel(p.beta, driver.words) ?? '—'}</td>
                      <td className="n">{p.beta ? <span className={`pill ${significant(p.beta) ? 'pill-sig' : 'pill-ns'}`}>{significant(p.beta) ? 'Significant' : 'Not significant'}</span> : null}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        </div>

        <aside className="cmp-side" aria-label="Selected asset">
          {sel ? (
            <SelectedAsset
              key={`${sel.id}-${driverId}-${window}`}
              point={sel}
              then={past.find((p) => p.id === sel.id) ?? null}
              data={data}
              driverId={driverId}
              driverLabel={driver.label}
              driverWords={driver.words}
              window={window}
            />
          ) : (
            <State compact kind={loading ? 'loading' : 'empty'} title={loading ? 'Placing assets…' : 'Pick an asset on the chart or in the table'} />
          )}
        </aside>
      </div>
        </section>
      </div>
    </AppShell>
  );
}

// ---------- interval plots ----------

const ROW = 24;
const GROUP = 26;
const LABEL_W = 92;
const GAP = 64;
const PW = 960;
const AXIS_H = 34;

function ticksFor(a: number, b: number, n: number): number[] {
  const step = niceStep((b - a) / n || 1);
  const out: number[] = [];
  for (let v = Math.ceil(a / step) * step; v <= b + 1e-9; v += step) out.push(Math.round(v / step) * step);
  return out;
}

/** Domain fitted to the values and interval ends, with zero always in view. */
function domainOf(edges: (Edge | null)[]): [number, number] {
  const vs = edges.flatMap((e) => (e ? [e.value, e.lo ?? e.value, e.hi ?? e.value] : []));
  const lo = Math.min(0, ...vs);
  const hi = Math.max(0, ...vs);
  const pad = (hi - lo || 1) * 0.04;
  return [lo - pad, hi + pad];
}

function IntervalPlots({
  points,
  selected,
  onSelect,
  driverLabel,
  window,
  loading,
}: {
  points: RegimeMapPoint[];
  selected: string | null;
  onSelect: (id: string) => void;
  driverLabel: string;
  window: number;
  loading: boolean;
}) {
  const groups = CLASS_FILTERS.filter((f) => f.id !== 'all')
    .map((f) => ({ id: f.id as AssetClass, label: f.label, rows: points.filter((p) => p.assetClass === f.id && (p.corr || p.beta)).sort(byEvidence) }))
    .filter((g) => g.rows.length);
  if (!groups.length && loading)
    return (
      <div className="cmp-plot rm-ph-plot" aria-busy="true">
        <span className="sr-only" role="status">
          Computing every asset
        </span>
        {Array.from({ length: Math.max(8, points.length) }, (_, k) => (
          <div key={k} className="rm-ph-plot-row" aria-hidden="true">
            <span className="ph rm-ph-label" />
            <span className="ph" />
            <span className="ph" />
          </div>
        ))}
      </div>
    );
  if (!groups.length) return <div className="cmp-plot cmp-empty-box">No asset could be placed for this setting.</div>;
  const panelW = (PW - LABEL_W - GAP) / 2;
  const panels = [
    { key: 'corr' as const, title: `Correlation to BTC, ${window}-day window`, x0: LABEL_W, dom: domainOf(points.map((p) => p.corr)) },
    { key: 'beta' as const, title: `${driverLabel}, ${window}-day window`, x0: LABEL_W + panelW + GAP, dom: domainOf(points.map((p) => p.beta)) },
  ];
  // Rows top to bottom: a heading per class, then its assets.
  let y = 22;
  const layout: ({ kind: 'group'; label: string; y: number } | { kind: 'row'; p: RegimeMapPoint; y: number })[] = [];
  for (const g of groups) {
    layout.push({ kind: 'group', label: g.label, y: y + 16 });
    y += GROUP;
    for (const p of g.rows) {
      layout.push({ kind: 'row', p, y: y + ROW / 2 });
      y += ROW;
    }
  }
  const H = y + AXIS_H;
  const bottom = y + 4;
  return (
    <div className="cmp-plot cmp-iv">
      <svg viewBox={`0 0 ${PW} ${H}`} role="group" aria-label={`Correlation to BTC and ${driverLabel} per asset, ${window}-day window, with 95% intervals`}>
        {panels.map((pn) => {
          const sx = (v: number) => pn.x0 + ((v - pn.dom[0]) / (pn.dom[1] - pn.dom[0])) * panelW;
          return (
            <g key={pn.key}>
              <text x={pn.x0} y={12} className="cmp-iv-title">
                {pn.title}
              </text>
              {ticksFor(pn.dom[0], pn.dom[1], 5).map((v) => (
                <g key={v}>
                  <line x1={sx(v)} x2={sx(v)} y1={20} y2={bottom} className="cmp-grid" />
                  <text x={sx(v)} y={bottom + 16} className="cmp-tick" textAnchor="middle">
                    {v === 0 ? '0' : signed(v, Math.abs(v) < 1 ? 2 : 1)}
                  </text>
                </g>
              ))}
              <line x1={sx(0)} x2={sx(0)} y1={20} y2={bottom} className="cmp-ref" />
            </g>
          );
        })}
        {layout.map((r) => {
          if (r.kind === 'group')
            return (
              <text key={`g${r.label}`} x={0} y={r.y} className="cmp-iv-group">
                {r.label}
              </text>
            );
          const p = r.p;
          const on = p.id === selected;
          const c = CLASS_COLOR[p.assetClass] ?? 'var(--slate)';
          const desc = `${p.symbol}: correlation to BTC ${p.id === 'btc' ? 'itself' : p.corr ? `${fmtNum(p.corr.value, 2)} ${ci(p.corr)}` : 'none'}; ${driverLabel} ${p.beta ? `${signed(p.beta.value)} ${ci(p.beta)}, q ${p.beta.q != null ? fmtP(p.beta.q) : '—'}` : 'none'}`;
          return (
            <g
              key={p.id}
              className={`cmp-iv-row${on ? ' on' : ''}`}
              role="button"
              tabIndex={0}
              aria-label={desc}
              aria-pressed={on}
              onClick={() => onSelect(p.id)}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onSelect(p.id))}
            >
              <title>{desc}</title>
              <rect x={0} y={r.y - ROW / 2} width={PW} height={ROW} className="cmp-iv-bg" />
              <text x={8} y={r.y + 4} className="cmp-iv-sym">
                {p.symbol}
              </text>
              {panels.map((pn) => {
                const e = pn.key === 'corr' ? p.corr : p.beta;
                if (!e) return null;
                const sx = (v: number) => pn.x0 + ((v - pn.dom[0]) / (pn.dom[1] - pn.dom[0])) * panelW;
                const self = pn.key === 'corr' && p.id === 'btc';
                const sig = self || significant(e);
                return (
                  <g key={pn.key}>
                    {!self && e.lo != null && e.hi != null && <line x1={sx(e.lo)} x2={sx(e.hi)} y1={r.y} y2={r.y} stroke={c} className="cmp-iv-ci" />}
                    <circle cx={sx(e.value)} cy={r.y} r={4.5} fill={sig ? c : 'var(--panel)'} stroke={c} strokeWidth={sig ? 2 : 1.6} />
                  </g>
                );
              })}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

function niceStep(raw: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const m = raw / p;
  return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
}

// ---------- selected asset ----------

function SelectedAsset({
  point,
  then,
  data,
  driverId,
  driverLabel,
  driverWords,
  window,
}: {
  point: RegimeMapPoint;
  then: RegimeMapPoint | null;
  data: ReturnType<typeof useRegimeMap>;
  driverId: string;
  driverLabel: string;
  driverWords: string;
  window: number;
}) {
  const inst = data.universe.find((i) => i.id === point.id);
  const s = data.prices.get(point.id);
  const quote = s && inst ? tickerQuote(inst, s) : null;
  const linkNow = linkLabel(point.beta, driverWords);
  const day = data.asOf == null ? null : new Date(data.asOf - 86_400_000).toISOString().slice(0, 10);
  const linkThen = then ? linkLabel(then.beta, driverWords) : null;
  return (
    <div className="cmp-sel">
      <div className="cmp-sel-head">
        <div>
          <span className="cmp-sel-sym">{point.symbol}</span> <span className="dim2">{point.name}</span>
        </div>
        {point.beta && <span className={`pill ${significant(point.beta) ? 'pill-sig' : 'pill-ns'}`}>{significant(point.beta) ? 'Significant' : 'Not significant'}</span>}
      </div>
      <div className="cmp-sel-price" title={s ? provenanceTitle([s.provenance]) : undefined}>
        {quote ? (
          <>
            {quote.value} {quote.change && <span className={quote.change.dir}>{quote.change.dir === 'down' ? '▼' : quote.change.dir === 'up' ? '▲' : ''} {quote.change.text.replace(/^[+−]/, '')}</span>}
          </>
        ) : (
          <span className="dim">{data.prices.size ? 'No recent price' : 'Loading price…'}</span>
        )}
      </div>

      <RollingBeta id={point.id} driverId={driverId} window={window} asOf={data.asOf} label={`Rolling ${driverLabel}, ${window}D`} />

      <dl className="cmp-facts">
        <div>
          <dt>{driverLabel}</dt>
          <dd>
            <span className="dim">{ci(point.beta)}</span> {point.beta ? signed(point.beta.value) : '—'}
          </dd>
        </div>
        <div>
          <dt>q, corrected across all assets</dt>
          <dd>{point.beta?.q != null ? fmtP(point.beta.q) : '—'}</dd>
        </div>
        <div>
          <dt>Correlation to BTC, {window}D</dt>
          <dd>
            <span className="dim">{point.id === 'btc' ? 'itself' : ci(point.corr)}</span> {point.corr ? fmtNum(point.corr.value, 2) : '—'}
          </dd>
        </div>
        <div>
          <dt>Link to {driverWords}</dt>
          <dd>{linkNow ?? '—'}</dd>
        </div>
        {point.volPct != null && (
          <div>
            <dt>Volatility vs its past year</dt>
            <dd>percentile {Math.round(point.volPct)}</dd>
          </div>
        )}
        {linkThen && (
          <div>
            <dt>Link {PAST_OFFSET} days ago</dt>
            <dd>{linkThen}</dd>
          </div>
        )}
      </dl>

      <div className="cmp-actions">
        <Link className="wb-run cmp-open" href={`/app?y=${encodeURIComponent(point.id)}&x=${encodeURIComponent(driverId)}`}>
          Open in workstation
        </Link>
        {day && <Link className="wb-ctl cmp-test" href={labHref({ cause: driverId, effect: point.id, timing: 'same', freq: '1d', from: daysBefore(day, Math.round((window * 7) / 5)), to: day })}>
          Test this move
        </Link>}
      </div>
      <p className="cmp-foot">
        {[...new Set(data.universe.flatMap((i) => (data.prices.get(i.id)?.provenance.sample ? ['sample'] : [])))].length ? 'Sample data. ' : ''}
        Prices by CoinGecko API ({feedLabel({ source: 'coingecko', endpoint: s?.provenance.endpoint ?? '' })}), yields by FRED.
      </p>
    </div>
  );
}

function RollingBeta({ id, driverId, window, label, asOf }: { id: string; driverId: string; window: number; label: string; asOf: number | null }) {
  const [res, setRes] = useState<StudyResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => {
    if (asOf == null) return;
    let alive = true;
    setRes(null);
    setErr(null);
    // The range ends at the data's as-of date, so the same request on another visit is a re-run, not a new test.
    api
      .runStudy({ studyId: 'rolling_beta', params: { x: driverId, y: id, window: `${window}D` }, range: rangeEnding(asOf, 120), workspaceId: 'regime-map', record: false })
      .then((r) => alive && setRes(r))
      .catch((e) => alive && setErr(describeError(e)));
    return () => {
      alive = false;
    };
  }, [id, driverId, window, asOf]);
  const groups = useMemo(() => (res ? [{ usedBy: 'Regime map · rolling β', provenance: res.provenance }] : []), [res]);
  useReportProvenance('regime-map-rolling', groups);

  const line = res?.payload.kind === 'pane' ? res.payload.lines[0] : undefined;
  const pts = (line?.points ?? []).filter((p) => Number.isFinite(p[1]));
  const lo = line?.band?.lo ?? [];
  const hi = line?.band?.hi ?? [];
  const w = 320;
  const h = 120;
  const m = { l: 40, r: 8, t: 6, b: 18 };
  const all = [...pts, ...lo, ...hi].map((p) => p[1]).filter(Number.isFinite);
  const y0 = Math.min(...all, 0);
  const y1 = Math.max(...all, 0);
  const t0 = pts.length ? Date.parse(pts[0][0]) : 0;
  const t1 = pts.length ? Date.parse(pts[pts.length - 1][0]) : 1;
  const sx = (t: string) => m.l + ((Date.parse(t) - t0) / (t1 - t0 || 1)) * (w - m.l - m.r);
  const sy = (v: number) => h - m.b - ((v - y0) / (y1 - y0 || 1)) * (h - m.t - m.b);
  const band = lo.length && hi.length ? `${hi.map((p) => `${sx(p[0])},${sy(p[1])}`).join(' ')} ${[...lo].reverse().map((p) => `${sx(p[0])},${sy(p[1])}`).join(' ')}` : '';
  const hp = hover != null ? pts[hover] : pts[pts.length - 1];

  return (
    <div className="cmp-roll">
      <div className="cmp-roll-head">
        <span>{label}</span>
        <span className="dim">95% band</span>
      </div>
      {err ? (
        <p className="error small" title={err}>
          {plainError(err)}
        </p>
      ) : !res ? (
        <p className="dim small">Loading…</p>
      ) : pts.length < 2 ? (
        <p className="dim small">Not enough data for a rolling β here.</p>
      ) : (
        <>
          <svg
            ref={ref}
            viewBox={`0 0 ${w} ${h}`}
            role="img"
            aria-label={`${label}: latest ${hp ? signed(hp[1]) : ''}`}
            onMouseMove={(e) => {
              const r = ref.current?.getBoundingClientRect();
              if (!r) return;
              const x = ((e.clientX - r.left) / r.width) * w;
              let best = 0;
              pts.forEach((p, i) => {
                if (Math.abs(sx(p[0]) - x) < Math.abs(sx(pts[best][0]) - x)) best = i;
              });
              setHover(best);
            }}
            onMouseLeave={() => setHover(null)}
          >
            <title>{provenanceTitle(res.provenance)}</title>
            {[y0, (y0 + y1) / 2, y1].map((v) => (
              <g key={v}>
                <line x1={m.l} x2={w - m.r} y1={sy(v)} y2={sy(v)} className="cmp-grid" />
                <text x={m.l - 5} y={sy(v) + 3} className="cmp-tick" textAnchor="end">
                  {signed(v, 2)}
                </text>
              </g>
            ))}
            {band && <polygon points={band} className="cmp-band" />}
            <polyline points={pts.map((p) => `${sx(p[0])},${sy(p[1])}`).join(' ')} className="cmp-roll-line" />
            {hp && <circle cx={sx(hp[0])} cy={sy(hp[1])} r={3.5} className="cmp-roll-dot" />}
            {[pts[0], pts[Math.floor(pts.length / 2)], pts[pts.length - 1]].map((p, i) => (
              <text key={i} x={sx(p[0])} y={h - 4} className="cmp-tick" textAnchor={i === 0 ? 'start' : i === 2 ? 'end' : 'middle'}>
                {formatDay(p[0], false)}
              </text>
            ))}
          </svg>
          {hp && (
            <div className="cmp-roll-read">
              {formatDay(hp[0], false)} · β {signed(hp[1])}
            </div>
          )}
        </>
      )}
    </div>
  );
}
