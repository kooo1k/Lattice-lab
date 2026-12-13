// Lens payload -> Plotly figure (BL-07). Pure: validates the payload shape from contracts/ts/index.ts and maps it
// to traces. No statistics here; the API computes them, this only draws them.
import { marks } from './density';
import type { LensPayload } from '@contracts';
import type { Annotation, Data, Layout, LayoutAxis, Shape } from 'plotly.js-dist-min';
import { fmtNum } from './format';
import { CATEGORICAL, resolveColor, withAlpha } from './theme';
/** Categorical slots in fixed order (see theme.ts). */
export { CATEGORICAL };
/** Secondary encoding so identity is never colour alone. */
export const SYMBOLS = ['circle', 'diamond', 'square', 'triangle-up'] as const;
/** Known groups keep their colour whatever else is in the payload (colour follows the entity). */
const NAMED_SLOT: Record<string, number> = { calm: 2, normal: 0, stressed: 1 };

// Colours come from the theme tokens, resolved when a figure is built (Plotly draws on a canvas and needs values).
let SURFACE = '';
let GRID = '';
let AXIS = '';
let TEXT = '';
let TEXT_STRONG = '';
let MUTED_MARK = '';
let WARN = '';
let CAT: string[] = [];
/** One-hue sequential ramp for magnitude: surface to accent to ink. */
export const SEQUENTIAL: [number, string][] = [];
/** Diverging: warning (negative) – neutral grey – accent (positive). */
export const DIVERGING: [number, string][] = [];

function applyPalette() {
  SURFACE = resolveColor('var(--chart-surface)');
  GRID = resolveColor('var(--chart-grid)');
  AXIS = resolveColor('var(--chart-axis)');
  TEXT = resolveColor('var(--chart-tick)');
  TEXT_STRONG = resolveColor('var(--text)');
  MUTED_MARK = resolveColor('var(--chart-3)');
  WARN = resolveColor('var(--chart-highlight)');
  CAT = CATEGORICAL.map(resolveColor);
  SEQUENTIAL.splice(0, SEQUENTIAL.length, [0, resolveColor('var(--surface)')], [0.5, withAlpha('var(--chart-1)', 0.55)], [1, resolveColor('var(--chart-1)')]);
  DIVERGING.splice(0, DIVERGING.length, [0, WARN], [0.5, resolveColor('var(--surface)')], [1, CAT[0]]);
}
applyPalette();

export type Figure =
  | { kind: 'plot'; data: Data[]; layout: Partial<Layout> }
  | { kind: 'table'; columns: string[]; rows: (string | number | null)[][] }
  | { kind: 'error'; message: string };

// Figures use Inter like the rest of the UI (tabular figures come from the font's defaults in Plotly).
const MONO = 'Inter, system-ui, sans-serif';

function axis(title?: string): Partial<LayoutAxis> {
  return {
    title: title ? { text: title, font: { size: 10, color: TEXT } } : undefined,
    gridcolor: GRID,
    zerolinecolor: AXIS,
    linecolor: AXIS,
    tickcolor: AXIS,
    tickfont: { size: 10, color: TEXT, family: MONO },
    automargin: true,
  };
}

function baseLayout(extra: Partial<Layout> = {}): Partial<Layout> {
  return {
    paper_bgcolor: 'transparent',
    plot_bgcolor: 'transparent',
    font: { family: MONO, size: 10, color: TEXT },
    margin: { l: 44, r: 12, t: 8, b: 36 },
    hoverlabel: { bgcolor: SURFACE, bordercolor: AXIS, font: { color: TEXT_STRONG, family: MONO, size: 11 } },
    legend: { orientation: 'h', x: 0, y: -0.18, font: { color: TEXT, size: 10 } },
    xaxis: axis(),
    yaxis: axis(),
    ...extra,
  };
}

const rgba = (c: string, a: number) => withAlpha(c, a);

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isNumArr = (v: unknown): v is number[] => Array.isArray(v) && v.every(isNum);
const isMatrix = (v: unknown): v is number[][] => Array.isArray(v) && v.every((r) => Array.isArray(r) && r.every((x) => x === null || isNum(x)));

/** Stable colour and symbol per group: named groups take their slot, others fill the free slots in first-seen order. */
export function groupStyles(groups: readonly string[]): Map<string, { color: string; symbol: (typeof SYMBOLS)[number] }> {
  const out = new Map<string, { color: string; symbol: (typeof SYMBOLS)[number] }>();
  const used = new Set<number>();
  for (const g of groups) {
    const slot = NAMED_SLOT[g.toLowerCase()];
    if (slot != null && !used.has(slot)) {
      used.add(slot);
      out.set(g, { color: CAT[slot], symbol: SYMBOLS[slot] });
    }
  }
  let next = 0;
  for (const g of groups) {
    if (out.has(g)) continue;
    while (used.has(next % CAT.length) && used.size < CAT.length) next++;
    const slot = next % CAT.length;
    used.add(slot);
    out.set(g, { color: CAT[slot], symbol: SYMBOLS[slot] });
    next++;
  }
  return out;
}

function scatter(d: Record<string, unknown>): Figure {
  const pts = d.points;
  if (!Array.isArray(pts)) return { kind: 'error', message: 'scatter: missing points' };
  const points = pts.filter((p): p is { x: number; y: number; group?: string } => !!p && isNum(p.x) && isNum(p.y));
  const fits = (Array.isArray(d.fits) ? d.fits : []).filter(
    (f): f is { group: string; slope: number; intercept: number; ci?: [number, number] | null } =>
      !!f && typeof f.group === 'string' && isNum(f.slope) && isNum(f.intercept),
  );
  const groups = [...new Set([...points.map((p) => p.group ?? 'all'), ...fits.map((f) => f.group)])];
  const style = groupStyles(groups);
  const data: Data[] = [];
  for (const g of groups) {
    const gp = points.filter((p) => (p.group ?? 'all') === g);
    if (!gp.length) continue;
    const s = style.get(g)!;
    data.push({
      type: 'scatter',
      mode: 'markers',
      name: `${g} (n ${gp.length})`,
      legendgroup: g,
      x: gp.map((p) => p.x),
      y: gp.map((p) => p.y),
      // Dots by density: radius 3.5 up to 80 points, 1.6 at 80% opacity above (Plotly's size is a diameter).
      marker: { color: s.color, symbol: s.symbol, size: 2 * marks(points.length).dotR, opacity: marks(points.length).dense ? 0.8 : 0.9, line: { color: SURFACE, width: marks(points.length).dense ? 0 : 1 } },
      hovertemplate: `${g}<br>x %{x:.3f}<br>y %{y:.3f}<extra></extra>`,
    });
  }
  const xs = points.map((p) => p.x);
  for (const f of fits) {
    const gx = points.filter((p) => (p.group ?? 'all') === f.group).map((p) => p.x);
    const src = gx.length ? gx : xs;
    if (!src.length) continue;
    const x0 = Math.min(...src);
    const x1 = Math.max(...src);
    const s = style.get(f.group)!;
    const ci = Array.isArray(f.ci) && isNum(f.ci[0]) && isNum(f.ci[1]) ? f.ci : null;
    if (ci) {
      // Slope interval drawn as the fan of lines through the reported intercept: y = intercept + slope·x, slope in [lo, hi].
      const yLo0 = f.intercept + ci[0] * x0;
      const yLo1 = f.intercept + ci[0] * x1;
      const yHi0 = f.intercept + ci[1] * x0;
      const yHi1 = f.intercept + ci[1] * x1;
      data.push({
        type: 'scatter',
        mode: 'lines',
        name: `${f.group} slope interval [${fmtNum(ci[0])}, ${fmtNum(ci[1])}]`,
        legendgroup: f.group,
        showlegend: false,
        x: [x0, x1, x1, x0, x0],
        y: [yLo0, yLo1, yHi1, yHi0, yLo0],
        fill: 'toself',
        fillcolor: rgba(s.color, 0.14),
        line: { width: 0 },
        hoverinfo: 'skip',
      });
    }
    data.push({
      type: 'scatter',
      mode: 'lines',
      name: `${f.group} fit β ${fmtNum(f.slope)}${ci ? ` [${fmtNum(ci[0])}, ${fmtNum(ci[1])}]` : ''}`,
      legendgroup: f.group,
      x: [x0, x1],
      y: [f.intercept + f.slope * x0, f.intercept + f.slope * x1],
      line: { color: s.color, width: 2 },
      hovertemplate: `${f.group} fit<br>β ${fmtNum(f.slope)}${ci ? ` [${fmtNum(ci[0])}, ${fmtNum(ci[1])}]` : ''}<extra></extra>`,
    });
  }
  if (!data.length) return { kind: 'error', message: 'scatter: no drawable points' };
  return { kind: 'plot', data, layout: baseLayout({ xaxis: axis(String(d.xLabel ?? 'x')), yaxis: axis(String(d.yLabel ?? 'y')) }) };
}

function distribution(d: Record<string, unknown>): Figure {
  const bins = (Array.isArray(d.bins) ? d.bins : []).filter(
    (b): b is { lo: number; hi: number; count: number } => !!b && isNum(b.lo) && isNum(b.hi) && isNum(b.count),
  );
  if (!bins.length) return { kind: 'error', message: 'distribution: no bins' };
  const fits = (Array.isArray(d.fits) ? d.fits : []).filter(
    (f): f is { name: string; points: [number, number][] } => !!f && typeof f.name === 'string' && Array.isArray(f.points),
  );
  const markers = (Array.isArray(d.markers) ? d.markers : []).filter(
    (m): m is { name: string; value: number } => !!m && typeof m.name === 'string' && isNum(m.value),
  );
  const data: Data[] = [
    ...densityBars({
      name: 'observed (count)',
      x: bins.map((b) => (b.lo + b.hi) / 2),
      y: bins.map((b) => b.count),
      slot: bins.map((b) => b.hi - b.lo),
      color: CAT[0],
      opacity: 0.8,
      customdata: bins.map((b) => [b.lo, b.hi]),
      hovertemplate: '[%{customdata[0]:.3f}, %{customdata[1]:.3f})<br>count %{y}<extra></extra>',
    }).map((t) => ({ ...t, xaxis: 'x', yaxis: 'y' }) as Data),
  ];
  // Fitted densities are on a different scale from counts: they get their own panel on the same x, not a second y-axis.
  fits.forEach((f, i) => {
    const pts = f.points.filter((p) => Array.isArray(p) && isNum(p[0]) && isNum(p[1]));
    const slot = (i + 1) % CAT.length;
    data.push({
      type: 'scatter',
      mode: 'lines',
      name: `${f.name} (density)`,
      x: pts.map((p) => p[0]),
      y: pts.map((p) => p[1]),
      line: { color: CAT[slot], width: 2, dash: i === 0 ? 'solid' : 'dash' },
      hovertemplate: `${f.name}<br>x %{x:.3f}<br>density %{y:.4f}<extra></extra>`,
      xaxis: 'x',
      yaxis: 'y2',
    });
  });
  const shapes: Partial<Shape>[] = markers.map((m) => ({
    type: 'line',
    xref: 'x',
    yref: 'paper',
    x0: m.value,
    x1: m.value,
    y0: 0,
    y1: 1,
    line: { color: WARN, width: 1, dash: 'dot' },
  }));
  const annotations: Partial<Annotation>[] = markers.map((m, i) => ({
    xref: 'x',
    yref: 'paper',
    x: m.value,
    y: 1 - i * 0.07,
    text: `${m.name} ${fmtNum(m.value)}`,
    showarrow: false,
    xanchor: 'left',
    font: { color: TEXT_STRONG, size: 10, family: MONO },
  }));
  const hasFits = fits.length > 0;
  return {
    kind: 'plot',
    data,
    layout: baseLayout({
      shapes,
      annotations,
      xaxis: { ...axis(), anchor: hasFits ? 'y2' : 'y' },
      yaxis: { ...axis('count'), domain: hasFits ? [0.4, 1] : [0, 1] },
      ...(hasFits ? { yaxis2: { ...axis('fitted density'), domain: [0, 0.32] } } : {}),
    }),
  };
}

function surface3d(d: Record<string, unknown>): Figure {
  const x = d.x;
  const y = d.y;
  const z = d.z;
  if (!Array.isArray(x) || !isNumArr(y) || !isMatrix(z)) return { kind: 'error', message: 'surface3d: x, y or z missing' };
  if (z.length !== y.length || z.some((row) => row.length !== x.length))
    return { kind: 'error', message: `surface3d: z is ${z.length}×${z[0]?.length ?? 0}, expected ${y.length}×${x.length}` };
  const scene = (t: string) => ({ title: { text: t, font: { size: 10, color: TEXT } }, gridcolor: GRID, zerolinecolor: AXIS, backgroundcolor: 'transparent', showbackground: false, tickfont: { size: 9, color: TEXT, family: MONO }, color: TEXT });
  return {
    kind: 'plot',
    data: [
      {
        type: 'surface',
        x: x as string[],
        y,
        z,
        colorscale: SEQUENTIAL,
        colorbar: { thickness: 8, len: 0.6, tickfont: { size: 9, color: TEXT, family: MONO }, outlinewidth: 0 },
        hovertemplate: `${d.xLabel ?? 'x'} %{x}<br>${d.yLabel ?? 'y'} %{y}<br>${d.zLabel ?? 'z'} %{z:.3f}<extra></extra>`,
        contours: { z: { show: true, usecolormap: true, project: { z: false }, width: 1 } } as never,
      } as Data,
    ],
    layout: baseLayout({
      margin: { l: 0, r: 0, t: 0, b: 0 },
      scene: {
        xaxis: scene(String(d.xLabel ?? 'x')),
        yaxis: scene(String(d.yLabel ?? 'y')),
        zaxis: scene(String(d.zLabel ?? 'z')),
        camera: { eye: { x: 1.6, y: -1.5, z: 0.9 } },
        aspectmode: 'manual',
        aspectratio: { x: 1.4, y: 1, z: 0.7 },
      } as Layout['scene'],
    }),
  };
}

function eigen(d: Record<string, unknown>): Figure {
  const ev = d.eigenvalues;
  const edge = d.mpEdge;
  if (!isNumArr(ev) || !isNum(edge)) return { kind: 'error', message: 'eigen: eigenvalues or mpEdge missing' };
  const dens = (Array.isArray(d.mpDensity) ? d.mpDensity : []).filter((p): p is [number, number] => Array.isArray(p) && isNum(p[0]) && isNum(p[1]));
  const sorted = [...ev].sort((a, b) => b - a);
  const above = sorted.filter((v) => v > edge).length;
  const colors = sorted.map((v) => (v > edge ? CAT[0] : MUTED_MARK));
  const data: Data[] = [
    {
      ...densityBars({ name: `eigenvalues (${above} above the noise edge)`, x: sorted.map((_, i) => i + 1), y: sorted, color: colors, hovertemplate: 'rank %{x}<br>λ %{y:.3f}<extra></extra>' })[0],
      xaxis: 'x',
      yaxis: 'y',
    },
  ];
  if (dens.length) {
    data.push({
      type: 'scatter',
      mode: 'lines',
      name: 'Marchenko–Pastur noise density',
      x: dens.map((p) => p[0]),
      y: dens.map((p) => p[1]),
      fill: 'tozeroy',
      fillcolor: rgba(MUTED_MARK, 0.3),
      line: { color: MUTED_MARK, width: 2 },
      hovertemplate: 'λ %{x:.3f}<br>density %{y:.3f}<extra></extra>',
      xaxis: 'x2',
      yaxis: 'y2',
    });
    data.push({
      type: 'scatter',
      mode: 'markers',
      name: 'observed λ',
      showlegend: false,
      x: sorted,
      y: sorted.map(() => 0),
      marker: { symbol: 'line-ns-open', size: 12, color: colors, line: { width: 2, color: colors } },
      hovertemplate: 'λ %{x:.3f}<extra></extra>',
      xaxis: 'x2',
      yaxis: 'y2',
    });
  }
  const shapes: Partial<Shape>[] = [
    { type: 'line', xref: 'paper', yref: 'y', x0: 0, x1: 1, y0: edge, y1: edge, line: { color: TEXT, width: 1, dash: 'dash' } },
  ];
  if (dens.length) shapes.push({ type: 'line', xref: 'x2', yref: 'y2 domain' as never, x0: edge, x1: edge, y0: 0, y1: 1, line: { color: TEXT, width: 1, dash: 'dash' } });
  return {
    kind: 'plot',
    data,
    layout: baseLayout({
      shapes,
      annotations: [
        { xref: 'paper', yref: 'y', x: 1, y: edge, xanchor: 'right', yanchor: 'bottom', showarrow: false, text: `noise edge λ+ ${fmtNum(edge)}`, font: { color: TEXT_STRONG, size: 10, family: MONO } },
      ],
      xaxis: { ...axis('rank'), anchor: 'y' },
      yaxis: { ...axis('eigenvalue λ'), domain: dens.length ? [0.45, 1] : [0, 1] },
      ...(dens.length
        ? { xaxis2: { ...axis('λ'), anchor: 'y2' }, yaxis2: { ...axis('density'), domain: [0, 0.3], anchor: 'x2' } }
        : {}),
      margin: { l: 48, r: 12, t: 8, b: 36 },
    }),
  };
}

function heatmap(d: Record<string, unknown>): Figure {
  const labels = d.labels;
  const m = d.matrix;
  if (!Array.isArray(labels) || !isMatrix(m)) return { kind: 'error', message: 'heatmap: labels or matrix missing' };
  const n = labels.length;
  if (m.length !== n || m.some((r) => r.length !== n)) return { kind: 'error', message: `heatmap: matrix is not ${n}×${n}` };
  const sig = Array.isArray(d.significant) ? (d.significant as unknown[][]) : null;
  const order =
    Array.isArray(d.order) && d.order.length === n && [...d.order].sort((a, b) => a - b).every((v, i) => v === i) ? (d.order as number[]) : [...Array(n).keys()];
  const L = order.map((i) => String(labels[i]));
  const M = order.map((i) => order.map((j) => m[i][j]));
  const S = order.map((i) => order.map((j) => (sig ? sig[i]?.[j] === true : true)));
  let lim = 1;
  for (const row of M) for (const v of row) if (isNum(v)) lim = Math.max(lim, Math.abs(v));
  const shown = M.map((row, i) => row.map((v, j) => (S[i][j] ? v : null)));
  const faint = M.map((row, i) => row.map((v, j) => (S[i][j] ? null : v)));
  const text = n <= 12;
  return {
    kind: 'plot',
    data: [
      {
        type: 'heatmap',
        name: 'not significant',
        x: L,
        y: L,
        z: faint,
        colorscale: [
          [0, GRID],
          [1, GRID],
        ],
        showscale: false,
        xgap: 2,
        ygap: 2,
        hovertemplate: '%{y} × %{x}<br>%{z:.2f} (not significant)<extra></extra>',
        ...(text ? { texttemplate: '%{z:.2f}', textfont: { color: TEXT, size: 9 } } : {}),
      } as Data,
      {
        type: 'heatmap',
        name: 'significant',
        x: L,
        y: L,
        z: shown,
        zmin: -lim,
        zmax: lim,
        zmid: 0,
        colorscale: DIVERGING,
        xgap: 2,
        ygap: 2,
        colorbar: { thickness: 8, tickfont: { size: 9, color: TEXT, family: MONO }, outlinewidth: 0 },
        hovertemplate: '%{y} × %{x}<br>%{z:.2f}<extra></extra>',
        ...(text ? { texttemplate: '%{z:.2f}', textfont: { color: TEXT_STRONG, size: 9 } } : {}),
      } as Data,
    ],
    layout: baseLayout({
      xaxis: { ...axis(), showgrid: false, tickangle: -45 },
      yaxis: { ...axis(), showgrid: false, autorange: 'reversed' },
      showlegend: false,
      margin: { l: 60, r: 12, t: 8, b: 60 },
    }),
  };
}

function fan(d: Record<string, unknown>): Figure {
  const t = d.t;
  const keys = ['p05', 'p25', 'p50', 'p75', 'p95'] as const;
  if (!Array.isArray(t) || keys.some((k) => !isNumArr(d[k]) || (d[k] as number[]).length !== t.length))
    return { kind: 'error', message: 'fan: t or quantile arrays missing or of different length' };
  const q = (k: (typeof keys)[number]) => d[k] as number[];
  const c = CAT[0];
  const band = (lo: number[], hi: number[], name: string, a: number): Data[] => [
    { type: 'scatter', mode: 'lines', x: t, y: lo, line: { width: 0 }, showlegend: false, hoverinfo: 'skip' },
    { type: 'scatter', mode: 'lines', x: t, y: hi, fill: 'tonexty', fillcolor: rgba(c, a), line: { width: 0 }, name, hoverinfo: 'skip' },
  ];
  return {
    kind: 'plot',
    data: [
      ...band(q('p05'), q('p95'), '5–95%', 0.14),
      ...band(q('p25'), q('p75'), '25–75%', 0.3),
      {
        type: 'scatter',
        mode: 'lines',
        name: 'median',
        x: t,
        y: q('p50'),
        line: { color: c, width: 2 },
        customdata: t.map((_, i) => [q('p05')[i], q('p95')[i]]),
        hovertemplate: '%{x}<br>median %{y:.3f}<br>5–95% [%{customdata[0]:.3f}, %{customdata[1]:.3f}]<extra></extra>',
      },
    ],
    layout: baseLayout({ hovermode: 'x unified' }),
  };
}

function leadlag(d: Record<string, unknown>): Figure {
  const lags = d.lags;
  const corr = d.corr;
  const band = d.band;
  if (!isNumArr(lags) || !isNumArr(corr) || lags.length !== corr.length) return { kind: 'error', message: 'leadlag: lags and corr missing or of different length' };
  const b = isNum(band) ? band : null;
  return {
    kind: 'plot',
    data: [
      ...densityBars({
        name: 'cross-correlation',
        x: lags,
        y: corr,
        color: corr.map((v) => (b != null && Math.abs(v) > b ? CAT[0] : MUTED_MARK)),
        hovertemplate: 'lag %{x}<br>ρ %{y:.3f}<extra></extra>',
      }),
    ],
    layout: baseLayout({
      showlegend: false,
      xaxis: axis('lag (cause leads effect when > 0)'),
      yaxis: axis('correlation'),
      shapes:
        b != null
          ? [-b, b].map((v) => ({ type: 'line' as const, xref: 'paper' as const, yref: 'y' as const, x0: 0, x1: 1, y0: v, y1: v, line: { color: TEXT, width: 1, dash: 'dash' as const } }))
          : [],
      annotations: b != null ? [{ xref: 'paper', yref: 'y', x: 1, y: b, xanchor: 'right', yanchor: 'bottom', showarrow: false, text: `band ±${fmtNum(b)}`, font: { color: TEXT_STRONG, size: 10, family: MONO } }] : [],
    }),
  };
}

function table(d: Record<string, unknown>): Figure {
  if (!Array.isArray(d.columns) || !Array.isArray(d.rows)) return { kind: 'error', message: 'table: columns or rows missing' };
  return { kind: 'table', columns: d.columns.map(String), rows: d.rows as (string | number | null)[][] };
}

/**
 * Bars by density (v2): up to 80, bars 70% of their slot; above that, 1px stems from zero, one trace per colour.
 * `slot` is each bar's slot width in x units (bin width for histograms, the spacing otherwise).
 */
export function densityBars(o: {
  name: string;
  x: number[];
  y: number[];
  color: string | string[];
  hovertemplate: string;
  slot?: number[];
  opacity?: number;
  customdata?: unknown[];
}): Data[] {
  const n = o.x.length;
  const colorAt = (i: number) => (Array.isArray(o.color) ? o.color[i] : o.color);
  if (!marks(n).dense) {
    const spacing = n > 1 ? Math.min(...o.x.slice(1).map((v, i) => Math.abs(v - o.x[i])).filter((d) => d > 0)) : 1;
    return [
      {
        type: 'bar',
        name: o.name,
        x: o.x,
        y: o.y,
        width: o.x.map((_, i) => (o.slot?.[i] ?? (Number.isFinite(spacing) ? spacing : 1)) * 0.7),
        marker: { color: o.color, opacity: o.opacity ?? 0.85 },
        customdata: o.customdata as never,
        hovertemplate: o.hovertemplate,
      } as Data,
    ];
  }
  const colors = [...new Set(o.x.map((_, i) => colorAt(i)))];
  return colors.map((c, k) => {
    const xs: (number | null)[] = [];
    const ys: (number | null)[] = [];
    o.x.forEach((v, i) => {
      if (colorAt(i) !== c) return;
      xs.push(v, v, null);
      ys.push(0, o.y[i], null);
    });
    return { type: 'scatter', mode: 'lines', name: k === 0 ? o.name : `${o.name} (highlighted)`, x: xs, y: ys, line: { color: c, width: 1 }, hoverinfo: 'x+y', showlegend: k === 0 } as Data;
  });
}

export function lensFigure(p: LensPayload): Figure {
  applyPalette();
  const d = (p.data ?? {}) as Record<string, unknown>;
  switch (p.lens) {
    case 'scatter':
      return scatter(d);
    case 'distribution':
      return distribution(d);
    case 'surface3d':
      return surface3d(d);
    case 'eigen':
      return eigen(d);
    case 'heatmap':
      return heatmap(d);
    case 'fan':
      return fan(d);
    case 'leadlag':
      return leadlag(d);
    case 'table':
      return table(d);
    default:
      return { kind: 'error', message: `Unknown lens kind: ${String((p as { lens?: unknown }).lens)}` };
  }
}

const ROW_CAP = 500;

/** The lens's numbers as a table: the accessible view behind every chart. */
export function lensTable(p: LensPayload): { columns: string[]; rows: (string | number | null)[][]; truncated: boolean } {
  const d = (p.data ?? {}) as Record<string, unknown>;
  const cap = (rows: (string | number | null)[][]) => ({ rows: rows.slice(0, ROW_CAP), truncated: rows.length > ROW_CAP });
  const arr = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
  switch (p.lens) {
    case 'scatter':
      return { columns: ['group', 'x', 'y'], ...cap(arr(d.points).map((q) => [String(q.group ?? ''), q.x as number, q.y as number])) };
    case 'distribution':
      return { columns: ['bin from', 'bin to', 'count'], ...cap(arr(d.bins).map((b) => [b.lo as number, b.hi as number, b.count as number])) };
    case 'surface3d': {
      const x = Array.isArray(d.x) ? (d.x as string[]) : [];
      const y = isNumArr(d.y) ? d.y : [];
      const z = isMatrix(d.z) ? d.z : [];
      return { columns: [String(d.yLabel ?? 'y'), ...x], ...cap(y.map((w, i) => [w, ...(z[i] ?? [])])) };
    }
    case 'eigen': {
      const ev = isNumArr(d.eigenvalues) ? [...d.eigenvalues].sort((a, b) => b - a) : [];
      const edge = isNum(d.mpEdge) ? d.mpEdge : null;
      return { columns: ['rank', 'λ', 'above noise edge'], ...cap(ev.map((v, i) => [i + 1, v, edge == null ? null : v > edge ? 'yes' : 'no'])) };
    }
    case 'heatmap': {
      const labels = Array.isArray(d.labels) ? d.labels.map(String) : [];
      const m = isMatrix(d.matrix) ? d.matrix : [];
      return { columns: ['', ...labels], ...cap(labels.map((l, i) => [l, ...(m[i] ?? [])])) };
    }
    case 'fan': {
      const t = Array.isArray(d.t) ? (d.t as string[]) : [];
      const ks = ['p05', 'p25', 'p50', 'p75', 'p95'];
      return { columns: ['t', ...ks], ...cap(t.map((x, i) => [x, ...ks.map((k) => (isNumArr(d[k]) ? (d[k] as number[])[i] : null))])) };
    }
    case 'leadlag': {
      const lags = isNumArr(d.lags) ? d.lags : [];
      const corr = isNumArr(d.corr) ? d.corr : [];
      return { columns: ['lag', 'correlation'], ...cap(lags.map((l, i) => [l, corr[i] ?? null])) };
    }
    case 'table':
      return { columns: Array.isArray(d.columns) ? d.columns.map(String) : [], ...cap(Array.isArray(d.rows) ? (d.rows as (string | number | null)[][]) : []) };
    default:
      return { columns: [], rows: [], truncated: false };
  }
}
