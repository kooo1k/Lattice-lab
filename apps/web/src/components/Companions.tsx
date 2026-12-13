'use client';

// Companion charts for the linked panes (v4 design, docs/design/v4/workstation-figma.png): each time-series row has
// a chart on its right, about a third of the width. Every mark is an API number: the model's rows, its fitted values
// and prediction intervals, and the separate per-regime fits. Nothing here estimates anything; the histogram only
// counts the API's standardized misses into bins and the normal curve is the fixed reference shape.
import type { ModelPayload, StudyResult } from '@contracts';
import type { ReactNode } from 'react';
import { fmtNum } from '@/lib/format';
import { fmtMove, outsidePI, signed, type Unit } from '@/lib/modelFit';
import { marks } from '@/lib/density';
import { V4 } from '@/lib/theme';

export interface Box {
  x: number;
  top: number;
  width: number;
  height: number;
}

const M = { l: 34, r: 16, t: 6, b: 20 };

const ext = (vals: number[], pad = 0.08): [number, number] => {
  const v = vals.filter(Number.isFinite);
  if (!v.length) return [-1, 1];
  let lo = Math.min(...v);
  let hi = Math.max(...v);
  if (lo === hi) [lo, hi] = [lo - 1, hi + 1];
  const d = (hi - lo) * pad;
  return [lo - d, hi + d];
};

function ticks(lo: number, hi: number, n = 3): number[] {
  const raw = (hi - lo) / n;
  const p = Math.pow(10, Math.floor(Math.log10(raw)));
  const m = raw / p;
  const step = (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-12; v += step) out.push(Math.round(v / step) * step);
  return out;
}

/** A plot area inside a row's box, with linear scales. */
function frame(b: Box, dx: [number, number], dy: [number, number]) {
  const x0 = b.x + M.l;
  const x1 = b.x + b.width - M.r;
  const y0 = b.top + M.t;
  const y1 = b.top + b.height - M.b;
  return {
    x0,
    x1,
    y0,
    y1,
    sx: (v: number) => x0 + ((v - dx[0]) / (dx[1] - dx[0])) * (x1 - x0),
    sy: (v: number) => y1 - ((v - dy[0]) / (dy[1] - dy[0])) * (y1 - y0),
  };
}

function Axes({ f, dx, dy, fx, fy, xLabel }: { f: ReturnType<typeof frame>; dx: [number, number]; dy: [number, number]; fx: (v: number) => string; fy: (v: number) => string; xLabel?: string }) {
  return (
    <g>
      {ticks(...dy, 2).map((v) => (
        <g key={`y${v}`}>
          <line x1={f.x0} x2={f.x1} y1={f.sy(v)} y2={f.sy(v)} className={v === 0 ? 'mf-zero' : 'mf-grid'} />
          <text x={f.x0 - 4} y={f.sy(v) + 3.5} className="mf-tick" textAnchor="end">
            {fy(v)}
          </text>
        </g>
      ))}
      {ticks(...dx, 2).map((v) => (
        <g key={`x${v}`}>
          <line x1={f.sx(v)} x2={f.sx(v)} y1={f.y0} y2={f.y1} className={v === 0 ? 'mf-zero' : 'mf-grid'} />
          <text x={f.sx(v)} y={f.y1 + 12} className="mf-tick" textAnchor="middle">
            {fx(v)}
          </text>
        </g>
      ))}
      {xLabel && (
        <text x={f.x1} y={f.y1 - 4} className="mf-tick" textAnchor="end">
          {xLabel}
        </text>
      )}
    </g>
  );
}

/** Row 1: the pass-through. Each weekend as a dot (driver against outcome), the API's fitted line and its 95%
 * prediction band through the same points, and the full pass-through reference (outcome = driver). */
export function PassThrough({ b, p, xKey, xName, ux, uy, idx }: { b: Box; p: ModelPayload; xKey: string; xName: string; ux: Unit; uy: Unit; idx: number | null }) {
  const rows = p.series.filter((r) => Number.isFinite(r.x[xKey]));
  if (rows.length < 2) return <Note b={b}>No paired values to plot.</Note>;
  const xs = rows.map((r) => r.x[xKey]);
  const dx = ext(xs);
  const dy = ext(rows.flatMap((r) => [r.y, r.piLow, r.piHigh]));
  const f = frame(b, dx, dy);
  const sorted = [...rows].sort((a, c) => a.x[xKey] - c.x[xKey]);
  const band =
    sorted.map((r, i) => `${i ? 'L' : 'M'}${f.sx(r.x[xKey]).toFixed(1)},${f.sy(r.piHigh).toFixed(1)}`).join('') +
    sorted
      .slice()
      .reverse()
      .map((r) => `L${f.sx(r.x[xKey]).toFixed(1)},${f.sy(r.piLow).toFixed(1)}`)
      .join('') +
    'Z';
  const line = sorted.map((r, i) => `${i ? 'L' : 'M'}${f.sx(r.x[xKey]).toFixed(1)},${f.sy(r.fitted).toFixed(1)}`).join('');
  const mk = marks(rows.length);
  const lo = Math.max(dx[0], dy[0]);
  const hi = Math.min(dx[1], dy[1]);
  const hov = idx != null ? p.series[idx] : null;
  return (
    <g>
      <Axes f={f} dx={dx} dy={dy} fx={(v) => fmtMove(v, ux, 0)} fy={(v) => fmtMove(v, uy, 0)} xLabel={`${xName} →`} />
      <path d={band} fill={V4.band} opacity={0.85} />
      {hi > lo && <line x1={f.sx(lo)} y1={f.sy(lo)} x2={f.sx(hi)} y2={f.sy(hi)} stroke={V4.axis} strokeDasharray="4 4" />}
      {hi > lo && (
        <text x={f.sx(hi) - 2} y={f.sy(hi) + 11} className="mf-tick" textAnchor="end">
          full pass-through
        </text>
      )}
      <path d={line} fill="none" stroke={V4.fit} strokeWidth={1.8} />
      {rows.map((r, i) => {
        const out = outsidePI(r);
        return (
          <circle
            key={i}
            cx={f.sx(r.x[xKey])}
            cy={f.sy(r.y)}
            r={out ? mk.dotR + 0.6 : Math.min(mk.dotR, 2.6)}
            fill={out ? V4.surface : V4.observedStroke}
            stroke={out ? V4.copper : V4.observedStroke}
            strokeWidth={out ? 1.4 : 0}
            opacity={mk.dotOpacity}
          />
        );
      })}
      {hov && Number.isFinite(hov.x[xKey]) && <circle cx={f.sx(hov.x[xKey])} cy={f.sy(hov.y)} r={5} fill="none" stroke={V4.crosshair} strokeWidth={1.5} />}
    </g>
  );
}

/** Row 2: actual against fitted, with the line where they agree. */
export function ActualVsFitted({ b, p, uy, idx }: { b: Box; p: ModelPayload; uy: Unit; idx: number | null }) {
  const rows = p.series;
  const d = ext(rows.flatMap((r) => [r.y, r.fitted]));
  const f = frame(b, d, d);
  const mk = marks(rows.length);
  const hov = idx != null ? rows[idx] : null;
  return (
    <g>
      <Axes f={f} dx={d} dy={d} fx={(v) => fmtMove(v, uy, 0)} fy={(v) => fmtMove(v, uy, 0)} xLabel="fitted →" />
      <line x1={f.sx(d[0])} y1={f.sy(d[0])} x2={f.sx(d[1])} y2={f.sy(d[1])} stroke={V4.axis} strokeDasharray="4 4" />
      {rows.map((r, i) => (
        <circle key={i} cx={f.sx(r.fitted)} cy={f.sy(r.y)} r={Math.min(mk.dotR, 2.6)} fill={outsidePI(r) ? V4.copper : V4.outcome} opacity={mk.dotOpacity * 0.9} />
      ))}
      {hov && <circle cx={f.sx(hov.fitted)} cy={f.sy(hov.y)} r={5} fill="none" stroke={V4.crosshair} strokeWidth={1.5} />}
    </g>
  );
}

const normalPdf = (z: number) => Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI);

/** Row 3: the standardized misses as a histogram, with the standard normal shape they should follow. */
export function ResidualHistogram({ b, p, idx }: { b: Box; p: ModelPayload; idx: number | null }) {
  const z = p.series.map((r) => r.stdResid).filter((v): v is number => v != null && Number.isFinite(v));
  if (z.length < 3) return <Note b={b}>Too few standardized misses to draw.</Note>;
  const lim = Math.max(3, Math.ceil(Math.max(...z.map(Math.abs))));
  const width = 0.5;
  const bins = Array.from({ length: Math.round((2 * lim) / width) }, (_, i) => -lim + i * width);
  const counts = bins.map((lo) => z.filter((v) => v >= lo && (v < lo + width || (lo + width >= lim && v <= lim))).length);
  const scale = z.length * width;
  const top = Math.max(...counts, normalPdf(0) * scale) * 1.1;
  const f = frame(b, [-lim, lim], [0, top]);
  const curve = Array.from({ length: 61 }, (_, i) => -lim + (i * 2 * lim) / 60)
    .map((v, i) => `${i ? 'L' : 'M'}${f.sx(v).toFixed(1)},${f.sy(normalPdf(v) * scale).toFixed(1)}`)
    .join('');
  const hz = idx != null ? p.series[idx]?.stdResid : null;
  return (
    <g>
      <Axes f={f} dx={[-lim, lim]} dy={[0, top]} fx={(v) => (v === 0 ? '0' : `${v > 0 ? '+' : '−'}${Math.abs(v)}σ`)} fy={(v) => fmtNum(v, 0)} />
      {counts.map((c, i) => (
        <rect
          key={i}
          x={f.sx(bins[i]) + 1}
          y={f.sy(c)}
          width={Math.max(1, f.sx(bins[i] + width) - f.sx(bins[i]) - 2)}
          height={Math.max(0, f.y1 - f.sy(c))}
          rx={1.5}
          fill={Math.abs(bins[i] + width / 2) > 2 ? V4.copper : V4.residual}
          opacity={0.85}
        />
      ))}
      <path d={curve} fill="none" stroke={V4.fit} strokeWidth={1.5} />
      {hz != null && <line x1={f.sx(hz)} x2={f.sx(hz)} y1={f.y0} y2={f.y1} stroke={V4.crosshair} strokeWidth={1} />}
    </g>
  );
}

/** The API's refusal in plain words, without its study names. */
export function regimeReason(error: string): string {
  const min = error.match(/at least (\d+)/);
  if (/insufficient_data/i.test(error) && min) return `too few weekends in that regime to fit (at least ${min[1]} needed)`;
  return error.replace(/^.*insufficient_data:\s*/i, '').replace(/model_fit/g, 'the fit');
}

export type RegimeFit = { status: 'loading' } | { status: 'ok'; result: StudyResult } | { status: 'error'; error: string };

const REGIME_NAMES = { all: 'All weekends', calm: 'Calm', stressed: 'Stressed' } as const;

/** Row 4: the pass-through on all weekends and within each regime, each from its own fit, with its 95% interval. */
export function RegimeBetas({ b, all, fits, xKey }: { b: Box; all: ModelPayload; fits: Record<'calm' | 'stressed', RegimeFit>; xKey: string }) {
  const coef = (p: ModelPayload | null) => p?.coefficients.find((c) => c.term === xKey) ?? null;
  const rows = (['all', 'calm', 'stressed'] as const).map((k) => {
    if (k === 'all') return { k, c: coef(all), n: all.fit.n, note: null as string | null };
    const fit = fits[k];
    if (fit.status === 'loading') return { k, c: null, n: null, note: 'fitting…' };
    if (fit.status === 'error') return { k, c: null, n: null, note: /at least/.test(fit.error) ? 'too few to fit' : 'unavailable' };
    const p = fit.result.payload.kind === 'model' ? (fit.result.payload as ModelPayload) : null;
    return { k, c: coef(p), n: p?.fit.n ?? null, note: null };
  });
  const vals = rows.flatMap((r) => (r.c ? [r.c.ciLow, r.c.ciHigh, r.c.estimate] : []));
  const d = ext([...vals, 0, 1], 0.1);
  const x0 = b.x + 92;
  const x1 = b.x + b.width - 10;
  const sx = (v: number) => x0 + ((v - d[0]) / (d[1] - d[0])) * (x1 - x0);
  const rowH = (b.height - 22) / 3;
  return (
    <g>
      {ticks(...d, 3).map((v) => (
        <g key={v}>
          <line x1={sx(v)} x2={sx(v)} y1={b.top + 4} y2={b.top + b.height - 18} className={v === 0 ? 'mf-zero' : 'mf-grid'} />
          <text x={sx(v)} y={b.top + b.height - 6} className="mf-tick" textAnchor="middle">
            {fmtNum(v, 1)}
          </text>
        </g>
      ))}
      {d[0] <= 1 && d[1] >= 1 && <line x1={sx(1)} x2={sx(1)} y1={b.top + 4} y2={b.top + b.height - 18} stroke={V4.axis} strokeDasharray="3 3" />}
      {rows.map((r, i) => {
        const cy = b.top + 4 + rowH * (i + 0.5);
        return (
          <g key={r.k}>
            <text x={b.x} y={cy - 2} className="mf-tick mf-strong">
              {REGIME_NAMES[r.k]}
            </text>
            <text x={b.x} y={cy + 10} className="mf-tick">
              {r.n != null ? `${r.n} weekends` : (r.note ?? '')}
            </text>
            {r.c && (
              <>
                <line x1={sx(r.c.ciLow)} x2={sx(r.c.ciHigh)} y1={cy} y2={cy} stroke={r.k === 'stressed' ? V4.copper : V4.fit} strokeWidth={2} strokeLinecap="round" />
                <circle cx={sx(r.c.estimate)} cy={cy} r={4} fill={r.k === 'stressed' ? V4.copper : V4.fit} />
                <text x={Math.min(x1, sx(r.c.ciHigh) + 6)} y={cy - 6} className="mf-tick" textAnchor={sx(r.c.ciHigh) + 60 > x1 ? 'end' : 'start'}>
                  β {signed(r.c.estimate, 2)}
                </text>
              </>
            )}
          </g>
        );
      })}
    </g>
  );
}

/** Row 5: how many weekends each regime holds, from the per-regime fits' own samples. */
export function RegimeShare({ b, total, fits }: { b: Box; total: number; fits: Record<'calm' | 'stressed', RegimeFit> }) {
  const n = (k: 'calm' | 'stressed') => {
    const f = fits[k];
    return f.status === 'ok' && f.result.payload.kind === 'model' ? (f.result.payload as ModelPayload).fit.n : null;
  };
  const calm = n('calm');
  const stressed = n('stressed');
  const parts = [
    { label: 'Calm', v: calm, color: V4.fit },
    stressed != null
      ? { label: 'Normal', v: calm != null ? Math.max(0, total - calm - stressed) : null, color: V4.grey }
      : { label: 'Not calm', v: calm != null ? total - calm : null, color: V4.grey },
    { label: 'Stressed', v: stressed, color: V4.copper },
  ];
  const x0 = b.x + 64;
  const x1 = b.x + b.width - 44;
  const rowH = (b.height - 8) / 3;
  return (
    <g>
      {parts.map((pt, i) => {
        const cy = b.top + 4 + rowH * (i + 0.5);
        const share = pt.v != null && total > 0 ? pt.v / total : null;
        return (
          <g key={pt.label}>
            <text x={b.x} y={cy + 4} className="mf-tick mf-strong">
              {pt.label}
            </text>
            <rect x={x0} y={cy - 6} width={x1 - x0} height={12} rx={2} fill={V4.grid} />
            {share != null && <rect x={x0} y={cy - 6} width={Math.max(1, share * (x1 - x0))} height={12} rx={2} fill={pt.color} opacity={0.85} />}
            <text x={b.x + b.width} y={cy + 4} className="mf-tick" textAnchor="end">
              {share != null ? `${Math.round(share * 100)}%` : '—'}
            </text>
          </g>
        );
      })}
    </g>
  );
}

export function Note({ b, children }: { b: Box; children: ReactNode }) {
  return (
    <foreignObject x={b.x} y={b.top} width={b.width} height={b.height}>
      <div className="mf-companion-note">{children}</div>
    </foreignObject>
  );
}
