import type { Cadence } from './freshness';
// Bottom tabs (BL-08): Data window rows at the crosshair, and the Cleaning log from provenance[].cleaning.
import type { CleaningStep, Provenance, SourceId } from '@contracts';
import { valueAtOrBefore, type ChartPane } from './chartModel';
import type { Sec } from './time';

export interface DataWindowRow {
  paneId: string;
  pane: string;
  line: string;
  color: string;
  value: number | null;
  lo: number | null;
  hi: number | null;
  /** Time of the value shown; earlier than the crosshair when the series has no point there (weekly data on a daily axis). */
  at: Sec | null;
  carried: boolean;
  provenance: Provenance[];
  cadence?: Cadence;
}

/** Every line's value at t (last value at or before t), pane by pane. */
export function dataWindowRows(model: readonly ChartPane[], t: Sec): DataWindowRow[] {
  const rows: DataWindowRow[] = [];
  for (const pane of model) {
    for (const l of pane.lines) {
      const v = valueAtOrBefore(l.points, t);
      const lo = l.band ? valueAtOrBefore(l.band.lo, t) : null;
      const hi = l.band ? valueAtOrBefore(l.band.hi, t) : null;
      rows.push({
        paneId: pane.id,
        pane: pane.title,
        line: l.name + (l.role === 'compare' ? ' (compared, right axis)' : ''),
        color: l.color,
        value: v?.value ?? null,
        lo: lo && v && lo.time === v.time ? lo.value : null,
        hi: hi && v && hi.time === v.time ? hi.value : null,
        at: v?.time ?? null,
        carried: v != null && v.time < t,
        provenance: l.provenance,
        cadence: l.cadence,
      });
    }
  }
  return rows;
}

export interface CleaningRow {
  /** What on screen this data feeds, e.g. the study name. */
  usedBy: string;
  source: SourceId;
  endpoint: string;
  asOf: string;
  sample: boolean;
  kind: CleaningStep['kind'];
  count: number;
  detail: string;
}

export const CLEANING_LABEL: Record<CleaningStep['kind'], string> = {
  gap_fill: 'Gap filled',
  outlier_cap: 'Outlier capped',
  cross_pool_gap: 'Cross-pool gap',
  wash_trade_filter: 'Wash trades removed',
  thin_pool_filter: 'Thin pools removed',
  honeypot_exclude: 'Honeypots excluded',
  calendar_align: 'Calendars aligned',
};

/**
 * One row per cleaning step, deduplicated when the same step on the same feed reaches the screen through
 * several studies (usedBy then lists them all).
 */
export function cleaningLog(entries: readonly { usedBy: string; provenance: readonly Provenance[] }[]): {
  rows: CleaningRow[];
  feeds: number;
} {
  const byKey = new Map<string, CleaningRow>();
  const feeds = new Set<string>();
  for (const e of entries)
    for (const p of e.provenance) {
      feeds.add(`${p.source} ${p.endpoint}`);
      for (const c of p.cleaning ?? []) {
        const k = [p.source, p.endpoint, p.asOf, c.kind, c.count, c.detail].join('|');
        const prev = byKey.get(k);
        if (prev) {
          if (!prev.usedBy.split(', ').includes(e.usedBy)) prev.usedBy += `, ${e.usedBy}`;
          continue;
        }
        byKey.set(k, {
          usedBy: e.usedBy,
          source: p.source,
          endpoint: p.endpoint,
          asOf: p.asOf,
          sample: p.sample === true,
          kind: c.kind,
          count: c.count,
          detail: c.detail,
        });
      }
    }
  const rows = [...byKey.values()].sort((a, b) => a.source.localeCompare(b.source) || a.endpoint.localeCompare(b.endpoint) || a.kind.localeCompare(b.kind));
  return { rows, feeds: feeds.size };
}

/** A tiny external store for the crosshair time, so hover does not re-render the whole workstation. */
export function createHoverStore() {
  let t: Sec | null = null;
  const subs = new Set<() => void>();
  return {
    get: () => t,
    set: (next: Sec | null) => {
      if (next === t) return;
      t = next;
      subs.forEach((f) => f());
    },
    subscribe: (f: () => void) => {
      subs.add(f);
      return () => {
        subs.delete(f);
      };
    },
  };
}
export type HoverStore = ReturnType<typeof createHoverStore>;
