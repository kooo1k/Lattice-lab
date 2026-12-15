'use client';

// Regression workbench (v2, item 6). Centre: four linked panes on one time axis — the regressor, actual vs fitted
// with the 95% prediction interval, standardized residuals with ±2σ, rolling β with its interval — with regime
// shading across all of them and crosshair values in each pane title; then four diagnostic charts. Right rail:
// equation, coefficients, fit, diagnostics and model comparison. Every number is the API's model_fit result.
import type { ModelPayload, StudyResult } from '@contracts';
import { Fragment, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { fmtNum, fmtP, VERDICT } from '@/lib/format';
import { provenanceTitle } from '@/lib/freshness';
import {
  checkResult,
  checkStat,
  checkWords,
  comparisonNote,
  diagnostic,
  equation,
  estimatorWords,
  firstRegressor,
  fmtMove,
  modelCsv,
  nearestIndex,
  outsideBand,
  outsidePI,
  regimeSpans,
  signed,
  symbolOf,
  termLabel,
  type ModelRow,
  type Unit,
} from '@/lib/modelFit';
import { barWidth, collides, largestOutliers, marks, placeLabels, textWidth } from '@/lib/density';
import { inputPanes } from '@/lib/modelFit';
import { modelUnits, UNIT_SUFFIX } from '@/lib/units';
import { formatDay } from '@/lib/time';
import { V4 } from '@/lib/theme';
import { ActualVsFitted, Note, PassThrough, RegimeBetas, RegimeShare, regimeReason, ResidualHistogram, type RegimeFit } from './Companions';
import type { CenterView } from '@/lib/workspace';
import type { RunRequest } from '@/lib/api';
import { useRegimeFits } from './useRegimeFits';

import { Terms } from './Term';
import { SvgEventMarks } from './EventMarkers';
import { placeEvents } from '@/lib/events';
import type { MacroEvent } from '@/lib/api';
const C = { x: V4.barPos, y: V4.outcome, fit: V4.fit, resid: V4.residual, beta: V4.fit, out: V4.copper };

export function useSize<T extends HTMLElement>(): [React.RefObject<T | null>, { w: number; h: number }] {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setSize({ w: Math.round(e.contentRect.width), h: Math.round(e.contentRect.height) }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, size];
}

/** The value at quantile q of the sorted values (linear between neighbours), for scaling a pane to its bulk. */
function quantileOf(sorted: number[], q: number): number {
  if (!sorted.length) return 0;
  const i = (sorted.length - 1) * q;
  const a = Math.floor(i);
  const b = Math.min(sorted.length - 1, a + 1);
  return sorted[a] + (sorted[b] - sorted[a]) * (i - a);
}

/** The 1st–99th percentile range of the values: what the panes show unless "Show full range" is on. */
export function bulkRange(vals: number[]): [number, number] {
  const v = vals.filter(Number.isFinite).sort((a, b) => a - b);
  return [quantileOf(v, 0.01), quantileOf(v, 0.99)];
}

const extent = (vals: number[], pad = 0.08): [number, number] => {
  const v = vals.filter(Number.isFinite);
  if (!v.length) return [-1, 1];
  let lo = Math.min(...v);
  let hi = Math.max(...v);
  if (lo === hi) [lo, hi] = [lo - 1, hi + 1];
  const d = (hi - lo) * pad;
  return [lo - d, hi + d];
};

function niceTicks(lo: number, hi: number, n = 3): number[] {
  const raw = (hi - lo) / n;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const m = raw / p;
  const step = (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-12; v += step) out.push(Math.round(v / step) * step);
  return out;
}

// ---------- centre ----------

export type { CenterView };
const VIEWS: [CenterView, string][] = [
  ['series', 'Model'],
  ['charts', 'Charts and tests'],
];

export function CenterTabs({ view, onView, pools = false, children }: { view: CenterView; onView: (v: CenterView) => void; pools?: boolean; children?: ReactNode }) {
  return (
    <div className="mf-head">
      <div className="mf-tabs" role="tablist" aria-label="Centre views">
        {(pools ? [['pools', 'Pools'] as [CenterView, string], ...VIEWS] : VIEWS).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={view === id} onClick={() => onView(id)}>
            {label}
          </button>
        ))}
      </div>
      {children}
    </div>
  );
}

export function ModelCentre({
  view,
  onView,
  result,
  state,
  banner,
  pools = false,
  request = null,
  head,
  diagnostics = true,
}: {
  /** A card header above the view tabs (the v4 page's "Observed relationship"). */
  head?: ReactNode;
  /** The four diagnostic charts under the panes; the v4 page shows them in its details tabs instead. */
  diagnostics?: boolean;
  /** The fit's request, to fit the same model on calm and stressed weekends alone. */
  request?: RunRequest | null;
  view: Exclude<CenterView, 'charts' | 'pools'>;
  pools?: boolean;
  onView: (v: CenterView) => void;
  result: StudyResult | null;
  state?: ReactNode;
  banner?: ReactNode;
}) {
  const [linked, setLinked] = useState(true);
  const p = result?.payload.kind === 'model' ? (result.payload as ModelPayload) : null;
  const u = useMemo(() => modelUnits(result), [result]);
  const fits = useRegimeFits(p && view === 'series' ? request : null);
  return (
    <div className="mf">
      {head}
      <CenterTabs view={view} onView={onView} pools={pools}>
        {view === 'series' && p && (
          <div className="mf-legend">
            <span>
              <i className="sw-x" />
              {termLabel(firstRegressor(p)?.label ?? 'Driver')}
            </span>
            <span>
              <i className="sw-y" />
              {p.spec.y}
            </span>
            <span>
              <i className="sw-out" />
              Outside 95% interval
            </span>
            <label>
              <input name="linkedCrosshair" type="checkbox" checked={linked} onChange={(e) => setLinked(e.target.checked)} />
              Linked crosshair
            </label>
          </div>
        )}
      </CenterTabs>
      {banner}
      {state ??
        (p && result ? (
          view === 'series' ? (
            <>
              <Panes p={p} u={u} linked={linked} title={provenanceTitle(result.provenance)} fits={fits} />
              {diagnostics && <DiagnosticRow p={p} unit={u.y} />}
            </>
          ) : (
            <DataTable p={p} u={u} />
          )
        ) : null)}
    </div>
  );
}

/** Plot heights in px, as in the v2 design: each input pane (one per unit), actual vs fitted, residuals, rolling β. */
const INPUT_H = 140;
const PANES = [
  { id: 'fit', height: 240 },
  { id: 'resid', height: 150 },
  { id: 'beta', height: 170 },
] as const;
/** The evidence row's heights: the same four panes, shorter, beside the scatter. */
const COMPACT_INPUT_H = 92;
const COMPACT_PANES = [
  { id: 'fit', height: 132 },
  { id: 'resid', height: 84 },
  { id: 'beta', height: 96 },
] as const;
/** The market regime of each weekend, from the per-regime fits (row 5). */
const REGIME_H = 84;
/** Below this width the companions drop out and the time series take the full row. */
const SPLIT_AT = 860;
const COMPANION_GAP = 20;

type Units = ReturnType<typeof modelUnits>;

export function Panes({
  p,
  u,
  linked,
  title,
  fits,
  compact = false,
  breakAt = null,
  influential = [],
  fullRange = true,
  regimeStates,
  separateOutcome = false,
  onPick,
  events,
  eventsOn,
  fitContainer = false,
}: {
  p: ModelPayload;
  u: Units;
  linked: boolean;
  title: string;
  fits?: Record<'calm' | 'stressed', RegimeFit>;
  /** The evidence row: shorter panes, no companion charts and no regime row (the scatter sits beside them). */
  compact?: boolean;
  /** The API's detected structural break, drawn as a dashed line across every pane. */
  breakAt?: { date: string; p: number | null } | null;
  /** Off: the input and fit panes are scaled to the 1st–99th percentile, with values beyond it marked at the edge. */
  fullRange?: boolean;
  /** Weekends the API flags as influential (YYYY-MM-DD), marked with a dotted line and a label. */
  influential?: string[];
  /** A click on the panes picks the weekend under the crosshair. */
  onPick?: (row: ModelRow) => void;
  /** The API's regime spans (the volatility-regime study), when the per-regime fits are not available. */
  regimeStates?: readonly { from: string; to: string; state: string }[];
  /** The outcome in a pane of its own, first (one pane per unit: outcome, then each unit of the terms). */
  separateOutcome?: boolean;
  /** The API's macro releases, and which types to mark across the panes. */
  events?: MacroEvent[] | null;
  eventsOn?: ReadonlySet<string>;
  /** Match the primary chart container while retaining each pane and its interactions. */
  fitContainer?: boolean;
}) {
  const unit = u.y;
  const [ref, { w: W, h: measuredHeight }] = useSize<HTMLDivElement>();
  const split = !compact && W >= SPLIT_AT;
  const w = split ? Math.round((W - COMPANION_GAP) * 0.67) : W;
  const cw = split ? W - w - COMPANION_GAP : 0;
  const [hover, setHover] = useState<{ i: number; pane: number } | null>(null);
  // Each weekend's regime, from the calm and stressed fits' own samples (the full-sample fit carries none).
  const regimeByDate = useMemo(() => {
    const m = new Map<string, 'calm' | 'stressed'>();
    for (const k of ['calm', 'stressed'] as const) {
      const f = fits?.[k];
      if (f?.status === 'ok' && f.result.payload.kind === 'model') for (const r of (f.result.payload as ModelPayload).series) m.set(r.date, k);
    }
    return m;
  }, [fits]);
  // Calm weekends are known once the calm fit answers; the rest split into normal and stressed only when the stressed
  // fit answers too (it is refused when too few weekends are stressed), otherwise they stay unlabelled.
  const regimesKnown = !!fits && fits.calm.status === 'ok';
  const stressedKnown = !!fits && fits.stressed.status === 'ok';
  const rows = useMemo(() => {
    if (regimesKnown) return p.series.map((r) => ({ ...r, regime: regimeByDate.get(r.date) ?? (stressedKnown ? ('normal' as const) : null) }));
    if (regimeStates?.length) {
      // Each row takes the state of the span that holds its day (spans are inclusive calendar days).
      const spans = regimeStates.map((s) => ({ from: s.from.slice(0, 10), to: s.to.slice(0, 10), state: s.state }));
      return p.series.map((r) => {
        const d = r.date.slice(0, 10);
        const hit = spans.find((s) => d >= s.from && d <= s.to);
        const st = hit?.state;
        const regime: ModelRow['regime'] = st === 'calm' || st === 'normal' || st === 'stressed' ? st : null;
        return { ...r, regime };
      });
    }
    return p.series;
  }, [p.series, regimeByDate, regimesKnown, stressedKnown, regimeStates]);
  const reg = firstRegressor(p);
  const slope = p.coefficients.find((c) => c.term === reg?.id);
  const spans = useMemo(() => regimeSpans(rows), [rows]);
  // One pane per unit: terms of a unit share a pane; the outcome joins the pane of its own unit as paired bars.
  const inputs = useMemo(() => inputPanes(p, u, p.spec.y, separateOutcome), [p, u, separateOutcome]);
  if (!rows.length) return <div className="mf-panes mf-empty">The model returned no rows.</div>;
  const K = inputs.length;
  const valueOf = (r: ModelRow, key: string) => (key === 'y' ? r.y : (r.x[key] ?? null));

  const M = { l: 12, r: 46, t: 4, b: 22 };
  const titleH = 20;
  const gap = 12;
  let y = M.t;
  const showRegime = !compact && !!fits && p.spec.terms.filter((t) => t.role === 'regressor').length === 1;
  const inputH = compact ? COMPACT_INPUT_H : INPUT_H;
  const panes = [...inputs.map((_, g) => ({ id: `in${g}`, height: inputH })), ...(compact ? COMPACT_PANES : PANES), ...(showRegime ? [{ id: 'regime', height: REGIME_H }] : [])];
  const framingHeight = M.t + M.b + (titleH + gap) * panes.length - gap + 6;
  const paneScale = fitContainer && measuredHeight > 0
    ? Math.max(1, measuredHeight - framingHeight) / panes.reduce((sum, pane) => sum + pane.height, 0)
    : 1;
  const boxes = panes.map((pane) => {
    const height = pane.height * paneScale;
    const top = y + titleH;
    y = top + height + gap;
    return { ...pane, height, top };
  });
  // The panes have fixed heights; the page scrolls rather than squeezing them.
  const h = y - gap + M.b;
  const t = rows.map((r) => Date.parse(r.date));
  const span = t[t.length - 1] - t[0] || 86_400_000;
  // Half a slot of room at each end, so the first and last bars (70% of a slot) stay inside the plot.
  const pad = Math.max(span * 0.02, (span / Math.max(1, t.length - 1)) * 0.5);
  const t0 = t[0] - pad;
  const t1 = t[t.length - 1] + pad;
  const sx = (v: number) => M.l + ((v - t0) / (t1 - t0)) * (w - M.l - M.r);
  // Values beyond a pane's range are drawn at its edge (and marked there), never outside the pane.
  const scale = (box: (typeof boxes)[number], [lo, hi]: [number, number]) => (v: number) => box.top + box.height - ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * box.height;
  const within = (vals: number[], keep: number[] = []): number[] => {
    if (fullRange) return [...vals, ...keep];
    const [lo, hi] = bulkRange(vals);
    return [...vals.filter((v) => v >= lo && v <= hi), ...keep];
  };
  const mk = marks(rows.length);
  const barW = barWidth((w - M.l - M.r) / rows.length, rows.length);

  const dom = {
    inputs: inputs.map((g) => extent(within(rows.flatMap((r) => g.series.map((s) => valueOf(r, s.key))).filter((v): v is number => v != null && Number.isFinite(v)), [0]))),
    fit: extent(within(rows.flatMap((r) => [r.y, r.fitted]), fullRange ? rows.flatMap((r) => [r.piLow, r.piHigh]) : [])),
    resid: extent([...rows.map((r) => r.stdResid ?? 0), -2.5, 2.5], 0.05),
    beta: extent([...rows.flatMap((r) => [r.rollingBeta, r.rollingLow, r.rollingHigh]).filter((v): v is number => v != null), slope?.estimate ?? 0, 0]),
  };
  const ys = {
    inputs: inputs.map((_, g) => scale(boxes[g], dom.inputs[g])),
    fit: scale(boxes[K], dom.fit),
    resid: scale(boxes[K + 1], dom.resid),
    beta: scale(boxes[K + 2], dom.beta),
  };
  const idx = hover?.i ?? rows.length - 1;
  const row = rows[idx];
  const crossPanes = (pane: number) => hover != null && (linked || hover.pane === pane);
  const firstBeta = rows.findIndex((r) => r.rollingBeta != null);
  const fmtV = (v: number | null | undefined) => fmtMove(v, unit);
  const xUnit = reg ? u.x(reg.id) : unit;
  const fmtX = (v: number | null | undefined) => fmtMove(v, xUnit);

  const path = (pts: [number, number][]) => pts.map(([a, b], i) => `${i ? 'L' : 'M'}${a.toFixed(1)},${b.toFixed(1)}`).join('');
  const band = (lo: (r: ModelRow) => number | null, hi: (r: ModelRow) => number | null, s: (v: number) => number) => {
    const ok = rows.map((r, i) => ({ i, lo: lo(r), hi: hi(r) })).filter((x): x is { i: number; lo: number; hi: number } => x.lo != null && x.hi != null);
    if (ok.length < 2) return '';
    return `${path(ok.map((x) => [sx(t[x.i]), s(x.hi)]))}L${ok
      .slice()
      .reverse()
      .map((x) => `${sx(t[x.i]).toFixed(1)},${s(x.lo).toFixed(1)}`)
      .join('L')}Z`;
  };
  const titles = [
    ...inputs.map((g, gi) => (
      <Fragment key={gi}>
        {g.series.map((s, j) => (
          <Fragment key={s.key}>
            {j > 0 && <span className="dim"> · </span>}
            <span className="mf-key" style={{ background: s.color }} aria-hidden="true" />
            {s.label} <b style={{ color: s.color }}>{fmtMove(valueOf(row, s.key), g.unit)}</b>
          </Fragment>
        ))}
      </Fragment>
    )),
    <>
      {p.spec.y} vs model, 95% prediction interval <span className="dim">actual</span> <b style={{ color: C.y }}>{fmtV(row.y)}</b> <span className="dim">fitted</span> <b style={{ color: C.fit }}>{fmtV(row.fitted)}</b>{' '}
      <span className="dim">interval</span> <b>{fmtV(row.piLow)} to {fmtV(row.piHigh)}</b>
    </>,
    <>
      Standardized misses · ±2σ <b style={{ color: row.stdResid != null && Math.abs(row.stdResid) > 2 ? C.out : C.resid }}>{row.stdResid != null ? `${signed(row.stdResid, 2)}σ` : '—'}</b>
    </>,
    <>
      Rolling β to {reg?.label ?? 'the regressor'}{' '}
      {row.rollingBeta != null ? (
        <>
          <b style={{ color: C.beta }}>{signed(row.rollingBeta, 2)}</b> <span className="dim">[{signed(row.rollingLow, 2)}, {signed(row.rollingHigh, 2)}]</span>
        </>
      ) : (
        <span className="dim">not yet: needs a full window</span>
      )}
    </>,
    ...(showRegime
      ? [
          <>
            Market regime{' '}
            {regimesKnown ? (
              <>
                <b style={{ color: row.regime === 'stressed' ? C.out : row.regime === 'calm' ? C.fit : V4.grey }}>{row.regime ?? 'not calm'}</b>
                {fits?.stressed.status === 'error' && <span className="dim"> · stressed weekends not separated: {regimeError(fits)}</span>}
                {fits?.stressed.status === 'loading' && <span className="dim"> · fitting the stressed sample…</span>}
              </>
            ) : fits?.calm.status === 'error' ? (
              <span className="dim">unavailable: {regimeError(fits)}</span>
            ) : (
              <span className="dim">fitting the calm and stressed samples…</span>
            )}
          </>,
        ]
      : []),
  ];
  // Companion titles, one per row: only the first input pane has one.
  const xKey = reg?.id ?? '';
  const cTitles: (ReactNode | null)[] = [
    ...inputs.map((_, g) =>
      g === 0 && reg ? (
        <>
          Pass-through fit{' '}
          {slope && (
            <span className="dim">
              β <b style={{ color: C.fit }}>{signed(slope.estimate, 2)}</b> [{signed(slope.ciLow, 2)}, {signed(slope.ciHigh, 2)}] · 95% prediction band
            </span>
          )}
        </>
      ) : null,
    ),
    <>Actual against fitted</>,
    <>Misses against the normal shape</>,
    <>Pass-through by regime, 95% intervals</>,
    ...(showRegime ? [<>Share of weekends per regime</>] : []),
  ];
  const onMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
    const px = e.clientX - r.left;
    const py = e.clientY - r.top;
    const tm = t0 + ((px - M.l) / (w - M.l - M.r)) * (t1 - t0);
    const pane = Math.max(0, boxes.findIndex((b) => py < b.top + b.height + gap / 2));
    setHover({ i: nearestIndex(rows, tm), pane });
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    const cur = hover?.i ?? rows.length - 1;
    setHover({ i: Math.max(0, Math.min(rows.length - 1, cur + (e.key === 'ArrowLeft' ? -1 : 1))), pane: hover?.pane ?? K });
  };
  const axisTicks = (() => {
    const n = Math.max(2, Math.min(7, Math.floor((w - M.l - M.r) / 120)));
    return Array.from({ length: n }, (_, k) => t0 + span * 0.02 + (k * span) / (n - 1));
  })();

  return (
    <div className={`mf-panes${fitContainer ? ' app-chart-primary' : ''}`} ref={ref} style={fitContainer ? undefined : { height: h + 6 }}>
      {w > 0 && (
        <div className="mf-rows">
        <svg
          width={w}
          height={h}
          role="img"
          tabIndex={0}
          aria-label={`${K + 3} linked panes for ${formatDay(row.date)}: ${reg?.label ?? 'regressor'} ${fmtX(reg ? row.x[reg.id] : null)}, actual ${fmtV(row.y)}, fitted ${fmtV(row.fitted)}. Use the arrow keys to move the crosshair.`}
          onMouseMove={onMove}
          onMouseLeave={() => setHover(null)}
          onKeyDown={(e) => {
            if (onPick && (e.key === 'Enter' || e.key === ' ') && hover) {
              e.preventDefault();
              onPick(rows[hover.i]);
              return;
            }
            onKey(e);
          }}
          onBlur={() => setHover(null)}
          onClick={onPick ? () => hover && onPick(rows[hover.i]) : undefined}
          style={onPick ? { cursor: 'pointer' } : undefined}
        >
          <title>{title}</title>
          {boxes.map((b, k) => (
            <g key={b.id}>
              <foreignObject x={M.l} y={b.top - titleH} width={w - M.l - M.r} height={titleH}>
                <div className="mf-pane-title">{titles[k]}</div>
              </foreignObject>
              <rect x={M.l} y={b.top} width={w - M.l - M.r} height={b.height} className="mf-pane-bg" />
              {spans.map((s, j) => (
                <rect key={j} x={Math.max(M.l, sx(s.from))} y={b.top} width={Math.max(0, Math.min(w - M.r, sx(s.to)) - Math.max(M.l, sx(s.from)))} height={b.height} className="mf-regime" />
              ))}
            </g>
          ))}

          {/* input panes: one per unit; series of the unit side by side in each slot (paired bars), stems when dense */}
          {inputs.map((g, gi) => {
            const s = ys.inputs[gi];
            const n = g.series.length;
            const slotW = mk.dense ? 1 : barW / n;
            return (
              <g key={gi}>
                {niceTicks(...dom.inputs[gi], 2).map((v) => (
                  <g key={v}>
                    <line x1={M.l} x2={w - M.r} y1={s(v)} y2={s(v)} className={v === 0 ? 'mf-zero' : 'mf-grid'} />
                    <text x={w - M.r + 6} y={s(v) + 3.5} className="mf-tick">
                      {fmtMove(v, g.unit, 0)}
                    </text>
                  </g>
                ))}
                {g.series.map((ser, j) => {
                  const off = mk.dense ? (j - (n - 1) / 2) * 1.5 : -barW / 2 + j * slotW;
                  return rows.map((r, i) => {
                    const v = valueOf(r, ser.key);
                    if (v == null || !Number.isFinite(v)) return null;
                    const x = mk.dense ? sx(t[i]) + off - 0.5 : sx(t[i]) + off + (n > 1 ? 0.5 : 0);
                    const bw = mk.dense ? 1 : Math.max(1, slotW - (n > 1 ? 1 : 0));
                    return (
                      <rect key={`${ser.key}${i}`} x={x} y={Math.min(s(0), s(v))} width={bw} height={Math.max(1, Math.abs(s(v) - s(0)))} rx={mk.dense ? 0 : 1.5} fill={ser.color} opacity={i === idx && hover ? 1 : mk.dense ? 0.8 : 0.85} />
                    );
                  });
                })}
              </g>
            );
          })}

          {/* pane 2: actual vs fitted with the prediction interval */}
          {(() => {
            const s = ys.fit;
            return (
              <g>
                {niceTicks(...dom.fit, 3).map((v) => (
                  <g key={v}>
                    <line x1={M.l} x2={w - M.r} y1={s(v)} y2={s(v)} className={v === 0 ? 'mf-zero' : 'mf-grid'} />
                    <text x={w - M.r + 6} y={s(v) + 3.5} className="mf-tick">
                      {fmtMove(v, unit, 0)}
                    </text>
                  </g>
                ))}
                <path d={band((r) => r.piLow, (r) => r.piHigh, s)} className="mf-pi" />
                <path d={path(rows.map((r, i) => [sx(t[i]), s(r.fitted)]))} className="mf-fit" />
                {rows.map((r, i) => (
                  <circle
                    key={i}
                    cx={sx(t[i])}
                    cy={s(r.y)}
                    r={i === idx && hover ? mk.dotR + 1.5 : mk.dotR}
                    fill={outsidePI(r) ? C.out : C.y}
                    opacity={mk.dotOpacity}
                    stroke={mk.dense ? 'none' : 'var(--panel)'}
                    strokeWidth={mk.dense ? 0 : 1.2}
                  />
                ))}
              </g>
            );
          })()}

          {/* values beyond a pane's range: a triangle at the edge, and the dates of up to three per pane */}
          {!fullRange &&
            [...inputs.map((g, gi) => ({ box: boxes[gi], d: dom.inputs[gi], vals: rows.map((r) => g.series.map((ser) => valueOf(r, ser.key)).find((v) => v != null && (v > dom.inputs[gi][1] || v < dom.inputs[gi][0])) ?? null) })), { box: boxes[K], d: dom.fit, vals: rows.map((r) => r.y) }].map(({ box, d, vals }, k) => {
              const hits = vals.flatMap((v, i) => (v != null && Number.isFinite(v) && (v > d[1] || v < d[0]) ? [{ i, up: v > d[1] }] : []));
              // Up to three labels, largest first, skipping any that would overlap one already placed on the same edge.
              const placed: { up: boolean; a: number; b: number }[] = [];
              const named = new Set<number>();
              for (const h of [...hits].sort((a, b) => Math.abs(vals[b.i]!) - Math.abs(vals[a.i]!))) {
                if (named.size >= 3) break;
                const x = sx(t[h.i]);
                const tw = textWidth(`${formatDay(rows[h.i].date, false)} · ${fmtMove(vals[h.i], k < K ? inputs[k].unit : unit)}`);
                const right = x + 7 + tw <= w - M.r;
                const ext = right ? { a: x + 7, b: x + 7 + tw } : { a: x - 7 - tw, b: x - 7 };
                if (placed.some((q) => q.up === h.up && ext.a < q.b + 8 && ext.b > q.a - 8)) continue;
                placed.push({ up: h.up, ...ext });
                named.add(h.i);
              }
              return (
                <g key={`edge${k}`} className="mf-edge">
                  {hits.map(({ i, up }) => {
                    const x = sx(t[i]);
                    const y0 = up ? box.top + 1 : box.top + box.height - 1;
                    const tri = up ? `M${x - 4},${y0 + 6}L${x + 4},${y0 + 6}L${x},${y0}Z` : `M${x - 4},${y0 - 6}L${x + 4},${y0 - 6}L${x},${y0}Z`;
                    const label = formatDay(rows[i].date, false);
                    const right = x + 7 + textWidth(label) <= w - M.r;
                    return (
                      <g key={i}>
                        <path d={tri} className="mf-edge-mark" />
                        {named.has(i) && (
                          <text x={right ? x + 7 : x - 7} y={up ? y0 + 20 : y0 - 10} className="mf-edge-label" textAnchor={right ? 'start' : 'end'}>
                            {label} · {fmtMove(vals[i], k < K ? inputs[k].unit : unit)}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </g>
              );
            })}

          {/* pane 3: standardized residuals */}
          {(() => {
            const s = ys.resid;
            return (
              <g>
                {[-2, 0, 2].map((v) => (
                  <g key={v}>
                    <line x1={M.l} x2={w - M.r} y1={s(v)} y2={s(v)} className={v === 0 ? 'mf-zero' : 'mf-limit'} />
                    <text x={w - M.r + 6} y={s(v) + 3.5} className="mf-tick">
                      {v === 0 ? '0' : `${v > 0 ? '+' : '−'}2σ`}
                    </text>
                  </g>
                ))}
                {rows.map((r, i) => {
                  if (r.stdResid == null) return null;
                  const out = outsideBand(r);
                  return (
                    <g key={i}>
                      <line x1={sx(t[i])} x2={sx(t[i])} y1={s(0)} y2={s(r.stdResid)} stroke={out ? C.out : C.resid} strokeWidth={mk.dense ? 1 : 1.5} opacity={mk.dense ? 0.8 : 1} />
                      {mk.stemDots && <circle cx={sx(t[i])} cy={s(r.stdResid)} r={2.6} fill={out ? C.out : C.resid} />}
                    </g>
                  );
                })}
                {/* At most the three largest misses outside ±2σ get a date, and no two labels overlap. */}
                {placeLabels(
                  largestOutliers(rows, (r) => r.stdResid, outsideBand).map((i) => {
                    const r = rows[i];
                    const text = formatDay(r.date, false);
                    const tw = textWidth(text);
                    const right = sx(t[i]) + 4 + tw <= w - M.r;
                    // Above a high point or below a low one, but always inside the plot, clear of the pane title.
                    const rb = boxes[K + 1];
                    const py = s(r.stdResid!);
                    const yy = Math.min(rb.top + rb.height - 2, Math.max(rb.top + 11, py + (r.stdResid! < 0 ? 12 : -4)));
                    return { key: i, x: right ? sx(t[i]) + 4 : sx(t[i]) - 4 - tw, y: yy - 10, w: tw, h: 12, text, anchor: (right ? 'start' : 'end') as 'start' | 'end', tx: right ? sx(t[i]) + 4 : sx(t[i]) - 4, ty: yy };
                  }),
                ).map((l) => (
                  <text key={l.key} x={l.tx} y={l.ty} className="mf-out-label" textAnchor={l.anchor}>
                    {l.text}
                  </text>
                ))}
              </g>
            );
          })()}

          {/* pane 4: rolling β */}
          {(() => {
            const s = ys.beta;
            const b = boxes[K + 2];
            const warmEnd = firstBeta < 0 ? t1 : firstBeta === 0 ? t0 : (t[firstBeta - 1] + t[firstBeta]) / 2;
            // Labels: "full sample" first; "warm-up" takes the first of three heights that clears it, or is left out
            // (the shaded region still shows the warm-up). Never one label over another.
            const fullText = slope ? `full sample ${signed(slope.estimate, 2)}` : '';
            const fullY = slope ? (s(slope.estimate) - b.top < 14 ? s(slope.estimate) + 12 : s(slope.estimate) - 4) : 0;
            const fullBox = slope ? [{ key: 'full', x: M.l + 6, y: fullY - 10, w: textWidth(fullText), h: 12 }] : [];
            const warmText = firstBeta < 0 ? `warm-up: the window is longer than the ${rows.length} rows here` : 'warm-up';
            const warmX = (M.l + Math.min(w - M.r, sx(warmEnd))) / 2;
            const warmY = [b.top + b.height / 2 + 4, b.top + 14, b.top + b.height - 6].find(
              (yy) => !collides({ x: warmX - textWidth(warmText) / 2, y: yy - 10, w: textWidth(warmText), h: 12 }, fullBox),
            );
            return (
              <g>
                {niceTicks(...dom.beta, 2).map((v) => (
                  <g key={v}>
                    <line x1={M.l} x2={w - M.r} y1={s(v)} y2={s(v)} className={v === 0 ? 'mf-zero' : 'mf-grid'} />
                    <text x={w - M.r + 6} y={s(v) + 3.5} className="mf-tick">
                      {fmtNum(v, Math.abs(v) < 10 ? 1 : 0)}
                    </text>
                  </g>
                ))}
                {warmEnd > t0 && (
                  <>
                    <rect x={M.l} y={b.top} width={Math.max(0, Math.min(w - M.r, sx(warmEnd)) - M.l)} height={b.height} className="mf-warm" />
                    {warmY != null && (
                      <text x={warmX} y={warmY} className="mf-tick" textAnchor="middle">
                        {warmText}
                      </text>
                    )}
                  </>
                )}
                <path d={band((r) => r.rollingLow, (r) => r.rollingHigh, s)} className="mf-beta-band" />
                <path
                  d={path(rows.flatMap((r, i) => (r.rollingBeta != null ? [[sx(t[i]), s(r.rollingBeta)] as [number, number]] : [])))}
                  className="mf-beta"
                />
                {slope && (
                  <>
                    <line x1={M.l} x2={w - M.r} y1={s(slope.estimate)} y2={s(slope.estimate)} className="mf-ref" />
                    <text x={M.l + 6} y={fullY} className="mf-tick">
                      {fullText}
                    </text>
                  </>
                )}
              </g>
            );
          })()}

          {/* row 5: each weekend's market regime, from the per-regime fits */}
          {showRegime &&
            (() => {
              const rb = boxes[K + 3];
              if (!regimesKnown) return null;
              const slot = (w - M.l - M.r) / Math.max(1, rows.length);
              return (
                <g>
                  {rows.map((r, i) => (
                    <rect
                      key={i}
                      x={sx(t[i]) - Math.max(1, slot * 0.35)}
                      y={rb.top + (r.regime === 'stressed' ? 8 : r.regime === 'calm' ? rb.height * 0.55 : rb.height * 0.32)}
                      width={Math.max(1.5, slot * 0.7)}
                      height={r.regime === 'stressed' ? rb.height * 0.22 : rb.height * 0.22}
                      rx={1.5}
                      fill={r.regime === 'stressed' ? C.out : r.regime === 'calm' ? C.fit : V4.grey}
                      opacity={i === idx && hover ? 1 : 0.8}
                    />
                  ))}
                  {(stressedKnown ? (['stressed', 'normal', 'calm'] as const) : (['', 'other', 'calm'] as const)).map((k, j) =>
                    k ? (
                      <text key={k} x={w - M.r + 6} y={rb.top + [8, rb.height * 0.32, rb.height * 0.55][j] + rb.height * 0.11 + 3.5} className="mf-tick">
                        {k}
                      </text>
                    ) : null,
                  )}
                </g>
              );
            })()}

          {/* macro releases (GET /events), each at the bar that holds it */}
          {events && eventsOn && eventsOn.size > 0 && (
            <SvgEventMarks items={placeEvents(events, eventsOn, t)} x={sx} top={boxes[0].top} bottom={boxes[boxes.length - 1].top + boxes[boxes.length - 1].height} />
          )}

          {/* the detected structural break, across every pane */}
          {breakAt &&
            (() => {
              const tb = Date.parse(breakAt.date);
              if (!(tb >= t0 && tb <= t1)) return null;
              const bx = sx(tb);
              const label = `break ${formatDay(breakAt.date, false)}${breakAt.p != null ? ` · p ${fmtP(breakAt.p)}` : ''}`;
              const right = bx + 4 + textWidth(label) <= w - M.r;
              return (
                <g aria-hidden="true">
                  {boxes.map((b) => (
                    <line key={b.id} x1={bx} x2={bx} y1={b.top} y2={b.top + b.height} className="mf-break" />
                  ))}
                  <text x={right ? bx + 4 : bx - 4} y={boxes[0].top + 10} className="mf-break-label" textAnchor={right ? 'start' : 'end'}>
                    {label}
                  </text>
                </g>
              );
            })()}

          {/* weekends the API flags as influential */}
          {influential.map((d) => {
            const row = p.series.find((r) => r.date.slice(0, 10) === d);
            const tb = row ? Date.parse(row.date) : NaN;
            if (!(tb >= t0 && tb <= t1)) return null;
            const bx = sx(tb);
            const label = `influential ${formatDay(d, false)}`;
            const right = bx + 4 + textWidth(label) <= w - M.r;
            const last = boxes[boxes.length - 1];
            return (
              <g key={d} aria-hidden="true">
                {boxes.map((b) => (
                  <line key={b.id} x1={bx} x2={bx} y1={b.top} y2={b.top + b.height} className="mf-infl" />
                ))}
                <text x={right ? bx + 4 : bx - 4} y={last.top + last.height - 4} className="mf-infl-label" textAnchor={right ? 'start' : 'end'}>
                  {label}
                </text>
              </g>
            );
          })}

          {/* time axis and crosshair */}
          {axisTicks.map((tm, k) => (
            <text key={k} x={sx(tm)} y={h - 6} className="mf-tick" textAnchor={k === 0 ? 'start' : k === axisTicks.length - 1 ? 'end' : 'middle'}>
              {formatDay(new Date(tm).toISOString(), k === 0)}
            </text>
          ))}
          {hover != null &&
            boxes.map((b, k) =>
              crossPanes(k) ? <line key={k} x1={sx(t[idx])} x2={sx(t[idx])} y1={b.top} y2={b.top + b.height} className="mf-cross" /> : null,
            )}
          {hover && (
            <g>
              <rect x={sx(t[idx]) - 44} y={h - 19} width={88} height={16} rx={3} className="mf-cross-tag" />
              <text x={sx(t[idx])} y={h - 7} className="mf-cross-text" textAnchor="middle">
                {new Date(t[idx]).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' })}
              </text>
            </g>
          )}
        </svg>
        {split && cw > 0 && (
          <svg width={cw} height={h} className="mf-companions" role="img" aria-label="Companion charts: pass-through fit, actual against fitted, misses against the normal shape, pass-through by regime">
            {boxes.map((b, k) =>
              cTitles[k] ? (
                <foreignObject key={b.id} x={0} y={b.top - titleH} width={cw} height={titleH}>
                  <div className="mf-pane-title">{cTitles[k]}</div>
                </foreignObject>
              ) : null,
            )}
            {(() => {
              const bx = (k: number) => ({ x: 0, top: boxes[k].top, width: cw, height: boxes[k].height });
              const hi = hover ? idx : null;
              return (
                <>
                  {reg && inputs.length > 0 && <PassThrough b={bx(0)} p={{ ...p, series: rows }} xKey={xKey} xName={termLabel(reg.label)} ux={xUnit} uy={unit} idx={hi} />}
                  <ActualVsFitted b={bx(K)} p={{ ...p, series: rows }} uy={unit} idx={hi} />
                  <ResidualHistogram b={bx(K + 1)} p={{ ...p, series: rows }} idx={hi} />
                  {fits && reg ? <RegimeBetas b={bx(K + 2)} all={p} fits={fits} xKey={xKey} /> : <Note b={bx(K + 2)}>{reg ? 'Pass-through by regime is fitted for the Weekend gap model, where each weekend carries a calm or stressed label. For this model, the rolling β on the left shows how the slope moves over time.' : 'Pass-through by regime needs a model with a driver.'}</Note>}
                  {showRegime && fits && <RegimeShare b={bx(K + 3)} total={p.fit.n} fits={fits} />}
                </>
              );
            })()}
          </svg>
        )}
        </div>
      )}
    </div>
  );
}

function regimeError(fits: Record<'calm' | 'stressed', RegimeFit>): string {
  return regimeReason(fits.calm.status === 'error' ? fits.calm.error : fits.stressed.status === 'error' ? fits.stressed.error : '');
}

// ---------- diagnostic row ----------

/** Dots in the small cards: the design's sparse size scaled to the card, smaller when dense. */
const cardDot = (n: number) => (marks(n).dense ? 1.2 : 2.4);
/** Card plot size in user units, close to its drawn size in the 200px cards so text keeps its 11px. */
const CARD_W = 180;
const CARD_H = 162;

function MiniCard({ title, stat, pass, children, label }: { title: string; stat: string; pass: boolean | null; children: ReactNode; label: string }) {
  return (
    <figure className="mf-card">
      <figcaption>
        <span>
          <Terms text={title} />
        </span>
        <span className={pass == null ? 'dim' : pass ? 'mf-pass' : 'mf-fail'}>{stat}</span>
      </figcaption>
      <svg viewBox={`0 0 ${CARD_W} ${CARD_H}`} preserveAspectRatio="xMidYMid meet" role="img" aria-label={label}>
        {children}
      </svg>
    </figure>
  );
}

export function DiagnosticRow({ p, unit, extended = false }: { p: ModelPayload; unit: Unit; extended?: boolean }) {
  const W = CARD_W;
  const H = CARD_H;
  const m = { l: 22, r: 8, t: 8, b: 22 };
  const sxF = (lo: number, hi: number) => (v: number) => m.l + ((v - lo) / (hi - lo || 1)) * (W - m.l - m.r);
  const syF = (lo: number, hi: number) => (v: number) => H - m.b - ((v - lo) / (hi - lo || 1)) * (H - m.t - m.b);
  const pTxt = (id: string) => {
    const d = diagnostic(p, id);
    return { text: d?.p != null ? `p ${fmtP(d.p)}` : '—', pass: d?.pass ?? null };
  };

  // Q-Q
  const qq = p.qq;
  const qd = extent([...qq.flatMap((q) => [q.theoretical, q.sample]), -2, 2], 0.05);
  const qx = sxF(...qd);
  const qy = syF(...qd);
  // ACF (lag 0 is always 1: left out)
  const acf = p.acf.filter((a) => a.lag > 0);
  const ad = extent([...acf.map((a) => a.value), p.acfBound, -p.acfBound], 0.1);
  const ax = (lag: number) => m.l + ((lag - 0.5) / Math.max(1, acf.length)) * (W - m.l - m.r);
  const ay = syF(...ad);
  // residual vs fitted
  const rv = p.series.filter((r) => r.stdResid != null);
  const fd = extent(rv.map((r) => r.fitted));
  const rd = extent([...rv.map((r) => r.stdResid!), -2.5, 2.5], 0.05);
  const fx = sxF(...fd);
  const fy = syF(...rd);
  // placebo histogram
  const sh = p.placebo.shuffled;
  const pd = extent([...sh, p.placebo.observed], 0.05);
  const bins = 12;
  const counts = Array.from({ length: bins }, () => 0);
  for (const v of sh) counts[Math.min(bins - 1, Math.floor(((v - pd[0]) / (pd[1] - pd[0])) * bins))]++;
  const maxC = Math.max(1, ...counts);
  const px = sxF(...pd);
  const bw = (W - m.l - m.r) / bins;
  const placeboD = diagnostic(p, 'placebo');
  // Break statistic: the API's best single break (Bai–Perron), on the outcome over time.
  const bp = diagnostic(p, 'bai_perron');
  const bpDate = bp?.detail.match(/(\d{4}-\d{2}-\d{2}T[\d:.]+(?:Z|[+-]\d{2}:\d{2}))/)?.[1] ?? null;
  const tt = p.series.map((r) => Date.parse(r.date));
  const td: [number, number] = tt.length ? [tt[0], tt[tt.length - 1] || tt[0] + 1] : [0, 1];
  const tx = sxF(...td);
  const yd = extent(p.series.map((r) => r.y), 0.05);
  const yy = syF(...yd);
  // Coefficient stability: the API's rolling β and its interval, against the full-sample β.
  const reg = firstRegressor(p);
  const slope = p.coefficients.find((c) => c.term === reg?.id);
  const rb = p.series.map((r, i) => ({ t: tt[i], b: r.rollingBeta, lo: r.rollingLow, hi: r.rollingHigh })).filter((r): r is { t: number; b: number; lo: number; hi: number } => r.b != null && r.lo != null && r.hi != null);
  const bd = extent([...rb.flatMap((r) => [r.lo, r.hi]), slope?.estimate ?? 0], 0.08);
  const by = syF(...bd);
  const bandPath = rb.length > 1 ? `${rb.map((r, i) => `${i ? 'L' : 'M'}${tx(r.t).toFixed(1)},${by(r.hi).toFixed(1)}`).join('')}${rb.slice().reverse().map((r) => `L${tx(r.t).toFixed(1)},${by(r.lo).toFixed(1)}`).join('')}Z` : '';

  return (
    <div className={extended ? 'mf-diag mf-diag-6' : 'mf-diag'}>
      <MiniCard title="Normal shape" stat={pTxt('jarque_bera').text} pass={pTxt('jarque_bera').pass} label="Standardized misses against normal quantiles">
        <line x1={qx(qd[0])} y1={qy(qd[0])} x2={qx(qd[1])} y2={qy(qd[1])} className="mf-ref" />
        {qq.map((q, i) => (
          <circle key={i} cx={qx(q.theoretical)} cy={qy(q.sample)} r={cardDot(qq.length)} opacity={marks(qq.length).dotOpacity} fill={C.resid} />
        ))}
        <text x={W / 2} y={H - 4} className="mf-tick" textAnchor="middle">
          expected under normal
        </text>
      </MiniCard>
      <MiniCard title="Leftover pattern" stat={pTxt('ljung_box').text} pass={pTxt('ljung_box').pass} label="Correlation of misses with earlier misses, with 95% bounds">
        <rect x={m.l} y={ay(p.acfBound)} width={W - m.l - m.r} height={Math.max(0, ay(-p.acfBound) - ay(p.acfBound))} className="mf-acf-band" />
        <line x1={m.l} x2={W - m.r} y1={ay(0)} y2={ay(0)} className="mf-zero" />
        {acf.map((a) => (
          <rect
            key={a.lag}
            x={ax(a.lag) - 3}
            y={Math.min(ay(0), ay(a.value))}
            width={6}
            height={Math.max(1, Math.abs(ay(a.value) - ay(0)))}
            fill={Math.abs(a.value) > p.acfBound ? C.out : C.resid}
            rx={1}
          />
        ))}
        {acf
          .filter((a) => a.lag === 1 || a.lag % Math.max(1, Math.ceil(acf.length / 6)) === 0)
          .map((a) => (
            <text key={a.lag} x={ax(a.lag)} y={H - 6} className="mf-tick" textAnchor="middle">
              {a.lag}
            </text>
          ))}
      </MiniCard>
      <MiniCard title="Misses vs fitted" stat={pTxt('breusch_pagan').text} pass={pTxt('breusch_pagan').pass} label="Standardized misses against fitted values">
        {[-2, 2].map((v) => (
          <line key={v} x1={m.l} x2={W - m.r} y1={fy(v)} y2={fy(v)} className="mf-limit" />
        ))}
        <line x1={m.l} x2={W - m.r} y1={fy(0)} y2={fy(0)} className="mf-zero" />
        {rv.map((r, i) => (
          <circle key={i} cx={fx(r.fitted)} cy={fy(r.stdResid!)} r={cardDot(rv.length)} opacity={marks(rv.length).dotOpacity} fill={outsideBand(r) ? C.out : r.regime === 'stressed' ? C.y : C.x} />
        ))}
        <text x={W / 2} y={H - 4} className="mf-tick" textAnchor="middle">
          fitted{UNIT_SUFFIX[unit] ? `, ${UNIT_SUFFIX[unit]}` : ''}
        </text>
      </MiniCard>
      <MiniCard title="Shuffled timing" stat={placeboD?.p != null ? `p ${fmtP(placeboD.p)}` : `p ${fmtP(p.placebo.p)}`} pass={placeboD?.pass ?? null} label={`Fit under ${sh.length} shuffles of the timing, with the real fit`}>
        {counts.map((c, i) => (
          <rect key={i} x={m.l + i * bw + 1} y={H - m.b - (c / maxC) * (H - m.t - m.b - 10)} width={Math.max(1, bw - 2)} height={(c / maxC) * (H - m.t - m.b - 10)} fill={C.resid} rx={1} />
        ))}
        <line x1={px(p.placebo.observed)} x2={px(p.placebo.observed)} y1={m.t} y2={H - m.b} stroke={C.fit} strokeWidth={2} />
        <text x={Math.min(W - m.r - 2, px(p.placebo.observed) - 3)} y={m.t + 8} className="mf-tick mf-real" textAnchor="end">
          real {fmtNum(p.placebo.observed, 2)}
        </text>
        <text x={W / 2} y={H - 4} className="mf-tick" textAnchor="middle">
          fit with shuffled timing ({sh.length})
        </text>
      </MiniCard>
      {extended && bp && (
        <MiniCard title="Break statistic" stat={bp.p != null ? `p ${fmtP(bp.p)}` : '—'} pass={bp.pass} label={`Outcome over time with the best single break${bpDate ? ` on ${formatDay(bpDate, false)}` : ''}`}>
          {bpDate && Date.parse(bpDate) >= td[0] && (
            <rect x={tx(Date.parse(bpDate))} y={m.t} width={Math.max(0, W - m.r - tx(Date.parse(bpDate)))} height={H - m.t - m.b} className="mf-after-break" />
          )}
          <line x1={m.l} x2={W - m.r} y1={yy(0)} y2={yy(0)} className="mf-zero" />
          {p.series.map((r, i) => (
            <line key={i} x1={tx(tt[i])} x2={tx(tt[i])} y1={yy(0)} y2={yy(r.y)} stroke={C.resid} strokeWidth={1.2} />
          ))}
          {bpDate && <line x1={tx(Date.parse(bpDate))} x2={tx(Date.parse(bpDate))} y1={m.t} y2={H - m.b} className="mf-break" />}
          <text x={W / 2} y={H - 4} className="mf-tick" textAnchor="middle">
            {bpDate ? `break ${formatDay(bpDate, false)} · stat ${fmtNum(bp.stat, 2)}` : `stat ${fmtNum(bp.stat, 2)}`}
          </text>
        </MiniCard>
      )}
      {extended && rb.length > 1 && (
        <MiniCard title="Coefficient stability" stat={slope ? `β ${signed(slope.estimate, 2)}` : '—'} pass={null} label="Rolling β with its 95% interval against the full-sample β">
          <path d={bandPath} className="mf-beta-band" />
          <path d={rb.map((r, i) => `${i ? 'L' : 'M'}${tx(r.t).toFixed(1)},${by(r.b).toFixed(1)}`).join('')} className="mf-beta" />
          {slope && <line x1={m.l} x2={W - m.r} y1={by(slope.estimate)} y2={by(slope.estimate)} className="mf-ref" />}
          {niceTicks(...bd, 2).map((v) => (
            <text key={v} x={m.l - 3} y={by(v) + 3.5} className="mf-tick" textAnchor="end">
              {fmtNum(v, 1)}
            </text>
          ))}
          <text x={W / 2} y={H - 4} className="mf-tick" textAnchor="middle">
            rolling β, {rb.length} windows
          </text>
        </MiniCard>
      )}
    </div>
  );
}

export function DataTable({ p, u }: { p: ModelPayload; u: Units }) {
  const unit = u.y;
  return (
    <div className="mf-table-wrap">
      <table className="mt mf-table">
        <thead>
          <tr>
            <th scope="col">Date</th>
            <th scope="col">Regime</th>
            <th scope="col" className="n">
              {p.spec.y}
            </th>
            {p.spec.terms.map((t) => (
              <th key={t.id} scope="col" className="n">
                {termLabel(t.label)}
              </th>
            ))}
            <th scope="col" className="n">
              Fitted
            </th>
            <th scope="col" className="n">
              95% interval
            </th>
            <th scope="col" className="n">
              Miss, σ
            </th>
          </tr>
        </thead>
        <tbody>
          {p.series.map((r) => (
            <tr key={r.date} className={outsidePI(r) ? 'mf-row-out' : undefined}>
              <th scope="row">{formatDay(r.date)}</th>
              <td className="dim2">{r.regime ?? '—'}</td>
              <td className="n">{fmtMove(r.y, unit)}</td>
              {p.spec.terms.map((t) => (
                <td key={t.id} className="n">
                  {t.role === 'regressor' ? fmtMove(r.x[t.id], u.x(t.id)) : fmtNum(r.x[t.id], 3)}
                </td>
              ))}
              <td className="n">{fmtMove(r.fitted, unit)}</td>
              <td className="n">
                {fmtMove(r.piLow, unit)} to {fmtMove(r.piHigh, unit)}
              </td>
              <td className="n">{r.stdResid != null ? signed(r.stdResid, 2) : '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

// ---------- right rail ----------

export function ModelRail({ result, name, sample, onInspect }: { result: StudyResult; name: string; sample: boolean; onInspect: () => void }) {
  const p = result.payload as ModelPayload;
  const eq = equation(p);
  const v = result.verdict ? VERDICT[result.verdict] : null;
  const [copied, setCopied] = useState(false);
  const exportCsv = () => {
    const blob = new Blob([modelCsv(p)], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `lattice-model-${result.params.y ?? 'fit'}.csv`;
    a.click();
    URL.revokeObjectURL(a.href);
  };
  return (
    <aside className="mr" aria-label="Model summary">
      <div className="mr-head">
        <div>
          <h2>
            {name} {sample && <span className="tag-sample">sample</span>}
          </h2>
          <p>{estimatorWords(p)}</p>
        </div>
        {v && <span className={`pill ${v.tone === 'pos' ? 'pill-sig' : v.tone === 'warn' ? 'pill-warn' : 'pill-ns'}`}>{v.label}</span>}
      </div>
      <div className="mr-eq" aria-label="Model equation">
        <i>{eq.y}</i> = <i>α</i>
        {eq.parts.map((x) => (
          <span key={x.symbol}>
            {' '}
            + <i className="mr-sym">{x.symbol}</i>·{x.interaction ? `(${x.name})` : x.name}
          </span>
        ))}{' '}
        + <i>error</i>
      </div>

      <section>
        <h3>Coefficients</h3>
        <CoefficientsTable result={result} />
      </section>
      <section>
        <h3>Fit</h3>
        <FitSummary result={result} />
      </section>
      <section>
        <h3>Diagnostics and robustness</h3>
        <DiagnosticsTable p={p} />
      </section>
      <section>
        <h3>Model comparison</h3>
        <ComparisonTable p={p} />
      </section>
      <div className="mr-actions">
        <button
          type="button"
          className="wb-ctl"
          disabled={!result.pythonSnippet}
          onClick={() => {
            if (!result.pythonSnippet) return;
            void navigator.clipboard?.writeText(result.pythonSnippet).then(() => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            });
          }}
        >
          {copied ? 'Copied' : 'Copy as Python'}
        </button>
        <button type="button" className="wb-ctl" onClick={exportCsv}>
          Export CSV
        </button>
        <button type="button" className="wb-ctl" onClick={onInspect}>
          How this was computed
        </button>
      </div>
    </aside>
  );
}


// ---------- tables, shared by the rail and the v4 details tabs ----------

export function CoefficientsTable({ result }: { result: StudyResult }) {
  const p = result.payload as ModelPayload;
  const qOf = (label: string) => result.stats.find((s) => s.name === label)?.q ?? null;
  return (
    <>
    <table className="mt mr-table">
      <thead>
        <tr>
          <th scope="col" style={{ width: '24%' }}>
            Term
          </th>
          <th scope="col" className="n" style={{ width: '14%' }}>
            Est.
          </th>
          <th scope="col" className="n mr-opt" style={{ width: '12%' }}>
            SE
          </th>
          <th scope="col" className="n mr-opt" style={{ width: '11%' }}>
            t
          </th>
          <th scope="col" className="n" style={{ width: '14%' }}>
            p
          </th>
          <th scope="col" className="n" style={{ width: '24%' }}>
            95% CI
          </th>
        </tr>
      </thead>
      <tbody>
        {p.coefficients.map((c, i) => {
          const q = qOf(c.label);
          const sig = c.term !== 'intercept' && (q ?? c.p) < 0.05;
          return (
            <tr key={c.term}>
              <th scope="row" title={c.label}>
                <i className="mr-sym">{symbolOf(i)}</i> {c.term === 'intercept' ? 'constant' : termLabel(c.label)}
              </th>
              <td className="n">{signed(c.estimate)}</td>
              <td className="n mr-opt">{fmtNum(c.se, 3)}</td>
              <td className="n mr-opt">{fmtNum(c.t, 2)}</td>
              <td className={`n${sig ? ' mr-sig' : ''}`} title={q != null ? `q ${fmtP(q)} after adjusting for the other slopes` : undefined}>
                {fmtP(c.p)}
              </td>
              <td className="n dim2">
                [{signed(c.ciLow, 2)}, {signed(c.ciHigh, 2)}]
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
    <p className="mr-note">{p.finding}</p>
  
    </>
  );
}

export function FitSummary({ result }: { result: StudyResult }) {
  const p = result.payload as ModelPayload;
  const unit = modelUnits(result).y;
  return (
    <div className="mr-fit">
      <div>
        <span>Rows</span>
        <b>{p.fit.n}</b>
      </div>
      <div>
        <span>R²</span>
        <b>{p.fit.r2.toFixed(3)}</b>
      </div>
      <div>
        <span>Adjusted R²</span>
        <b>{p.fit.adjR2.toFixed(3)}</b>
      </div>
      <div title="The typical size of a miss">
        <span>Typical miss</span>
        <b>{fmtMove(p.fit.sigma, unit).replace('+', '')}</b>
      </div>
      <div title="Lower is better; compare only models fitted on the same rows">
        <span>AIC</span>
        <b>{p.fit.aic.toFixed(1)}</b>
      </div>
      <div title="Like AIC, with a larger penalty per term">
        <span>BIC</span>
        <b>{p.fit.bic.toFixed(1)}</b>
      </div>
    </div>
  
  );
}

export function DiagnosticsTable({ p }: { p: ModelPayload }) {
  return (
    <table className="mt mr-table mr-diag">
      <colgroup>
        <col style={{ width: '52%' }} />
        <col />
        <col />
        <col style={{ width: '22%' }} />
      </colgroup>
      <thead>
        <tr>
          <th scope="col">Check</th>
          <th scope="col" className="n">
            Stat.
          </th>
          <th scope="col" className="n">
            p
          </th>
          <th scope="col" className="n">
            Result
          </th>
        </tr>
      </thead>
      <tbody>
        {p.diagnostics.map((d) => {
          const words = checkWords(d);
          const res = checkResult(d);
          return (
            <tr key={d.id}>
              <th scope="row">
                {words.name}
                {words.asks && <small>{words.asks}</small>}
              </th>
              <td className="n">{checkStat(d, p)}</td>
              <td className="n">{d.p != null ? fmtP(d.p) : '—'}</td>
              <td className="n">
                <span className={`pill pill-${res.tone}`}>{res.text}</span>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  
  );
}

export function ComparisonTable({ p }: { p: ModelPayload }) {
  const note = comparisonNote(p);
  return (
    <>
    <table className="mt mr-table">
      <colgroup>
        <col style={{ width: '46%' }} />
        <col />
        <col />
        <col />
      </colgroup>
      <thead>
        <tr>
          <th scope="col">Model</th>
          <th scope="col" className="n">
            R²
          </th>
          <th scope="col" className="n">
            AIC
          </th>
          <th scope="col" className="n">
            ΔAIC
          </th>
        </tr>
      </thead>
      <tbody>
        {p.comparison.map((c) => (
          <tr key={c.model} className={c.deltaAic === 0 ? 'mr-best' : undefined}>
            <th scope="row" title={c.terms.length ? c.terms.map((id) => termLabel(p.spec.terms.find((t) => t.id === id)?.label ?? id)).join(' + ') : 'No terms'}>
              {c.model}
            </th>
            <td className="n">{c.r2.toFixed(3)}</td>
            <td className="n">{c.aic.toFixed(1)}</td>
            <td className="n">{`+${c.deltaAic.toFixed(2)}`}</td>
          </tr>
        ))}
      </tbody>
    </table>
    {note && <p className="mr-note">{note}</p>}
  
    </>
  );
}
