// The workbench model (v2 toolbar): y ~ terms, plus the estimation and regime settings, read from and written to the
// workspace's items. Nothing here is a statistic: these are the settings the API runs studies with.
import type { ItemRef } from './workspace';
import { CATEGORICAL, V4 } from './theme';

/** Colour per model slot: y orange, then blue, purple, green (validated categorical order). */
export const TERM_COLORS = [V4.barPos, CATEGORICAL[3], CATEGORICAL[1], V4.grey] as const;
export const Y_COLOR = V4.outcome;

export function termColor(i: number): string {
  return TERM_COLORS[Math.min(i, TERM_COLORS.length - 1)];
}

export const WINDOWS = ['30D', '60D', '90D', '120D'] as const;
export const LAGS = [1, 2, 3, 4, 5, 6, 8, 10] as const;
export const REGIME_SOURCES = [
  { id: 'estimated', label: 'Estimated from prices', short: 'estimated' },
  { id: 'provided', label: 'As provided with the data', short: 'as provided' },
] as const;

export interface Estimation {
  /** Single rolling window used by rolling studies, e.g. "60D"; null when no item has one. */
  window: string | null;
  /** Lag count used by lag-based tests; null when no item has one. */
  lags: number | null;
}

export interface RegimeSettings {
  /** How regimes are found; null when no regime study is in the workspace. */
  source: string | null;
  /** Whether regime shading is drawn. */
  shaded: boolean;
}

const SINGLE_WINDOW = /^\d+[DW]?$/i;

export function estimationOf(items: readonly ItemRef[]): Estimation {
  let window: string | null = null;
  let lags: number | null = null;
  for (const i of items) {
    if (i.source !== 'study') continue;
    const w = i.params.window;
    if (window == null && typeof w === 'string' && SINGLE_WINDOW.test(w)) window = w.toUpperCase();
    const l = i.params.maxlags;
    if (lags == null && l != null && Number.isFinite(Number(l))) lags = Number(l);
  }
  return { window, lags };
}

export function regimesOf(items: readonly ItemRef[]): RegimeSettings {
  let source: string | null = null;
  let shaded = false;
  for (const i of items) {
    if (i.source !== 'study') continue;
    if (source == null && typeof i.params.state === 'string') source = i.params.state;
    if (i.studyId === 'regime_shading') shaded = true;
  }
  return { source, shaded };
}

/** "60-day window · 5 lags", or what applies. */
export function estimationLabel(e: Estimation): string {
  const parts = [e.window && `${windowWords(e.window)} window`, e.lags != null && `${e.lags} ${e.lags === 1 ? 'lag' : 'lags'}`].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Estimation';
}

export function windowWords(w: string): string {
  const m = w.match(/^(\d+)([DW]?)$/i);
  if (!m) return w;
  return `${m[1]}-${m[2].toUpperCase() === 'W' ? 'week' : 'day'}`;
}

export function regimeLabel(r: RegimeSettings): string {
  if (!r.shaded && r.source == null) return 'No regimes';
  const src = REGIME_SOURCES.find((s) => s.id === r.source)?.short;
  if (!r.shaded) return src ? `Regimes ${src} · hidden` : 'Regimes hidden';
  return src ? `Regimes ${src}` : 'All regimes';
}

/** The settings each param name maps to; only items that already take that param are changed. */
export function applyParams(items: readonly ItemRef[], set: { window?: string; maxlags?: number; state?: string; asset?: string }, key: (studyId: string, params: Record<string, string | number>) => string): { items: ItemRef[]; renamed: Map<string, string> } {
  const renamed = new Map<string, string>();
  const out: ItemRef[] = [];
  for (const i of items) {
    let next = i;
    if (i.source === 'study') {
      const params = { ...i.params };
      let touched = false;
      if (set.window && typeof params.window === 'string' && SINGLE_WINDOW.test(params.window)) {
        params.window = set.window;
        touched = true;
      }
      if (set.maxlags != null && params.maxlags != null) {
        params.maxlags = set.maxlags;
        touched = true;
      }
      if (set.state && typeof params.state === 'string') {
        params.state = set.state;
        touched = true;
      }
      if (set.asset && typeof params.asset === 'string' && params.asset !== set.asset) {
        params.asset = set.asset;
        touched = true;
      }
      if (touched) next = { ...i, params, key: key(i.studyId, params) };
    }
    renamed.set(i.key, next.key);
    if (!out.some((k) => k.key === next.key)) out.push(next);
  }
  return { items: out.map((i) => (i.source === 'study' && i.target ? { ...i, target: renamed.get(i.target) ?? i.target } : i)), renamed };
}
