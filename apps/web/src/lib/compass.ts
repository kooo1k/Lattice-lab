// Regime compass (v2, GR-01/GR-02): each asset's correlation to BTC (x) and its β to a driver such as the US 10Y real
// yield (y), both with 95% intervals and BH q values from the edge job. The browser only picks rows out of the API's
// tables, places them, labels quadrants against fixed lines and formats; every figure comes from the API.
import type { AssetClass, Instrument, Iso, StudyResult } from '@contracts';

export interface Edge {
  value: number;
  lo: number | null;
  hi: number | null;
  p: number | null;
  q: number | null;
}

export type EdgeKind = 'beta' | 'correlation';

/**
 * One row of the edge job's table. Rows are [x, y, kind, window, value, lo, hi, p, q]; a beta row [x, y] is
 * "y regressed on x" (the response of y to a move in x). Correlation is symmetric, so either order matches.
 */
export function edgeRow(result: Pick<StudyResult, 'payload'> | null | undefined, x: string, y: string, kind: EdgeKind, window: number): Edge | null {
  if (!result || result.payload.kind !== 'lens') return null;
  const data = result.payload.data as { columns?: unknown; rows?: unknown } | null;
  if (!data || !Array.isArray(data.columns) || !Array.isArray(data.rows)) return null;
  const col = (name: string) => (data.columns as unknown[]).indexOf(name);
  const [cx, cy, ck, cw, cv, clo, chi, cp, cq] = ['x', 'y', 'kind', 'window', 'value', 'lo', 'hi', 'p', 'q'].map(col);
  if ([cx, cy, ck, cw, cv].some((c) => c < 0)) return null;
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  for (const r of data.rows as unknown[]) {
    if (!Array.isArray(r) || r[ck] !== kind || Number(r[cw]) !== window) continue;
    const match = kind === 'beta' ? r[cx] === x && r[cy] === y : (r[cx] === x && r[cy] === y) || (r[cx] === y && r[cy] === x);
    if (!match) continue;
    const value = num(r[cv]);
    if (value == null) return null;
    return { value, lo: clo >= 0 ? num(r[clo]) : null, hi: chi >= 0 ? num(r[chi]) : null, p: cp >= 0 ? num(r[cp]) : null, q: cq >= 0 ? num(r[cq]) : null };
  }
  return null;
}

export const ALPHA = 0.05;

export function significant(e: Edge | null): boolean {
  return e?.q != null && e.q < ALPHA;
}

export interface CompassPoint {
  id: string;
  symbol: string;
  name: string;
  assetClass: AssetClass;
  /** Correlation to BTC; exactly 1 for BTC itself. */
  corr: Edge | null;
  /** β of the asset to the driver. */
  beta: Edge | null;
}

/** Fixed reference lines: correlation 0.5 splits "moves with BTC" from "its own path"; β 0 splits the sign. */
export const X_SPLIT = 0.5;
export const Y_SPLIT = 0;

export interface Quadrant {
  key: 'tl' | 'tr' | 'bl' | 'br';
  label: string;
}

export function quadrant(corr: number, beta: number, driverWords = 'real yields'): Quadrant {
  const right = corr >= X_SPLIT;
  const up = beta >= Y_SPLIT;
  const side = right ? 'Moves with BTC' : 'Own path';
  const dir = up ? `rises with ${driverWords}` : `falls as ${driverWords} rise`;
  return { key: `${up ? 't' : 'b'}${right ? 'r' : 'l'}` as Quadrant['key'], label: `${side} · ${dir}` };
}

export function quadrantOf(p: Pick<CompassPoint, 'corr' | 'beta'>, driverWords?: string): Quadrant | null {
  return p.corr && p.beta ? quadrant(p.corr.value, p.beta.value, driverWords) : null;
}

/** Strongest evidence first: lowest q on the β, then missing values last. */
export function byEvidence(a: CompassPoint, b: CompassPoint): number {
  const qa = a.beta?.q ?? Infinity;
  const qb = b.beta?.q ?? Infinity;
  return qa - qb || a.symbol.localeCompare(b.symbol);
}

/** The n assets nearest on the chart, each axis scaled by its visible span so neither dominates. */
export function closest(points: readonly CompassPoint[], id: string, spans: { x: number; y: number }, n = 3): CompassPoint[] {
  const me = points.find((p) => p.id === id);
  if (!me?.corr || !me.beta) return [];
  const d = (p: CompassPoint) => Math.hypot((p.corr!.value - me.corr!.value) / spans.x, (p.beta!.value - me.beta!.value) / spans.y);
  return points
    .filter((p) => p.id !== id && p.corr && p.beta)
    .sort((a, b) => d(a) - d(b))
    .slice(0, n);
}

export const CLASS_WORDS: Partial<Record<AssetClass, string>> = {
  crypto: 'Crypto major',
  solana_token: 'Solana token',
  tokenized_stock: 'Tokenized stock',
  tokenized_commodity: 'Tokenized gold',
};
export const CLASS_FILTERS: { id: AssetClass | 'all'; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'crypto', label: 'Crypto majors' },
  { id: 'solana_token', label: 'Solana tokens' },
  { id: 'tokenized_stock', label: 'Tokenized stocks' },
  { id: 'tokenized_commodity', label: 'Gold' },
];
export const CLASS_COLOR: Partial<Record<AssetClass, string>> = {
  crypto: '#5aa9ff',
  solana_token: '#b794f6',
  tokenized_stock: '#34d399',
  tokenized_commodity: '#ffb547',
};

/** Assets the compass places: crypto, Solana tokens, tokenized stocks and gold. */
export function compassUniverse(list: readonly Instrument[]): Instrument[] {
  return list.filter((i) => i.assetClass in CLASS_COLOR);
}

export const DRIVERS = [
  { id: 'us10y_real', label: 'β to US 10Y real yield', words: 'real yields' },
  { id: 'us10y', label: 'β to US 10Y yield', words: 'yields' },
  { id: 'usd_broad', label: 'β to the dollar', words: 'the dollar' },
] as const;

/** Windows the edge job returns, in observations (trading days). */
export const COMPASS_WINDOWS = [30, 60, 120] as const;

/** Trail snapshots, days before the latest: the compass shows where each asset came from. */
export const TRAIL_OFFSETS = [30, 15] as const;

export function rangeEnding(endMs: number, days = 365): { from: Iso; to: Iso } {
  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
  return { from: iso(endMs - days * 86_400_000), to: iso(endMs) };
}

/** A CSV of what the table shows, for "Export CSV". */
export function compassCsv(points: readonly CompassPoint[], driverId: string, window: number): string {
  const head = ['asset', 'class', `correlation_to_btc_${window}`, 'corr_lo', 'corr_hi', `beta_to_${driverId}_${window}`, 'beta_lo', 'beta_hi', 'beta_p', 'beta_q'];
  const cell = (v: number | null | undefined) => (v == null ? '' : String(v));
  const rows = points.map((p) => [p.symbol, CLASS_WORDS[p.assetClass] ?? p.assetClass, cell(p.corr?.value), cell(p.corr?.lo), cell(p.corr?.hi), cell(p.beta?.value), cell(p.beta?.lo), cell(p.beta?.hi), cell(p.beta?.p), cell(p.beta?.q)]);
  return [head, ...rows].map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n');
}
