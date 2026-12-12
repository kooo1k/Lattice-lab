// API calls panel (UI-11): each upstream call (CoinGecko, FRED, ...) behind what is on screen, built from the
// provenance every number carries, and merged with the API's call log (GET /sources/calls) when it has one.
import type { Provenance, SourceId } from '@contracts';
import type { Cadence } from './freshness';

/** One on-screen thing and the provenance behind it. */
export interface Usage {
  usedBy: string;
  provenance: Provenance;
  /** The rhythm the data should update at, when known (TR-02). */
  cadence?: Cadence;
}

export interface CallRow {
  source: SourceId;
  endpoint: string;
  usedBy: string[];
  /** Latest fetch and latest as-of among the values on screen that came from this call. */
  fetchedAt: string;
  asOf: string;
  sample: boolean;
  cleaningSteps: number;
  /** From the API's call log, when available. */
  count: number | null;
  lastAt: string | null;
}

export interface LoggedCall {
  endpoint: string;
  source: string;
  count: number;
  lastAt: string;
}

/** Sources that are not an upstream API call: Lattice's own computations. */
export const NOT_A_CALL: ReadonlySet<string> = new Set(['derived']);

const later = (a: string, b: string) => (Date.parse(b) > Date.parse(a) ? b : a);

export function callRows(usages: readonly Usage[], log: readonly LoggedCall[] | null = null): CallRow[] {
  const rows = new Map<string, CallRow>();
  for (const u of usages) {
    const p = u.provenance;
    if (NOT_A_CALL.has(p.source)) continue;
    const key = `${p.source} ${p.endpoint}`;
    const row = rows.get(key);
    if (!row) {
      rows.set(key, {
        source: p.source,
        endpoint: p.endpoint,
        usedBy: [u.usedBy],
        fetchedAt: p.fetchedAt,
        asOf: p.asOf,
        sample: !!p.sample,
        cleaningSteps: p.cleaning.length,
        count: null,
        lastAt: null,
      });
      continue;
    }
    if (!row.usedBy.includes(u.usedBy)) row.usedBy.push(u.usedBy);
    row.fetchedAt = later(row.fetchedAt, p.fetchedAt);
    row.asOf = later(row.asOf, p.asOf);
    row.sample = row.sample || !!p.sample;
    row.cleaningSteps += p.cleaning.length;
  }
  if (log)
    for (const c of log) {
      const row = rows.get(`${c.source} ${c.endpoint}`);
      if (row) {
        row.count = c.count;
        row.lastAt = c.lastAt;
      }
    }
  return [...rows.values()].sort((a, b) => (a.source === b.source ? a.endpoint.localeCompare(b.endpoint) : sourceRank(a.source) - sourceRank(b.source)));
}

// CoinGecko first (the attribution matters), then the rest alphabetically by id.
function sourceRank(s: string): number {
  return s === 'coingecko' ? 0 : 1 + s.charCodeAt(0) / 1000;
}

/** "3 calls · CoinGecko 2 · FRED 1" counts per source. */
export function callsBySource(rows: readonly CallRow[]): { source: SourceId; n: number }[] {
  const m = new Map<SourceId, number>();
  for (const r of rows) m.set(r.source, (m.get(r.source) ?? 0) + 1);
  return [...m.entries()].map(([source, n]) => ({ source, n }));
}

/** Derived values on screen: computed by Lattice from the calls above, so they are listed apart. */
export function derivedCount(usages: readonly Usage[]): number {
  return new Set(usages.filter((u) => NOT_A_CALL.has(u.provenance.source)).map((u) => u.usedBy)).size;
}

/** Which screen to ask the call log about. */
export function screenOf(path: string): string {
  if (path.startsWith('/lab')) return 'lab';
  if (path.startsWith('/app')) return 'workstation';
  return 'other';
}
