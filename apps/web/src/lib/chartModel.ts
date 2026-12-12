// Turns pane and overlay StudyResults into a stacked-pane chart model (BL-04).
// Pure data in, pure data out: the chart component only draws what this returns.
import type { OverlayPayload, PaneLine, PanePayload, Point, Provenance, Series } from '@contracts';
import type { Cadence } from './freshness';
import { isoToSec, type Sec } from './time';

export interface ChartPoint {
  time: Sec;
  value: number;
}

export type Scale = 'left' | 'right';

export interface ChartLine {
  key: string;
  name: string;
  points: ChartPoint[];
  band?: { lo: ChartPoint[]; hi: ChartPoint[] };
  scale: Scale;
  color: string;
  role: 'primary' | 'compare';
  /** Where the line's numbers come from (TR-01) and the rhythm they should update at (TR-02). */
  provenance: Provenance[];
  cadence?: Cadence;
}

export interface ChartShade {
  from: Sec;
  to: Sec;
  state: 'calm' | 'normal' | 'stressed';
  probability?: number;
}

export interface ChartMarker {
  time: Sec;
  label: string;
  kind: 'event' | 'break';
}

export interface ChartPane {
  id: string;
  title: string;
  lines: ChartLine[];
  refLines: { value: number; label: string }[];
  shading: ChartShade[];
  markers: ChartMarker[];
  /** Study ids drawn in this pane, pane first then overlays. */
  studyIds: string[];
}

export interface PaneSource {
  id: string;
  studyId: string;
  payload: PanePayload;
  provenance?: Provenance[];
  cadence?: Cadence;
}

export interface OverlaySource {
  studyId: string;
  payload: OverlayPayload;
  /** Pane id to draw on; defaults to the first pane. */
  target?: string;
  provenance?: Provenance[];
}

export const PRIMARY_COLORS = ['#4C8DFF', '#E6E9EC', '#9CC3FF', '#5DCAA5', '#C9D0D7'];
export const COMPARE_COLOR = '#F5C46B';

/** Ascending, unique times, finite values only (Lightweight Charts rejects anything else). Last value wins on duplicate times. */
export function toPoints(points: readonly Point[] | null | undefined): ChartPoint[] {
  if (!points) return [];
  const byTime = new Map<Sec, number>();
  for (const p of points) {
    if (!Array.isArray(p) || p.length < 2) continue;
    const [t, v] = p;
    if (typeof v !== 'number' || !Number.isFinite(v)) continue;
    let sec: Sec;
    try {
      sec = isoToSec(t);
    } catch {
      continue;
    }
    byTime.set(sec, v);
  }
  return [...byTime.entries()].sort((a, b) => a[0] - b[0]).map(([time, value]) => ({ time, value }));
}

function toLine(l: PaneLine, key: string, color: string, role: ChartLine['role'], scale: Scale): Omit<ChartLine, 'provenance' | 'cadence'> {
  const line: Omit<ChartLine, 'provenance' | 'cadence'> = { key, name: l.name, points: toPoints(l.points), scale, color, role };
  if (l.band) {
    const lo = toPoints(l.band.lo);
    const hi = toPoints(l.band.hi);
    if (lo.length && hi.length) line.band = { lo, hi };
  }
  return line;
}

export function buildChartModel(panes: readonly PaneSource[], overlays: readonly OverlaySource[] = []): ChartPane[] {
  const model: ChartPane[] = panes.map((src) => ({
    id: src.id,
    title: src.payload.title,
    lines: src.payload.lines.map((l, i) => ({
      ...toLine(l, `${src.id}:${i}`, PRIMARY_COLORS[i % PRIMARY_COLORS.length], 'primary', l.axis === 'left' ? 'left' : 'right'),
      provenance: src.provenance ?? [],
      cadence: src.cadence,
    })),
    refLines: (src.payload.refLines ?? []).filter((r) => Number.isFinite(r.value)),
    shading: [],
    markers: [],
    studyIds: [src.studyId],
  }));

  for (const ov of overlays) {
    const pane = (ov.target && model.find((p) => p.id === ov.target)) || model[0];
    if (!pane) continue;
    pane.studyIds.push(ov.studyId);
    const p = ov.payload;
    for (const s of p.shading ?? []) {
      try {
        const from = isoToSec(s.from);
        const to = isoToSec(s.to);
        pane.shading.push({ from: Math.min(from, to), to: Math.max(from, to), state: s.state, probability: s.probability ?? undefined });
      } catch {
        /* skip a malformed span */
      }
    }
    for (const m of p.markers ?? []) {
      try {
        pane.markers.push({ time: isoToSec(m.t), label: m.label, kind: m.kind });
      } catch {
        /* skip */
      }
    }
    const compare = p.lines ?? [];
    if (compare.length) {
      // Compared series go on the right axis; the pane's own lines move to the left one so both keep their scale.
      for (const l of pane.lines) if (l.role === 'primary') l.scale = 'left';
      compare.forEach((l, i) => {
        pane.lines.push({ ...toLine(l, `${pane.id}:cmp:${ov.studyId}:${i}`, COMPARE_COLOR, 'compare', 'right'), provenance: ov.provenance ?? [] });
      });
    }
  }

  for (const pane of model) {
    pane.shading.sort((a, b) => a.from - b.from);
    pane.markers.sort((a, b) => a.time - b.time);
    pane.lines = pane.lines.filter((l) => l.points.length > 0);
  }
  return model.filter((p) => p.lines.length > 0);
}

/** All times on the shared axis, ascending and unique: the chart's logical index maps into this array. */
export function unionTimes(model: readonly ChartPane[]): Sec[] {
  const set = new Set<Sec>();
  for (const pane of model)
    for (const l of pane.lines) {
      for (const p of l.points) set.add(p.time);
      if (l.band) for (const p of [...l.band.lo, ...l.band.hi]) set.add(p.time);
    }
  return [...set].sort((a, b) => a - b);
}

/** Exact-time lookup (points are sorted). Null when the line has no value at t. */
export function valueAt(points: readonly ChartPoint[], t: Sec): number | null {
  let lo = 0;
  let hi = points.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const pt = points[mid].time;
    if (pt === t) return points[mid].value;
    if (pt < t) lo = mid + 1;
    else hi = mid - 1;
  }
  return null;
}

/** Last value at or before t, for a legend that should not blank out on gaps (weekly series on a daily axis). */
export function valueAtOrBefore(points: readonly ChartPoint[], t: Sec): ChartPoint | null {
  let lo = 0;
  let hi = points.length - 1;
  let best: ChartPoint | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (points[mid].time <= t) {
      best = points[mid];
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return best;
}

/** Break markers from every pane: drawn as vertical lines through all panes. */
export function allBreaks(model: readonly ChartPane[]): ChartMarker[] {
  return model.flatMap((p) => p.markers.filter((m) => m.kind === 'break'));
}

/** A raw Series as a pane (e.g. the BTC price pane), keeping the series' own field in the title. */
export function seriesToPane(s: Series, symbol?: string): PaneSource {
  return {
    id: `series:${s.instrumentId}:${s.field}:${s.freq}`,
    studyId: 'level',
    payload: {
      kind: 'pane',
      title: `${symbol ?? s.instrumentId} · ${s.field} · ${s.freq}`,
      lines: [{ name: symbol ?? s.instrumentId, points: s.points }],
    },
  };
}
