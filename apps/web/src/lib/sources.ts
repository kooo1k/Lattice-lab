// Sources page: the API's source status (GET /sources), its upstream call log (GET /sources/calls) and the cleaning
// steps each series reports in its provenance (GET /series), grouped for display. Nothing here invents a number.
import type { Provenance, Series, SourceHealth } from '@contracts';
import type { LoggedCall } from './apiCalls';
import { formatSnapshot } from './time';

export function sourceStatusLabel(status: string, snapshotAt?: string | null): string {
  const labels: Record<string, string> = {
    snapshot: snapshotAt ? formatSnapshot(snapshotAt) : 'Snapshot',
    not_connected: 'Not connected',
    degraded: 'Degraded',
  };
  return Object.hasOwn(labels, status) ? labels[status] : status;
}

/** A call that answered: live ('ok') or replayed from the recorded demo snapshot ('snapshot'). */
const answered = (s: string | number | undefined) => s == null || s === 'ok' || s === 'snapshot';

export interface EndpointRow {
  source: string;
  endpoint: string;
  calls: number;
  failures: number;
  /** The last status that was not an answer, e.g. 404. */
  lastFailure: string | null;
  lastAt: string | null;
  /** What the calls fed, in the API's words. */
  feeds: string[];
  replayed: boolean;
}

/** One row per source and endpoint, merged across screens, most called first. */
export function endpointRows(log: readonly LoggedCall[]): EndpointRow[] {
  const by = new Map<string, EndpointRow>();
  for (const c of log) {
    const key = `${c.source} ${c.endpoint}`;
    const row = by.get(key) ?? { source: c.source, endpoint: c.endpoint, calls: 0, failures: 0, lastFailure: null, lastAt: null, feeds: [], replayed: false };
    row.calls += c.count ?? c.calls?.length ?? 0;
    const failed = c.calls ? c.calls.filter((x) => !answered(x.status)) : answered(c.status) ? [] : [{ status: c.status ?? 'error', time: c.lastAt, fed: '' }];
    row.failures += failed.length;
    if (failed.length) row.lastFailure = String(failed[failed.length - 1].status);
    if (c.lastAt && (!row.lastAt || c.lastAt > row.lastAt)) row.lastAt = c.lastAt;
    for (const f of (c.calls ?? []).map((x) => x.fed).filter(Boolean)) if (!row.feeds.includes(f)) row.feeds.push(f);
    if (c.status === 'snapshot' || c.calls?.some((x) => x.status === 'snapshot')) row.replayed = true;
    by.set(key, row);
  }
  return [...by.values()].sort((a, b) => a.source.localeCompare(b.source) || b.calls - a.calls);
}

export interface SourceRow {
  source: string;
  status: SourceHealth['status'] | null;
  lastSuccess: string | null;
  freshnessSeconds: number | null;
  feeds: string[];
  endpoints: number;
  calls: number;
  failures: number;
}

/** One row per source the API reports, with its endpoints, calls and failures from the call log. Sources that only
 * appear in the call log get a row too, with no status. */
export function sourceRows(health: readonly SourceHealth[], endpoints: readonly EndpointRow[]): SourceRow[] {
  const ids = [...new Set([...health.map((h) => h.source as string), ...endpoints.map((e) => e.source)])];
  return ids.map((id) => {
    const h = health.find((x) => x.source === id) ?? null;
    const eps = endpoints.filter((e) => e.source === id);
    return {
      source: id,
      status: h?.status ?? null,
      lastSuccess: h?.lastSuccess ?? null,
      freshnessSeconds: h?.freshnessSeconds ?? null,
      feeds: h?.feeds ?? [],
      endpoints: eps.length,
      calls: eps.reduce((n, e) => n + e.calls, 0),
      failures: eps.reduce((n, e) => n + e.failures, 0),
    };
  });
}

/** "45 s", "12 min", "5 h 3 min", "1 d 20 h". */
export function ageWords(seconds: number | null | undefined): string {
  if (seconds == null || !Number.isFinite(seconds)) return '—';
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h} h${m % 60 ? ` ${m % 60} min` : ''}`;
  const d = Math.floor(h / 24);
  return `${d} d${h % 24 ? ` ${h % 24} h` : ''}`;
}

export interface CleaningRow {
  kind: string;
  source: string;
  series: string;
  freq: string;
  count: number | null;
  detail: string;
}

/** Every cleaning step the series report, one row each, grouped by rule (rules in order of first appearance). */
export function cleaningRows(series: readonly Series[], name: (id: string) => string): { kind: string; rows: CleaningRow[] }[] {
  const groups = new Map<string, CleaningRow[]>();
  for (const s of series) {
    const raw: unknown = s.provenance;
    const pvs = (Array.isArray(raw) ? raw : [raw]) as Provenance[];
    for (const pv of pvs) {
      for (const c of pv?.cleaning ?? []) {
        const rows = groups.get(c.kind) ?? [];
        rows.push({ kind: c.kind, source: pv.source, series: name(s.instrumentId), freq: s.freq, count: c.count ?? null, detail: c.detail });
        groups.set(c.kind, rows);
      }
    }
  }
  return [...groups.entries()].map(([kind, rows]) => ({ kind, rows }));
}

export const ruleName = (kind: string) => {
  const w = kind.replace(/_/g, ' ');
  return w.charAt(0).toUpperCase() + w.slice(1);
};
