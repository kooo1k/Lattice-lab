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
  /** Read live from upstream although the API replays a snapshot (wallet balances). */
  live?: boolean;
}

export interface CallRow {
  source: SourceId;
  endpoint: string;
  usedBy: string[];
  /** Latest fetch and latest as-of among the values on screen that came from this call. */
  fetchedAt: string;
  asOf: string;
  sample: boolean;
  /** At least one value on screen from this call was read live, not replayed from the snapshot. */
  live: boolean;
  cleaningSteps: number;
  /** From the API's call log, when available. */
  count: number | null;
  lastAt: string | null;
  /** Logged calls that did not answer ok (HTTP status or upstream error). */
  failed: number;
}

/** One row of GET /sources/calls: completed upstream requests (cache hits are not counted) per source and endpoint. */
export interface LoggedCall {
  endpoint: string;
  source: string;
  count: number;
  lastAt: string;
  status?: string | number;
  calls?: { time: string; status: string | number; fed: string }[];
}

/** A call that answered: live ('ok') or replayed from the recorded demo snapshot ('snapshot'). */
const answered = (status: string | number | undefined) => status == null || status === 'ok' || status === 'snapshot';
const failures = (c: LoggedCall) => (c.calls ? c.calls.filter((x) => !answered(x.status)).length : answered(c.status) ? 0 : 1);
const replays = (c: LoggedCall) => (c.calls ? c.calls.filter((x) => x.status === 'snapshot').length : c.status === 'snapshot' ? c.count || 1 : 0);
const feeds = (c: LoggedCall) => [...new Set((c.calls ?? []).map((x) => x.fed).filter(Boolean))];

export interface OffScreenCall {
  source: string;
  endpoint: string;
  count: number;
  failed: number;
  /** The last failing status, e.g. 404. */
  lastFailure: string | null;
  feeds: string[];
}

/** Logged calls for this screen that nothing on screen now comes from (other workspaces, failed lookups). */
export function offScreenCalls(log: readonly LoggedCall[] | null, rows: readonly CallRow[]): OffScreenCall[] {
  if (!log) return [];
  const on = new Set(rows.map((r) => `${r.source} ${r.endpoint}`));
  return log
    .filter((c) => !NOT_A_CALL.has(c.source) && !on.has(`${c.source} ${c.endpoint}`))
    .map((c) => {
      const bad = (c.calls ?? []).find((x) => !answered(x.status));
      return { source: c.source, endpoint: c.endpoint, count: c.count, failed: failures(c), lastFailure: bad ? String(bad.status) : null, feeds: feeds(c) };
    })
    .sort((a, b) => b.failed - a.failed || b.count - a.count);
}

/** Totals across the log: every logged upstream request for the screen, and how many failed. */
export function logTotals(log: readonly LoggedCall[] | null): { calls: number; failed: number; replayed: number } | null {
  if (!log) return null;
  return { calls: log.reduce((n, c) => n + (Number.isFinite(c.count) ? c.count : 0), 0), failed: log.reduce((n, c) => n + failures(c), 0), replayed: log.reduce((n, c) => n + replays(c), 0) };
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
        live: !!u.live,
        cleaningSteps: p.cleaning.length,
        count: null,
        lastAt: null,
        failed: 0,
      });
      continue;
    }
    if (!row.usedBy.includes(u.usedBy)) row.usedBy.push(u.usedBy);
    row.fetchedAt = later(row.fetchedAt, p.fetchedAt);
    row.asOf = later(row.asOf, p.asOf);
    row.sample = row.sample || !!p.sample;
    row.live = row.live || !!u.live;
    row.cleaningSteps += p.cleaning.length;
  }
  if (log)
    for (const c of log) {
      const row = rows.get(`${c.source} ${c.endpoint}`);
      if (row) {
        row.count = c.count;
        row.lastAt = c.lastAt;
        row.failed = failures(c);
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
