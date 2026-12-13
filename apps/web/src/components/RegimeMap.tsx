'use client';

// Regime map (v2 design, GR-01/GR-02): where each asset sits today on its correlation to BTC and its β to a
// driver, with 95% interval whiskers, hollow dots when q ≥ 0.05, 30-day trails, an asset table and a panel for the
// selected asset. All figures come from the API's edge job and rolling β; the page places and formats them.
import type { AssetClass, Provenance, StudyResult } from '@contracts';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, describeError } from '@/lib/api';
import {
  ALPHA,
  byEvidence,
  CLASS_COLOR,
  CLASS_FILTERS,
  CLASS_WORDS,
  closest,
  REGIME_MAP_WINDOWS,
  regimeMapCsv,
  correctionSummary,
  DRIVERS,
  cellKey,
  quadrantOf,
  rangeEnding,
  significanceNote,
  significant,
  TRAIL_OFFSETS,
  X_SPLIT,
  Y_SPLIT,
  type RegimeMapPoint,
  type Edge,
} from '@/lib/regimeMap';
import { fmtNum, fmtP } from '@/lib/format';
import { provenanceTitle } from '@/lib/freshness';
import { feedLabel, plainError } from '@/lib/provenance';
import { tickerQuote } from '@/lib/ticker';
import { formatDay } from '@/lib/time';
import { collides, textWidth, type LabelBox } from '@/lib/density';
import { AppShell } from './AppShell';
import { useReportProvenance } from './ProvenanceProvider';
import { RegimeTimeline } from './RegimeTimeline';
import { State } from './State';
import { useRegimeMap } from './useRegimeMap';

const signed = (v: number, d = 2) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`;
const ci = (e: Edge | null) => (e && e.lo != null && e.hi != null ? `[${signed(e.lo)}, ${signed(e.hi)}]` : '');

function pointsAt(data: ReturnType<typeof useRegimeMap>, window: number, offset: number): RegimeMapPoint[] {
  return data.universe.map((inst) => {
    const cell = data.table.get(cellKey(inst.id, window, offset));
    const corr: Edge | null = inst.id === 'btc' ? (cell?.corr ?? { value: 1, lo: 1, hi: 1, p: null, q: null }) : (cell?.corr ?? null);
    return { id: inst.id, symbol: inst.symbol, name: inst.name, assetClass: inst.assetClass, corr, beta: cell?.beta ?? null, volPct: cell?.volPct ?? null };
  });
}

export function RegimeMap() {
  const [driverId, setDriverId] = useState<string>(DRIVERS[0].id);
  const [window, setWindow] = useState<number>(60);
  const [cls, setCls] = useState<AssetClass | 'all'>('all');
  const [trails, setTrails] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const data = useRegimeMap(driverId);
  const driver = DRIVERS.find((d) => d.id === driverId) ?? DRIVERS[0];

  const now = useMemo(() => pointsAt(data, window, 0), [data, window]);
  const past = useMemo(() => (trails ? TRAIL_OFFSETS.map((o) => ({ offset: o, points: pointsAt(data, window, o) })) : []), [data, window, trails]);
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
      <div className="cmp">
        <div className="cmp-main">
          <div className="cmp-intro">
            <div>
              <h1>Regime map</h1>
              <p>
                Where each asset sits today: how closely it moves with BTC, and how it responds to {driver.words}. Whiskers are 95% intervals. Filled dots
                stay significant after correcting for testing every asset at once (q &lt; {ALPHA}); hollow dots do not.
              </p>
            </div>
            <span className="cmp-asof">
              {data.asOf ? `As of ${formatDay(new Date(data.asOf - 86_400_000).toISOString())} · daily close UTC` : ''}
              {loading && (
                <span className="cmp-progress" role="status">
                  {' '}
                  · computing every asset…
                </span>
              )}
            </span>
          </div>

          <RegimeTimeline asOf={data.asOf} outcomeName={data.universe.find((i) => i.id === 'btc')?.name ?? 'btc'} />

          <div className="cmp-filters">
            <div className="seg-group" role="group" aria-label="Asset class">
              {CLASS_FILTERS.filter((f) => f.id === 'all' || counts.get(f.id)).map((f) => (
                <button key={f.id} type="button" aria-pressed={cls === f.id} onClick={() => setCls(f.id)}>
                  {f.label}
                  {f.id === 'all' ? ` ${now.length}` : ''}
                </button>
              ))}
            </div>
            <div className="seg-group" role="group" aria-label="Window">
              {REGIME_MAP_WINDOWS.map((w) => (
                <button key={w} type="button" aria-pressed={window === w} onClick={() => setWindow(w)} title={`${w} trading days`}>
                  {w}D
                </button>
              ))}
            </div>
            <label className="cmp-select">
              <span>Y axis</span>
              <select name="driver" value={driverId} onChange={(e) => setDriverId(e.target.value)}>
                {DRIVERS.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="cmp-check">
              <input name="trails" type="checkbox" checked={trails} onChange={(e) => setTrails(e.target.checked)} />
              30-day trails
            </label>
          </div>
          <div className="cmp-legend" aria-label="Legend">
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
          <Scatter
            points={visible}
            past={past.map((s) => ({ offset: s.offset, points: s.points.filter((p) => cls === 'all' || p.assetClass === cls) }))}
            selected={sel?.id ?? null}
            onSelect={setSelected}
            driverLabel={driver.label}
            driverWords={driver.words}
            window={window}
            empty={!loading && visible.every((p) => !p.beta || !p.corr)}
          />
          {failures.length > 0 && (
            <p className="cmp-note dim">
              {failures.length} {failures.length === 1 ? 'asset has' : 'assets have'} no {window}-day estimate yet: {failures.map((f) => f.symbol).join(', ')}.
            </p>
          )}

          <section className="cmp-table-wrap" aria-label="Assets, by strength of evidence">
            <div className="cmp-table-head">
              <h2>Assets, by strength of evidence</h2>
              <button type="button" className="wb-link" onClick={() => setShowAll((s) => !s)}>
                {showAll ? 'Show fewer' : `Show all ${ranked.length}`}
              </button>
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
                  <th scope="col">Quadrant</th>
                  <th scope="col" className="n">
                    Verdict
                  </th>
                </tr>
              </thead>
              <tbody>
                {(showAll ? ranked : ranked.slice(0, 9)).map((p) => {
                  const s = data.prices.get(p.id);
                  const inst = data.universe.find((i) => i.id === p.id);
                  const quote = s && inst ? tickerQuote(inst, s) : null;
                  const title = provenanceTitle(provOf());
                  const q = quadrantOf(p, driver.words);
                  return (
                    <tr key={p.id} aria-selected={sel?.id === p.id} onClick={() => setSelected(p.id)} tabIndex={0} onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), setSelected(p.id))}>
                      <th scope="row">{p.symbol}</th>
                      <td className="dim2 cmp-col-class">{CLASS_WORDS[p.assetClass]}</td>
                      <td className="n" title={s ? provenanceTitle([s.provenance]) : undefined}>
                        {quote?.value ?? (data.prices.size ? '—' : '…')}
                      </td>
                      <td className={`n ${quote?.change?.dir ?? ''}`}>{quote?.change?.text ?? (data.prices.size ? '—' : '…')}</td>
                      <td title={title}>
                        {p.corr ? (
                          <span className="cmp-bar-cell">
                            <span className="cmp-bar">
                              <span style={{ width: `${Math.max(0, Math.min(1, p.corr.value)) * 100}%`, background: CLASS_COLOR[p.assetClass] }} />
                            </span>
                            <span className="cmp-bar-v">{fmtNum(p.corr.value, 2)}</span>
                          </span>
                        ) : (
                          <span className="dim">{loading ? '…' : '—'}</span>
                        )}
                      </td>
                      <td className="n" title={title}>
                        {p.beta ? (
                          <>
                            {signed(p.beta.value)} <span className="dim">{ci(p.beta)}</span>
                          </>
                        ) : (
                          <span className="dim">{loading ? '…' : '—'}</span>
                        )}
                      </td>
                      <td className="n" title={title}>
                        {p.beta?.q != null ? fmtP(p.beta.q) : '—'}
                      </td>
                      <td className="dim2">{q?.label ?? '—'}</td>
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
              all={now}
              past={past}
              data={data}
              driverId={driverId}
              driverLabel={driver.label}
              driverWords={driver.words}
              window={window}
              onSelect={setSelected}
            />
          ) : (
            <State compact kind={loading ? 'loading' : 'empty'} title={loading ? 'Placing assets…' : 'Pick an asset on the chart or in the table'} />
          )}
        </aside>
      </div>
    </AppShell>
  );
}

// ---------- scatter ----------

const W = 960;
const H = 470;
const M = { l: 58, r: 18, t: 14, b: 44 };

function Scatter({
  points,
  past,
  selected,
  onSelect,
  driverLabel,
  driverWords,
  window,
  empty,
}: {
  points: RegimeMapPoint[];
  past: { offset: number; points: RegimeMapPoint[] }[];
  selected: string | null;
  onSelect: (id: string) => void;
  driverLabel: string;
  driverWords: string;
  window: number;
  empty: boolean;
}) {
  const [hover, setHover] = useState<string | null>(null);
  const placed = points.filter((p) => p.corr && p.beta);
  // Domains from what is drawn: values, interval ends and trail points, plus the reference lines.
  const xs = [X_SPLIT, 0, 1, ...placed.map((p) => p.corr!.value), ...past.flatMap((s) => s.points.filter((p) => p.corr).map((p) => p.corr!.value))];
  const ys = [Y_SPLIT, ...placed.flatMap((p) => [p.beta!.value, p.beta!.lo ?? p.beta!.value, p.beta!.hi ?? p.beta!.value]), ...past.flatMap((s) => s.points.filter((p) => p.beta).map((p) => p.beta!.value))];
  const pad = (lo: number, hi: number, f = 0.08) => [lo - (hi - lo || 1) * f, hi + (hi - lo || 1) * f] as const;
  const [x0, x1] = pad(Math.min(...xs), Math.max(...xs), 0.05);
  const [y0, y1] = pad(Math.min(...ys), Math.max(...ys));
  const sx = (v: number) => M.l + ((v - x0) / (x1 - x0)) * (W - M.l - M.r);
  const sy = (v: number) => H - M.b - ((v - y0) / (y1 - y0)) * (H - M.t - M.b);
  const ticks = (a: number, b: number, n: number) => {
    const step = niceStep((b - a) / n);
    const out: number[] = [];
    for (let v = Math.ceil(a / step) * step; v <= b + 1e-9; v += step) out.push(Math.round(v / step) * step);
    return out;
  };
  const hp = placed.find((p) => p.id === hover);
  const trailFor = (id: string) =>
    [...past]
      .sort((a, b) => b.offset - a.offset)
      .map((s) => s.points.find((p) => p.id === id))
      .filter((p): p is RegimeMapPoint => !!p?.corr && !!p.beta);

  // Labels never overlap: the selected asset first, then the strongest evidence; each takes the first free side
  // (right, left, above, below) clear of every dot and every label already placed, or is left to the tooltip.
  const labels = (() => {
    const dots = placed.map((p) => ({ key: `dot:${p.id}`, x: sx(p.corr!.value) - 6, y: sy(p.beta!.value) - 6, w: 12, h: 12 }));
    const order = [...placed].sort(
      (a, b) => Number(b.id === selected) - Number(a.id === selected) || Number(significant(b.beta)) - Number(significant(a.beta)) || (a.beta!.q ?? 1) - (b.beta!.q ?? 1),
    );
    const kept: LabelBox[] = [...dots];
    const out = new Map<string, { x: number; y: number; anchor: 'start' | 'end' | 'middle' }>();
    for (const p of order) {
      const x = sx(p.corr!.value);
      const y = sy(p.beta!.value);
      const tw = textWidth(p.symbol);
      const sides = [
        { x: x + 9, y: y + 4, anchor: 'start' as const, box: { x: x + 9, y: y - 7, w: tw, h: 12 } },
        { x: x - 9, y: y + 4, anchor: 'end' as const, box: { x: x - 9 - tw, y: y - 7, w: tw, h: 12 } },
        { x, y: y - 10, anchor: 'middle' as const, box: { x: x - tw / 2, y: y - 21, w: tw, h: 12 } },
        { x, y: y + 18, anchor: 'middle' as const, box: { x: x - tw / 2, y: y + 7, w: tw, h: 12 } },
      ];
      // The selected asset is always labelled: its label may cross a neighbour's dot (it has a halo), never a label.
      const others = kept.filter((k) => k.key !== `dot:${p.id}` && (p.id !== selected || !String(k.key).startsWith('dot:')));
      const side = sides.find((s) => s.box.x >= M.l && s.box.x + s.box.w <= W - M.r && !collides(s.box, others));
      if (side) {
        out.set(p.id, side);
        kept.push({ key: p.id, ...side.box });
      }
    }
    return out;
  })();

  return (
    <div className="cmp-plot">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Assets by correlation to BTC and ${driverLabel}, ${window}-day window`}>
        <rect x={M.l} y={M.t} width={W - M.l - M.r} height={H - M.t - M.b} className="cmp-area" />
        <rect x={sx(X_SPLIT)} y={M.t} width={W - M.r - sx(X_SPLIT)} height={H - M.t - M.b} className="cmp-area-hot" />
        {ticks(y0, y1, 6).map((v) => (
          <g key={`y${v}`}>
            <line x1={M.l} x2={W - M.r} y1={sy(v)} y2={sy(v)} className="cmp-grid" />
            <text x={M.l - 8} y={sy(v) + 3.5} className="cmp-tick" textAnchor="end">
              {signed(v, Math.abs(v) < 1 && v !== 0 ? 2 : 1)}
            </text>
          </g>
        ))}
        {ticks(x0, x1, 7).map((v) => (
          <text key={`x${v}`} x={sx(v)} y={H - M.b + 16} className="cmp-tick" textAnchor="middle">
            {fmtNum(v, 1)}
          </text>
        ))}
        <line x1={sx(X_SPLIT)} x2={sx(X_SPLIT)} y1={M.t} y2={H - M.b} className="cmp-ref" />
        <line x1={M.l} x2={W - M.r} y1={sy(Y_SPLIT)} y2={sy(Y_SPLIT)} className="cmp-ref" />
        <text x={M.l + 10} y={M.t + 18} className="cmp-quad">
          Own path · rises with {driverWords}
        </text>
        <text x={W - M.r - 10} y={M.t + 18} className="cmp-quad" textAnchor="end">
          Moves with BTC · rises with {driverWords}
        </text>
        <text x={M.l + 10} y={H - M.b - 10} className="cmp-quad">
          Own path · falls as {driverWords} rise
        </text>
        <text x={W - M.r - 10} y={H - M.b - 10} className="cmp-quad" textAnchor="end">
          Moves with BTC · falls as {driverWords} rise
        </text>
        <text x={(M.l + W - M.r) / 2} y={H - 6} className="cmp-axis" textAnchor="middle">
          Correlation to BTC, {window}-day window
        </text>
        <text transform={`translate(14 ${(M.t + H - M.b) / 2}) rotate(-90)`} className="cmp-axis" textAnchor="middle">
          {driverLabel}, {window}-day window
        </text>

        {/* trails */}
        {placed.map((p) => {
          // Only the selected or hovered asset's trail, as in the design: every trail at once is a tangle.
          if (p.id !== selected && p.id !== hover) return null;
          const tr = trailFor(p.id);
          if (!tr.length) return null;
          const pts = [...tr, p].map((q) => `${sx(q.corr!.value)},${sy(q.beta!.value)}`).join(' ');
          const on = p.id === selected;
          return (
            <g key={`t${p.id}`} className={`cmp-trail${on ? ' on' : ''}`}>
              <polyline points={pts} stroke={on ? 'var(--orange)' : CLASS_COLOR[p.assetClass]} />
              {tr.map((q, i) => (
                <circle key={i} cx={sx(q.corr!.value)} cy={sy(q.beta!.value)} r={on ? 2.6 : 1.8} fill={on ? 'var(--orange)' : CLASS_COLOR[p.assetClass]} />
              ))}
              {on && Math.hypot(sx(tr[0].corr!.value) - sx(p.corr!.value), sy(tr[0].beta!.value) - sy(p.beta!.value)) > 70 && (
                <text x={sx(tr[0].corr!.value)} y={sy(tr[0].beta!.value) - 8} className="cmp-trail-label" textAnchor="middle">
                  {p.symbol} {Math.max(...past.map((s) => s.offset))} days ago
                </text>
              )}
            </g>
          );
        })}

        {/* whiskers and dots; the selected asset last, so its ring and label sit on top */}
        {[...placed.filter((p) => p.id !== selected), ...placed.filter((p) => p.id === selected)].map((p) => {
          const c = CLASS_COLOR[p.assetClass] ?? 'var(--slate)';
          const sig = significant(p.beta);
          const on = p.id === selected;
          const x = sx(p.corr!.value);
          const y = sy(p.beta!.value);
          return (
            <g
              key={p.id}
              className={`cmp-pt${on ? ' on' : ''}`}
              tabIndex={0}
              role="button"
              aria-label={`${p.symbol}: correlation to BTC ${fmtNum(p.corr!.value, 2)}, ${driverLabel} ${signed(p.beta!.value)} ${ci(p.beta)}, ${sig ? 'significant' : 'not significant'}`}
              onClick={() => onSelect(p.id)}
              onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && (e.preventDefault(), onSelect(p.id))}
              onMouseEnter={() => setHover(p.id)}
              onMouseLeave={() => setHover(null)}
              onFocus={() => setHover(p.id)}
              onBlur={() => setHover(null)}
            >
              {p.beta!.lo != null && p.beta!.hi != null && <line x1={x} x2={x} y1={sy(p.beta!.lo)} y2={sy(p.beta!.hi)} stroke={c} className="cmp-whisker" />}
              <circle cx={x} cy={y} r={14} className="cmp-hit" />
              {on && <circle cx={x} cy={y} r={10} className="cmp-ring" />}
              <circle cx={x} cy={y} r={5.5} fill={sig ? c : 'var(--panel)'} stroke={c} strokeWidth={sig ? 2 : 1.6} className="cmp-dot" />
              {labels.has(p.id) && (
                <text x={labels.get(p.id)!.x} y={labels.get(p.id)!.y} className="cmp-label" textAnchor={labels.get(p.id)!.anchor}>
                  {p.symbol}
                </text>
              )}
            </g>
          );
        })}
      </svg>
      {hp && (
        <div className="cmp-tip" style={{ left: `${(sx(hp.corr!.value) / W) * 100}%`, top: `${(sy(hp.beta!.value) / H) * 100}%` }} role="tooltip">
          <b>{hp.symbol}</b> <span className="dim">{hp.name}</span>
          <div>
            Correlation to BTC {fmtNum(hp.corr!.value, 2)} <span className="dim">{ci(hp.corr)}</span>
          </div>
          <div>
            {driverLabel} {signed(hp.beta!.value)} <span className="dim">{ci(hp.beta)}</span>
          </div>
          <div className="dim">q {hp.beta!.q != null ? fmtP(hp.beta!.q) : '—'}</div>
        </div>
      )}
      {empty && <div className="cmp-empty">No asset could be placed for this setting.</div>}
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
  all,
  past,
  data,
  driverId,
  driverLabel,
  driverWords,
  window,
  onSelect,
}: {
  point: RegimeMapPoint;
  all: RegimeMapPoint[];
  past: { offset: number; points: RegimeMapPoint[] }[];
  data: ReturnType<typeof useRegimeMap>;
  driverId: string;
  driverLabel: string;
  driverWords: string;
  window: number;
  onSelect: (id: string) => void;
}) {
  const inst = data.universe.find((i) => i.id === point.id);
  const s = data.prices.get(point.id);
  const quote = s && inst ? tickerQuote(inst, s) : null;
  const qNow = quadrantOf(point, driverWords);
  const oldest = [...past].sort((a, b) => b.offset - a.offset)[0];
  const then = oldest?.points.find((p) => p.id === point.id);
  const qThen = then ? quadrantOf(then, driverWords) : null;
  const moved = qNow && qThen && qNow.key !== qThen.key;
  const spans = { x: 1, y: Math.max(0.1, ...all.filter((p) => p.beta).map((p) => Math.abs(p.beta!.value))) * 2 };
  const near = closest(all, point.id, spans);
  const changes = oldest
    ? all.flatMap((p) => {
        const a = oldest.points.find((o) => o.id === p.id);
        const qa = a ? quadrantOf(a, driverWords) : null;
        const qb = quadrantOf(p, driverWords);
        return qa && qb && qa.key !== qb.key ? [{ p, from: qa.label, to: qb.label }] : [];
      })
    : [];
  const claim = `${point.symbol} ${point.beta && point.beta.value < 0 ? 'falls' : 'rises'} when ${driverWords} rise, over the last ${window} days`;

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

      {moved && (
        <div className="cmp-moved">
          <div className="cmp-moved-head">Moved quadrant</div>
          <p>
            From “{qThen!.label}” to “{qNow!.label}” over the last {oldest!.offset} days. Its {driverLabel.replace('β to ', 'β to ')} went from {signed(then!.beta!.value)} to {signed(point.beta!.value)}.
          </p>
        </div>
      )}

      <RollingBeta id={point.id} driverId={driverId} window={window} label={`Rolling ${driverLabel}, ${window}D`} />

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
          <dt>Quadrant</dt>
          <dd>{qNow?.label ?? '—'}</dd>
        </div>
        {point.volPct != null && (
          <div>
            <dt>Volatility vs its past year</dt>
            <dd>percentile {Math.round(point.volPct)}</dd>
          </div>
        )}
        {qThen && (
          <div>
            <dt>{oldest!.offset} days ago</dt>
            <dd>{qThen.label}</dd>
          </div>
        )}
      </dl>

      {near.length > 0 && (
        <>
          <div className="cmp-sub">Closest profiles</div>
          <div className="cmp-chips">
            {near.map((p) => (
              <button key={p.id} type="button" onClick={() => onSelect(p.id)}>
                {p.symbol}
              </button>
            ))}
          </div>
        </>
      )}

      {oldest && (
        <>
          <div className="cmp-sub">Quadrant changes, last {oldest.offset} days</div>
          {changes.length ? (
            <ul className="cmp-changes">
              {changes.map((c) => (
                <li key={c.p.id}>
                  <button type="button" onClick={() => onSelect(c.p.id)}>
                    {c.p.symbol}
                  </button>
                  <span>
                    {c.from.split(' · ')[c.from.split(' · ')[0] === c.to.split(' · ')[0] ? 1 : 0]} → {c.to.split(' · ')[c.from.split(' · ')[0] === c.to.split(' · ')[0] ? 1 : 0]}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="dim small">No asset changed quadrant.</p>
          )}
        </>
      )}

      <div className="cmp-actions">
        <Link className="wb-run cmp-open" href={`/app?y=${encodeURIComponent(point.id)}&x=${encodeURIComponent(driverId)}`}>
          Open in workstation
        </Link>
        <Link className="wb-ctl cmp-test" href={`/lab?claim=${encodeURIComponent(claim)}`}>
          Test this move
        </Link>
      </div>
      <p className="cmp-foot">
        {[...new Set(data.universe.flatMap((i) => (data.prices.get(i.id)?.provenance.sample ? ['sample'] : [])))].length ? 'Sample data. ' : ''}
        Prices by CoinGecko API ({feedLabel({ source: 'coingecko', endpoint: s?.provenance.endpoint ?? '' })}), yields by FRED.
      </p>
    </div>
  );
}

function RollingBeta({ id, driverId, window, label }: { id: string; driverId: string; window: number; label: string }) {
  const [res, setRes] = useState<StudyResult | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const ref = useRef<SVGSVGElement>(null);
  useEffect(() => {
    let alive = true;
    setRes(null);
    setErr(null);
    api
      .runStudy({ studyId: 'rolling_beta', params: { x: driverId, y: id, window: `${window}D` }, range: rangeEnding(Date.now(), 120) })
      .then((r) => alive && setRes(r))
      .catch((e) => alive && setErr(describeError(e)));
    return () => {
      alive = false;
    };
  }, [id, driverId, window]);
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
