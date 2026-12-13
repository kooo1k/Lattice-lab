// Chart colours, in one place for every chart. Each value names a CSS variable from globals.css, so SVG and DOM
// charts follow the light or dark theme on their own; canvas charts (Lightweight Charts, Plotly) resolve the
// variables with resolveColor() and redraw when the theme changes (useThemeMode in themeMode.ts).

/** Categorical slots in fixed order, never cycled: accent blue, mid grey, ink (black or white), light blue. Series
 * also carry their names in pane titles and legends, so identity never rests on colour alone. */
export const CATEGORICAL = ['var(--chart-1)', 'var(--chart-3)', 'var(--chart-2)', 'var(--chart-4)'] as const;

export const V4 = {
  surface: 'var(--chart-surface)',
  grid: 'var(--chart-grid)',
  axis: 'var(--chart-axis)',
  tick: 'var(--chart-tick)',
  text: 'var(--text-2)',
  strong: 'var(--text)',
  rule: 'var(--chart-axis)',
  primary: 'var(--chart-1)',
  /** Fitted lines and rolling estimates. */
  fit: 'var(--chart-1)',
  /** Intervals as filled bands: the accent at low opacity. */
  band: 'var(--chart-band)',
  bandStrong: 'var(--chart-band-strong)',
  /** Driver bars: up and down. */
  barPos: 'var(--chart-1)',
  barNeg: 'var(--chart-bar-neg)',
  /** Outcome dots and the dependent series. */
  outcome: 'var(--chart-2)',
  observedStroke: 'var(--chart-3)',
  connector: 'var(--chart-3)',
  residual: 'var(--chart-3)',
  /** Outliers and points outside the interval. */
  copper: 'var(--chart-highlight)',
  stressLine: 'var(--chart-drawdown)',
  stressFill: 'var(--chart-drawdown-fill)',
  /** Regime shading behind every pane. */
  stressShade: 'var(--chart-shade)',
  calmShade: 'var(--chart-shade-calm)',
  grey: 'var(--chart-3)',
  crosshair: 'var(--chart-crosshair)',
} as const;

/** Light values, used where no document exists (server rendering, tests). Kept in step with globals.css. */
const LIGHT: Record<string, string> = {
  '--chart-surface': '#ffffff',
  '--chart-1': '#2b7fff',
  '--chart-2': '#18181b',
  '--chart-3': '#8e8e96',
  '--chart-4': '#93c5fd',
  '--chart-grid': '#f0f0f1',
  '--chart-axis': '#d4d4d8',
  '--chart-tick': '#71717b',
  '--chart-band': 'rgba(43, 127, 255, 0.12)',
  '--chart-band-strong': 'rgba(43, 127, 255, 0.24)',
  '--chart-bar-neg': '#a1a1aa',
  '--chart-highlight': '#b45309',
  '--chart-shade': 'rgba(113, 113, 123, 0.09)',
  '--chart-shade-calm': 'rgba(43, 127, 255, 0.04)',
  '--chart-crosshair': '#52525b',
  '--chart-drawdown': '#dc2626',
  '--chart-drawdown-fill': 'rgba(220, 38, 38, 0.1)',
  '--chart-select': 'rgba(43, 127, 255, 0.08)',
  '--chart-select-edge': 'rgba(43, 127, 255, 0.6)',
  '--text': '#09090b',
  '--text-2': '#3f3f46',
  '--muted': '#71717b',
  '--surface': '#ffffff',
  '--border': '#e4e4e7',
  '--warning': '#b45309',
  '--positive': '#15803d',
  '--negative': '#dc2626',
};

/** A colour as a canvas library needs it: a `var(--x)` reference becomes the variable's current value. */
export function resolveColor(c: string): string {
  const m = /^var\((--[\w-]+)\)$/.exec(c.trim());
  if (!m) return c;
  if (typeof document === 'undefined') return LIGHT[m[1]] ?? '#71717b';
  const v = getComputedStyle(document.documentElement).getPropertyValue(m[1]).trim();
  return v || LIGHT[m[1]] || '#71717b';
}

/** The same colour at another opacity, from a hex or rgb(a) value (resolving a variable first). */
export function withAlpha(c: string, a: number): string {
  const v = resolveColor(c);
  const hex = /^#([0-9a-f]{6})$/i.exec(v);
  if (hex) {
    const n = parseInt(hex[1], 16);
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }
  const rgb = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(v);
  return rgb ? `rgba(${rgb[1]}, ${rgb[2]}, ${rgb[3]}, ${a})` : v;
}

// ---------- light and dark ----------
