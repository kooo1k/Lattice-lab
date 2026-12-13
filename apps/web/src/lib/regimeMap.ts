// Regime map (v2, GR-01/GR-02): each asset's correlation to BTC (x) and its β to a driver such as the US 10Y real
// yield (y), both with 95% intervals and BH q values, from the API's single compass study (the whole universe, three
// windows, today and 15 and 30 days back). The browser picks rows, places them, labels quadrants and formats.
import type { AssetClass, Instrument, Iso, StudyResult } from '@contracts';
import { CATEGORICAL } from './theme';

export interface Edge {
  value: number;
  lo: number | null;
  hi: number | null;
  p: number | null;
  q: number | null;
}

export interface RegimeMapCell {
  beta: Edge | null;
  corr: Edge | null;
  /** Today's rolling volatility as a percentile of its own past year (0–100). */
  volPct: number | null;
  asOf: string | null;
}

export const cellKey = (asset: string, window: number, offset: number) => `${asset}|${window}|${offset}`;

/** The regime map table by asset, window and offset. Columns are looked up by name, so their order may change. */
export function regimeMapTable(result: Pick<StudyResult, 'payload'> | null | undefined): Map<string, RegimeMapCell> {
  const out = new Map<string, RegimeMapCell>();
  if (!result || result.payload.kind !== 'lens') return out;
  const data = result.payload.data as { columns?: unknown; rows?: unknown } | null;
  if (!data || !Array.isArray(data.columns) || !Array.isArray(data.rows)) return out;
  const cols = data.columns as unknown[];
  const at = (r: unknown[], name: string) => {
    const i = cols.indexOf(name);
    return i < 0 ? undefined : r[i];
  };
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const edge = (r: unknown[], v: string, lo: string, hi: string, p: string, q: string): Edge | null => {
    const value = num(at(r, v));
    return value == null ? null : { value, lo: num(at(r, lo)), hi: num(at(r, hi)), p: num(at(r, p)), q: num(at(r, q)) };
  };
  for (const r of data.rows as unknown[]) {
    if (!Array.isArray(r)) continue;
    const asset = at(r, 'asset');
    const window = num(at(r, 'window'));
    const offset = num(at(r, 'offsetDays'));
    if (typeof asset !== 'string' || window == null || offset == null) continue;
    out.set(cellKey(asset, window, offset), {
      beta: edge(r, 'beta', 'betaLo', 'betaHi', 'betaP', 'betaQ'),
      corr: edge(r, 'correlation', 'corrLo', 'corrHi', 'corrP', 'corrQ'),
      volPct: num(at(r, 'volatilityPercentile')),
      asOf: typeof at(r, 'asOf') === 'string' ? (at(r, 'asOf') as string) : null,
    });
  }
  return out;
}

/** Assets the study returned, in the order it returned them. */
export function regimeMapAssets(result: Pick<StudyResult, 'params'> | null | undefined): string[] {
  const s = result?.params.series;
  return typeof s === 'string' ? s.split(',').filter(Boolean) : [];
}

export const ALPHA = 0.05;

export function significant(e: Edge | null): boolean {
  return e?.q != null && e.q < ALPHA;
}

export interface RegimeMapPoint {
  id: string;
  symbol: string;
  name: string;
  assetClass: AssetClass;
  /** Correlation to BTC; exactly 1 for BTC itself. */
  corr: Edge | null;
  /** β of the asset to the driver. */
  beta: Edge | null;
  volPct?: number | null;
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

export function quadrantOf(p: Pick<RegimeMapPoint, 'corr' | 'beta'>, driverWords?: string): Quadrant | null {
  return p.corr && p.beta ? quadrant(p.corr.value, p.beta.value, driverWords) : null;
}

/** Strongest evidence first: lowest q on the β, then missing values last. */
export function byEvidence(a: RegimeMapPoint, b: RegimeMapPoint): number {
  const qa = a.beta?.q ?? Infinity;
  const qb = b.beta?.q ?? Infinity;
  return qa - qb || a.symbol.localeCompare(b.symbol);
}

/** The n assets nearest on the chart, each axis scaled by its visible span so neither dominates. */
export function closest(points: readonly RegimeMapPoint[], id: string, spans: { x: number; y: number }, n = 3): RegimeMapPoint[] {
  const me = points.find((p) => p.id === id);
  if (!me?.corr || !me.beta) return [];
  const d = (p: RegimeMapPoint) => Math.hypot((p.corr!.value - me.corr!.value) / spans.x, (p.beta!.value - me.beta!.value) / spans.y);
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
  crypto: CATEGORICAL[0],
  solana_token: CATEGORICAL[3],
  tokenized_stock: CATEGORICAL[2],
  tokenized_commodity: CATEGORICAL[1],
};

/** Assets the regime map places: crypto, Solana tokens, tokenized stocks and gold. */
export function regimeMapUniverse(list: readonly Instrument[]): Instrument[] {
  return list.filter((i) => i.assetClass in CLASS_COLOR);
}

export const DRIVERS = [
  { id: 'us10y_real', label: 'β to US 10Y real yield', words: 'real yields' },
  { id: 'us10y', label: 'β to US 10Y yield', words: 'yields' },
  { id: 'usd_broad', label: 'β to the dollar', words: 'the dollar' },
] as const;

/** Windows the edge job returns, in observations (trading days). */
export const REGIME_MAP_WINDOWS = [30, 60, 120] as const;

/** Trail snapshots the study returns, days before the latest: where each asset came from. */
export const TRAIL_OFFSETS = [30, 15] as const;

/** History to request: the longest window plus a year of volatility estimates, with room for market-hours gaps. */
export const REGIME_MAP_HISTORY_DAYS = 730;

export function rangeEnding(endMs: number, days = 365): { from: Iso; to: Iso } {
  const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');
  return { from: iso(endMs - days * 86_400_000), to: iso(endMs) };
}

/** A CSV of what the table shows, for "Export CSV". */
export function regimeMapCsv(points: readonly RegimeMapPoint[], driverId: string, window: number): string {
  const head = ['asset', 'class', `correlation_to_btc_${window}`, 'corr_lo', 'corr_hi', `beta_to_${driverId}_${window}`, 'beta_lo', 'beta_hi', 'beta_p', 'beta_q'];
  const cell = (v: number | null | undefined) => (v == null ? '' : String(v));
  const rows = points.map((p) => [p.symbol, CLASS_WORDS[p.assetClass] ?? p.assetClass, cell(p.corr?.value), cell(p.corr?.lo), cell(p.corr?.hi), cell(p.beta?.value), cell(p.beta?.lo), cell(p.beta?.hi), cell(p.beta?.p), cell(p.beta?.q)]);
  return [head, ...rows].map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\n');
}

/**
 * How many assets were tested at this window (a β with a q value from the API) and how many pass after the
 * correction across them. The correction spans every asset, whatever the class filter shows.
 */
export function correctionSummary(points: readonly RegimeMapPoint[]): { tested: number; passing: number } {
  const tested = points.filter((p) => p.beta?.q != null);
  return { tested: tested.length, passing: tested.filter((p) => significant(p.beta)).length };
}

/** The map's one-line significance note: how many assets pass once the test count is corrected for. */
export function significanceNote({ tested, passing }: { tested: number; passing: number }, window: number): string {
  if (tested === 0) return '';
  const of = `${tested} asset${tested === 1 ? '' : 's'}`;
  if (passing === 0) return `No asset passes after correcting for ${tested} tests at the ${window}-day window.`;
  return `${passing} of ${of} ${passing === 1 ? 'stays' : 'stay'} significant after correcting for ${tested} tests at the ${window}-day window (q < ${ALPHA}).`;
}
